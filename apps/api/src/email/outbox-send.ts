// Фоновая отправка писем из «Исходящих» и выбор того, через что письмо уйдёт.
//
// Вынесено из model.ts (1 780 строк): здесь всё, что нужно в момент отправки —
// отправитель, вложения, заголовки переписки, уведомление о прочтении.

import { pool, type Db } from '../db.js';
import { readStored } from '../files/storage.js';
import { log } from '../logger.js';
import { getMailProvider, newMessageId, smtpProviderFromConfig, NO_SENDER_MESSAGE, type MailAttachmentOpts, type MailSendOpts } from './provider.js';
import { defaultExternalSmtp, externalSenderByMailbox, type ExternalSender } from './external-accounts.js';
import { sendViaGraph } from './graph-send.js';
import { MAIL_TOTAL_ATTACHMENTS_MAX_BYTES } from './attachment-limits.js';
import { appendToServerSent } from './sent-append.js';
import { inlineMailImages } from './mail-brand.js';
import { t } from '@avateam/shared';

const lg = log('mail-outbox');

/** Кто отправляет письмо: id пользователя и роль (как MailViewer в model.ts). */
export interface SenderViewer {
  userId: number;
  role: string;
}

/**
 * Отправитель письма. Если ящик выбран явно — берём именно его; молчаливо
 * подменять его ящиком по умолчанию нельзя: письмо ушло бы не с того адреса.
 * Не выбран — ящик по умолчанию (или единственный, см. defaultExternalSmtp).
 */
export async function senderFor(viewer: SenderViewer, imapAccountId: number | null): Promise<ExternalSender | null> {
  if (imapAccountId == null) return defaultExternalSmtp(viewer);
  const ext = await externalSenderByMailbox(viewer, imapAccountId);
  if (!ext) {
    throw Object.assign(
      new Error('У выбранного ящика не настроена отправка — выберите другой ящик'),
      { status: 400 }
    );
  }
  return ext;
}

/**
 * Письму есть через что уйти: свой ящик отправки или общий SMTP сервера.
 *
 * Было (аудит почты 16.10.2026): без ящика письмо уходило в офлайн-заглушку и
 * помечалось «Отправлено» — получатель его не видел, отправитель об этом не знал.
 * Стало: 400 «Настройте ящик отправки» ещё в окне письма.
 */
export function assertCanSend(ext: ExternalSender | null): void {
  if (ext || getMailProvider()) return;
  throw Object.assign(new Error(NO_SENDER_MESSAGE), { status: 400 });
}

/**
 * Заголовки переписки для ответа: In-Reply-To — Message-ID письма, на которое
 * отвечаем; References — корень ветки и он же. Без них почтовик собеседника
 * показывал ответ отдельным письмом, а не в переписке.
 */
export function threadingHeaders(
  parentMessageId: string | null, threadId: string | null
): Pick<MailSendOpts, 'inReplyTo' | 'references'> {
  const parent = normalizeMessageId(parentMessageId);
  if (!parent) return {};
  const root = normalizeMessageId(threadId);
  const references = root && root !== parent ? [root, parent] : [parent];
  return { inReplyTo: parent, references };
}

/** Message-ID в угловых скобках, иначе null (thread_id бывает синтетическим). */
function normalizeMessageId(raw: string | null | undefined): string | null {
  const v = (raw ?? '').trim();
  return /^<[^<>\s]+@[^<>\s]+>$/.test(v) ? v : null;
}

interface StoredAttachmentRow {
  filename: string;
  mimeType: string | null;
  storageKey: string | null;
  contentId: string | null;
  sizeBytes: number | null;
}

/**
 * Вложения письма из хранилища — те, что приложили в композере, и пересылаемые.
 * Файл, которого нет на диске, — ошибка отправки, а не тихий пропуск: письмо
 * без обещанного вложения хуже, чем письмо, которое не ушло и это видно.
 */
export async function loadSendAttachments(messageId: number): Promise<MailAttachmentOpts[]> {
  const rows = (await pool.query(
    `SELECT filename, mime_type AS "mimeType", storage_key AS "storageKey",
            content_id AS "contentId", size_bytes AS "sizeBytes"
       FROM email_attachments WHERE message_id = $1 ORDER BY id`,
    [messageId]
  )).rows as StoredAttachmentRow[];
  const total = rows.reduce((sum, r) => sum + Number(r.sizeBytes ?? 0), 0);
  if (total > MAIL_TOTAL_ATTACHMENTS_MAX_BYTES) {
    throw new Error('Вложения больше 25 МБ — почтовые серверы такое письмо не примут');
  }
  const result: MailAttachmentOpts[] = [];
  for (const r of rows) {
    if (!r.storageKey) throw new Error(t('Вложение «{v0}» без содержимого — уберите его и приложите заново', { v0: r.filename }));
    const content = await readStored(r.storageKey).catch(() => {
      throw new Error(t('Файл вложения «{v0}» не найден в хранилище', { v0: r.filename }));
    });
    result.push({
      filename: r.filename,
      content,
      ...(r.mimeType ? { contentType: r.mimeType } : {}),
      ...(r.contentId ? { cid: r.contentId.replace(/^<|>$/g, '') } : {}),
    });
  }
  return result;
}

