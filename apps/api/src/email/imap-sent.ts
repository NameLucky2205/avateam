// Папка «Отправленные» почтового сервера (задача #60721, 16.10.2026).
//
// Письмо, отправленное не из ERP — из Outlook, с телефона, из веб-почты, —
// должно быть и в «Отправленных» ERP, и в переписке с клиентом. Читаем папку
// сервера своим курсором и кладём письма в folder='sent', direction='out'.
//
// Чего здесь нет намеренно: автоответа, обращений поддержки, правил и полок
// «Входящих» — это наше собственное письмо, а не письмо клиента.
//
// Письмо, отправленное из ERP, сервер часто кладёт в «Отправленные» сам. Его
// Message-ID тот же, что ERP сохранила при отправке, — повтор отсекает
// уникальный индекс (mailbox_id, message_id) из 0142.

import type { ImapFlow, ListResponse } from 'imapflow';
import { simpleParser, type ParsedMail } from 'mailparser';
import { bypassQuery } from '../db.js';
import { log } from '../logger.js';
import type { ImapSyncRow } from './imap-accounts.js';
import { linkOutgoingMessageToContact } from './contact-link.js';
import { folderCursor } from './imap-cursor.js';
import { describeImapError } from './imap-error.js';
import { addrList, findParent, firstFrom, saveAttachments, HTML_MAX_LEN, TEXT_MAX_LEN } from './imap-message.js';

const lg = log('mail-sent');

/** Папка в форме, нужной для поиска «Отправленных» (подмножество ListResponse). */
export interface FolderInfo {
  path: string;
  specialUse?: string;
  flags?: Set<string>;
}

/*
 * Имена «Отправленных» у серверов, которые не объявляют \Sent (RFC 6154):
 * Dovecot/Beget — INBOX.Sent, Exchange — Sent Items, Apple — Sent Messages,
 * старый Gmail — [Gmail]/Sent Mail, русские серверы — «Отправленные».
 * Сравниваем последний сегмент пути: разделитель бывает и «/», и «.».
 */
const SENT_NAME_RE = /(^|[/.])(sent|sent items|sent messages|sent mail|отправленные|отправленные письма|отправленные элементы)$/i;

/**
 * Найти папку «Отправленные»: сначала по метке сервера \Sent, затем по имени.
 * exclude — папки, уже занятые под «Входящие» и спам. Null — не нашли.
 */
export function detectSentFolder(folders: readonly FolderInfo[], exclude: readonly string[] = []): string | null {
  const skip = new Set(exclude.filter((f) => f.length > 0).map((f) => f.toLowerCase()));
  const selectable = folders.filter((f) => !f.flags?.has('\\Noselect') && !skip.has(f.path.toLowerCase()));
  return selectable.find((f) => f.specialUse === '\\Sent')?.path
    ?? selectable.find((f) => SENT_NAME_RE.test(f.path.trim()))?.path
    ?? null;
}

/** Итог чтения «Отправленных» — его сохраняет saveSyncResult. */
export interface SentSyncResult {
  /** skipped — забирать не просили; missing — папку не нашли; ok/error — прочитали или нет. */
  status: 'skipped' | 'missing' | 'ok' | 'error';
  inserted: number;
  lastUid: number;
  uidValidity: number | null;
  /** Папка, найденная автоматически в этом проходе (её надо запомнить). */
  discoveredFolder: string | null;
  error: string | null;
}

const MISSING_MESSAGE = 'Папка «Отправленные» на сервере не найдена — выберите её в настройках ящика';

/**
 * Прочитать «Отправленные» ящика. Не бросает: ошибка этой папки уходит в
 * результат (sent_error), а курсор стоит на последнем сохранённом письме —
 * не принятое письмо прочитается в следующий раз.
 */
export async function syncSentFolder(
  client: ImapFlow, row: ImapSyncRow, mailboxId: number,
  opts: { exclude: readonly string[]; listFolders: () => Promise<ListResponse[]> },
): Promise<SentSyncResult> {
  const base: SentSyncResult = {
    status: 'skipped', inserted: 0, lastUid: row.sentLastUid ?? 0,
    uidValidity: row.sentUidValidity ?? null, discoveredFolder: null, error: null,
  };
  // '' — человек выбрал «не забирать»; null (или нет в строке) — определяем сами.
  if (row.sentFolder === '') return base;
  let folder = row.sentFolder ?? null;
  try {
    const chosen = folder != null;
    folder ??= detectSentFolder(await opts.listFolders(), opts.exclude);
    if (folder == null) return { ...base, status: 'missing', error: MISSING_MESSAGE };
    // Найденную папку запоминаем только если она прочиталась: ошибочную
    // догадку незачем записывать в настройки ящика.
    return await readSentFolder(client, row, mailboxId, folder, {
      ...base, discoveredFolder: chosen ? null : folder,
    });
  } catch (e) {
    const message = describeImapError(e);
    lg.warn({ err: e, imapAccountId: row.id, folder }, 'папка «Отправленные» не прочитана');
    return { ...base, status: 'error', error: `«Отправленные»: ${message}`.slice(0, 500) };
  }
}