const SEND_MAX_ATTEMPTS = 10;

// Повторяем только брошенную подготовку. Перед передачей транспорту срок
// снимается, и истечение блокировки не разрешает второе письмо.
const CLAIM_FREE_SQL = "(send_claimed_at IS NULL OR (next_send_at IS NOT NULL AND send_claimed_at < now() - interval '10 minutes'))";

/** Письма, которым пора уйти: срок настал и отправка их ещё не забрала. $1 — сколько взять. */
export const DUE_OUTBOX_SQL = `SELECT id, account_id FROM email_messages
  WHERE folder='outbox' AND next_send_at IS NOT NULL AND next_send_at <= now()
    AND ${CLAIM_FREE_SQL}
  ORDER BY next_send_at LIMIT $1`;

/**
 * Забрать письмо в отправку. Удалось — письмо наше: «Остановить» на нём уже не
 * сработает, а второй прогон воркера его не возьмёт. Не удалось — письмо
 * остановили, его уже шлют или его время ещё не пришло.
 */
export async function claimForSend(db: Db, messageId: number): Promise<boolean> {
  return (await takeClaim(db, messageId)) != null;
}

async function takeClaim(db: Db, messageId: number): Promise<string | null> {
  const res = await db.query<{ claim: string }>(
    `UPDATE email_messages SET send_claimed_at = clock_timestamp()
      WHERE id = $1 AND folder = 'outbox'
        AND next_send_at IS NOT NULL AND next_send_at <= now()
        AND ${CLAIM_FREE_SQL} RETURNING send_claimed_at::text AS claim`,
    [messageId]
  );
  return res.rows[0]?.claim ?? null;
}

/** Чем кончилась попытка остановить письмо. */
export type StopOutcome =
  | 'stopped'   // вернулось в «Черновики»
  | 'sending'   // отправка уже забрала письмо
  | 'unconfirmed' // передача началась, подтверждения пока нет
  | 'sent'      // уже в «Отправленных»
  | 'gone'      // не в «Исходящих» (остановили раньше, перенесли)
  | 'missing';  // в этом ящике такого письма нет

/**
 * «Остановить»: письмо из «Исходящих» обратно в «Черновики» — но только если
 * отправка его ещё не забрала. Проверка и перенос — одна команда: между ними
 * отправка не вклинится.
 */
export async function stopQueued(db: Db, mailboxId: number, messageId: number): Promise<StopOutcome> {
  const res = await db.query(
    `UPDATE email_messages
        SET folder = 'drafts', next_send_at = NULL, send_claimed_at = NULL,
            send_error = NULL, send_attempts = 0, sent_at = NULL
      WHERE id = $1 AND mailbox_id = $2 AND folder = 'outbox' AND direction = 'out'
        AND ${CLAIM_FREE_SQL}`,
    [messageId, mailboxId]
  );
  if ((res.rowCount ?? 0) > 0) return 'stopped';
  const row = (await db.query(
    `SELECT folder, (next_send_at IS NULL AND send_claimed_at IS NOT NULL) AS unconfirmed
       FROM email_messages WHERE id = $1 AND mailbox_id = $2`,
    [messageId, mailboxId]
  )).rows[0] as { folder: string; unconfirmed: boolean } | undefined;
  if (!row) return 'missing';
  if (row.folder === 'outbox') return row.unconfirmed ? 'unconfirmed' : 'sending';
  if (row.folder === 'sent') return 'sent';
  return 'gone';
}

interface QueuedRow {
  id: number; imapAccountId: number | null;
  toAddrs: unknown; ccAddrs: unknown; bccAddrs: unknown;
  subject: string; bodyText: string; bodyHtml: string | null;
  sendAttempts: number; userId: number; mailboxEmail: string;
  parentMessageId: string | null; threadId: string | null; readReceipt: boolean;
  autoSubmitted: boolean;
}

/** Адреса из JSONB-массива (защита от мусора). */
function emails(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((a) => (a && typeof a === 'object' ? (a as Record<string, unknown>).email : null))
    .filter((e): e is string => typeof e === 'string' && e.length > 0);
}

async function loadQueued(messageId: number): Promise<QueuedRow | undefined> {
  return (await pool.query(
    `SELECT m.id, m.imap_account_id AS "imapAccountId",
            m.to_addrs AS "toAddrs", m.cc_addrs AS "ccAddrs", m.bcc_addrs AS "bccAddrs",
            m.subject, m.body_text AS "bodyText", m.body_html AS "bodyHtml",
            m.send_attempts AS "sendAttempts",
            mb.user_id AS "userId", mb.email_address AS "mailboxEmail",
            p.message_id AS "parentMessageId", m.thread_id AS "threadId",
            COALESCE((mb.settings->>'requestReadReceipt')::boolean, false) AS "readReceipt",
            m.auto_submitted AS "autoSubmitted"
       FROM email_messages m
       JOIN email_mailboxes mb ON mb.id = m.mailbox_id
       LEFT JOIN email_messages p ON p.id = m.in_reply_to AND p.mailbox_id = m.mailbox_id
      WHERE m.id = $1 AND m.folder = 'outbox'`,
    [messageId]
  )).rows[0] as QueuedRow | undefined;
}

/** Что ушло: Message-ID и — для SMTP — из чего собрать копию для сервера. */
interface Delivered {
  messageId: string;
  /** Ящик, в «Отправленные» которого можно положить копию; null — не нужно. */
  copyTo: { imapAccountId: number; opts: MailSendOpts } | null;
}

/** Собрать письмо и отправить его подходящим транспортом. */
async function deliver(msg: QueuedRow, beforeSend: (mid: string) => Promise<void>): Promise<Delivered> {
  const viewer: SenderViewer = { userId: Number(msg.userId), role: 'member' };
  const ext = await senderFor(viewer, msg.imapAccountId == null ? null : Number(msg.imapAccountId));
  const fromEmail = ext ? ext.fromEmail : msg.mailboxEmail;
  // Фирменные логотипы и data:-картинки — встроенными вложениями (mail-brand.ts):
  // ссылку на сайт клиенты прячут, а data: вырезают совсем.
  const body = msg.bodyHtml != null ? inlineMailImages(msg.bodyHtml) : null;
  const sendOpts: MailSendOpts = {
    from: ext ? ext.from : msg.mailboxEmail,
    to: emails(msg.toAddrs),
    cc: emails(msg.ccAddrs),
    bcc: emails(msg.bccAddrs),
    subject: msg.subject,
    text: msg.bodyText,
    html: body?.html,
    attachments: [...await loadSendAttachments(Number(msg.id)), ...(body?.attachments ?? [])],
    ...threadingHeaders(msg.parentMessageId, msg.threadId),
    // Уведомление о прочтении у автоответа просить незачем.
    ...(msg.readReceipt && !msg.autoSubmitted ? { readReceiptTo: fromEmail } : {}),
    ...(msg.autoSubmitted ? { autoSubmitted: true } : {}),
  };
  // Ящик Microsoft через OAuth шлём по HTTPS (Graph) — SMTP-порты закрыты хостингом.
  // Копию в Sent Items Exchange кладёт сам — с тем же internetMessageId.
  if (ext && ext.oauthAnchorId != null && ext.oauthProvider === 'microsoft') {
    return { messageId: (await sendViaGraph(ext.oauthAnchorId, sendOpts, beforeSend)).messageId, copyTo: null };
  }
  const provider = ext ? smtpProviderFromConfig(ext.config) : getMailProvider();
  if (!provider) throw new Error(NO_SENDER_MESSAGE);
  // Message-ID задаём сами: тот же уйдёт по SMTP, ляжет в «Отправленные» ERP и
  // в копию на сервере — по нему приём «Отправленных» узнает письмо (#60721).
  const mid = newMessageId(fromEmail);
  const withId: MailSendOpts = { ...sendOpts, messageId: mid };
  await beforeSend(mid);
  const sent = await provider.send(withId);
  const copyTo = ext?.imapAccountId != null
    ? { imapAccountId: ext.imapAccountId, opts: { ...withId, messageId: sent.messageId } }
    : null;
  return { messageId: sent.messageId, copyTo };
}

/**
 * Копия в «Отправленные» сервера — после отметки «Отправлено»: письмо уже
 * ушло, и сбой копии не повод слать его заново. Ошибку пишем в журнал.
 */
async function copyToServerSent(messageId: number, copyTo: Delivered['copyTo'], mid: string): Promise<void> {
  if (!copyTo) return;
  try {
    await appendToServerSent(copyTo.imapAccountId, { ...copyTo.opts, messageId: mid });
  } catch (err) {
    lg.warn({ err, messageId, imapAccountId: copyTo.imapAccountId },
      'копия отправленного не положена в «Отправленные» сервера');
  }
}