/** Забрать новые письма папки; base — курсор на входе (меняется по ходу). */
async function readSentFolder(
  client: ImapFlow, row: ImapSyncRow, mailboxId: number, folder: string, base: SentSyncResult,
): Promise<SentSyncResult> {
  const status = await client.status(folder, { uidNext: true, uidValidity: true });
  const uidNext = Number(status.uidNext ?? 1);
  const uidValidity = status.uidValidity == null ? null : Number(status.uidValidity);
  const since = folderCursor(
    { lastUid: row.sentLastUid ?? 0, uidValidity: row.sentUidValidity ?? null },
    { uidNext, uidValidity },
  );
  const progress: SentSyncResult = { ...base, uidValidity, lastUid: since };
  const lock = await client.getMailboxLock(folder);
  try {
    for await (const msg of client.fetch(`${since + 1}:*`, { uid: true, source: true }, { uid: true })) {
      const uid = Number(msg.uid);
      if (uid <= since) continue;
      try {
        if (!msg.source) throw new Error('письмо не получено целиком');
        const parsed = await simpleParser(msg.source);
        if (await insertSentCopy(row, mailboxId, parsed, uid) === 'inserted') progress.inserted++;
      } catch (cause) {
        // Курсор остаётся перед этим письмом: в следующий раз попробуем снова.
        const reason = cause instanceof Error ? cause.message : String(cause);
        lg.warn({ err: cause, imapAccountId: row.id, uid }, 'письмо из «Отправленных» не принято');
        return { ...progress, status: 'error', error: `«Отправленные», UID ${uid}: ${reason}`.slice(0, 500) };
      }
      progress.lastUid = uid;
    }
  } finally {
    lock.release();
  }
  return { ...progress, status: 'ok', error: null };
}

const SENT_AUTO_REPLY_HEADERS = ['x-autoreply', 'x-autorespond', 'x-autogenerated', 'x-mail-autoreply'];

/** Автоответ внешнего почтового сервера в «Отправленных» не считается живым письмом (#568). */
function isAutoSubmittedSent(headers: ReadonlyMap<string, unknown> | undefined): boolean {
  if (!headers) return false;
  const auto = String(headers.get('auto-submitted') ?? '').trim().toLowerCase();
  if (auto && auto !== 'no') return true;
  if (/auto_reply/i.test(`${String(headers.get('precedence') ?? '')} ${String(headers.get('x-precedence') ?? '')}`)) return true;
  return SENT_AUTO_REPLY_HEADERS.some((name) => headers.has(name));
}

/**
 * Положить письмо из «Отправленных» сервера в «Отправленные» ERP.
 * 'duplicate' — письмо уже есть (например, его отправили из ERP).
 */
export async function insertSentCopy(
  row: ImapSyncRow, mailboxId: number, parsed: ParsedMail, uid: number,
): Promise<'inserted' | 'duplicate'> {
  // Своё пространство синтетических id: UID «Входящих» и «Отправленных» совпадают.
  const messageId = (parsed.messageId || `imap-sent-${row.id}-${uid}`).slice(0, 500);
  const parsedFrom = firstFrom(parsed.from);
  const from = parsedFrom.email ? parsedFrom : { name: null, email: row.imapUser.toLowerCase() };
  const to = addrList(parsed.to);
  const cc = addrList(parsed.cc);
  const bcc = addrList(parsed.bcc);
  const html = typeof parsed.html === 'string' ? parsed.html.slice(0, HTML_MAX_LEN) : null;
  const text = (parsed.text ?? '').slice(0, TEXT_MAX_LEN);
  const subject = (parsed.subject ?? '(без темы)').slice(0, 1000);
  const sentAt = parsed.date instanceof Date ? parsed.date.toISOString() : new Date().toISOString();
  const autoSubmitted = isAutoSubmittedSent(parsed.headers as ReadonlyMap<string, unknown> | undefined);
  // Ответ, отправленный из Outlook, встаёт в ту же переписку, что и письмо клиента.
  const parent = await findParent(mailboxId, parsed.inReplyTo, parsed.references);
  const threadId = parent?.threadId ?? messageId;

  const inserted = (await bypassQuery(
    `INSERT INTO email_messages
       (account_id, mailbox_id, folder, direction, from_name, from_email,
        to_addrs, cc_addrs, bcc_addrs, subject, body_text, body_html, is_read,
        thread_id, in_reply_to, message_id, sent_at, imap_account_id, source_address, auto_submitted)
     VALUES ($1,$2,'sent','out',$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8,$9,$10,TRUE,
             $11,$12,$13,$14,$15,$16,$17)
     ON CONFLICT (mailbox_id, message_id) DO NOTHING
     RETURNING id`,
    [row.accountId, mailboxId, from.name, from.email,
     JSON.stringify(to), JSON.stringify(cc), JSON.stringify(bcc), subject, text, html,
     threadId, parent?.id ?? null, messageId, sentAt, row.id, row.imapUser, autoSubmitted]
  )).rows[0] as { id: number } | undefined;
  if (!inserted) return 'duplicate';
  await saveAttachments(inserted.id, parsed);

  // Карточка клиента: связываем по адресам получателей. Сбой связывания не
  // отменяет приём — письмо уже сохранено.
  const recipients = [...to, ...cc].map((a) => a.email);
  try {
    await linkOutgoingMessageToContact(row.accountId, inserted.id, recipients, {
      subject, text, fromName: from.name, fromEmail: from.email,
    });
  } catch (e) {
    lg.warn({ err: e, messageId: inserted.id }, 'не удалось связать отправленное письмо с контактом');
  }
  return 'inserted';
}