/**
 * Отправить письмо из «Исходящих» — вызывается фоновым воркером.
 * Успех → «Отправленные». При неопределённом исходе повтор запрещён.
 * Ошибка подготовки или отказ провайдера → письмо остаётся в «Исходящих» с текстом ошибки; следующая попытка
 * по нарастающей паузе, после SEND_MAX_ATTEMPTS попытки прекращаются
 * (письмо видно с ошибкой — можно исправить настройки и отправить заново).
 */
export async function sendQueuedMessage(messageId: number): Promise<void> {
  // Остановлено, уже уходит другим прогоном или время ещё не пришло — не наше.
  const claim = await takeClaim(pool, messageId);
  if (!claim) return;
  const msg = await loadQueued(messageId);
  if (!msg) return; // уже отправлено или перемещено — не наша забота

  let transportStarted = false;
  const beforeSend = async (mid: string) => {
    // Неопределённый исход после этого UPDATE требует сверки. Поздний
    // обработчик с устаревшей блокировкой не может начать передачу.
    const claimed = await pool.query(
      `UPDATE email_messages SET next_send_at=NULL, send_error=NULL, message_id=$3
        WHERE id=$1 AND folder='outbox' AND send_claimed_at=$2 AND next_send_at IS NOT NULL`,
      [messageId, claim, mid]);
    if (!claimed.rowCount) throw new Error('Письмо уже обрабатывается или остановлено');
    transportStarted = true;
  };
  let sent: Delivered | null = null;
  try {
    // Отметка «Отправлено» — вне обработчика ошибок отправки: письмо уже
    // ушло, и сбой отметки не должен превращаться в повторную отправку.
    sent = await deliver(msg, beforeSend);
  } catch (err) {
    // Сетевой обрыв после DATA или Graph /send не доказывает, что письмо
    // не принято. Подтверждённый отказ SMTP/Graph допускает повтор.
    const code = (err as { responseCode?: number } | null)?.responseCode;
    if (transportStarted && !(code != null && code >= 400 && code < 600)) {
      lg.warn({ err, messageId }, 'исход отправки не подтверждён, требуется сверка');
      await pool.query(
        `UPDATE email_messages SET send_error='Проверьте доставку у почтового провайдера'
          WHERE id=$1 AND folder='outbox' AND send_claimed_at=$2 AND next_send_at IS NULL`,
        [messageId, claim]);
      return;
    }
    const attempts = Number(msg.sendAttempts ?? 0) + 1;
    const reason = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    lg.warn({ err, messageId, attempts }, 'письмо из «Исходящих» не отправилось');
    await pool.query(
      `UPDATE email_messages
          SET send_attempts=$2, send_error=$3, send_claimed_at=NULL, message_id=NULL,
              next_send_at = CASE WHEN $4 THEN now() + make_interval(mins => $5) ELSE NULL END
        WHERE id=$1 AND folder='outbox' AND send_claimed_at=$6`,
      [messageId, attempts, reason, attempts < SEND_MAX_ATTEMPTS, Math.min(attempts, 6) * 5, claim]
    );
  }
  if (sent == null) return;
  await markSent(messageId, sent.messageId);
  await copyToServerSent(messageId, sent.copyTo, sent.messageId);
}

/**
 * Письмо ушло → «Отправленные» с его Message-ID. Message-ID уникален в ящике
 * (0142): если копию письма уже забрал IMAP (письмо самому себе), id остаётся
 * у неё. Проверка и запись не атомарны — копия может лечь между ними; тогда
 * ловим нарушение уникальности и отмечаем письмо без id.
 */
async function markSent(messageId: number, mid: string): Promise<void> {
  const sql = (withId: boolean): string => `UPDATE email_messages m
      SET folder='sent', sent_at=now(),
          message_id = ${withId ? `CASE WHEN EXISTS (
            SELECT 1 FROM email_messages x
             WHERE x.mailbox_id = m.mailbox_id AND x.message_id = $2 AND x.id <> m.id
          ) THEN NULL ELSE $2 END` : 'NULL'},
          thread_id=COALESCE(thread_id, $2), send_error=NULL, next_send_at=NULL,
          send_claimed_at=NULL
    WHERE id=$1 AND folder='outbox'`;
  try {
    await pool.query(sql(true), [messageId, mid]);
  } catch (e) {
    if ((e as { code?: string }).code !== '23505') throw e;
    await pool.query(sql(false), [messageId, mid]);
  }
}
