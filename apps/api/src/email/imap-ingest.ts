// Движок приёма почты по IMAP: подключается к ящику сотрудника, тянет новые письма
// (UID > last_uid), парсит MIME и кладёт во «Входящие» (email_messages, folder='inbox',
// direction='in'). Дедуп по message_id, склейка в тред по In-Reply-To. Сохраняет входящие
// в транзакции аккаунта, для фонового чтения явно задаём account_id/mailbox_id.
// Папка «Отправленные» сервера читается тем же проходом — imap-sent.ts.

import { ImapFlow, type ListResponse } from 'imapflow';
import { simpleParser, type ParsedMail } from 'mailparser';
import { bypassConnect, bypassQuery, runWithAccount, tx } from '../db.js';
import { assertPublicHost } from '../security/outbound-http.js';
import { linkMessageToContact, linkMessageToRecordContact } from './contact-link.js';
import { routeSupportInTransaction } from './support-inbox.js';
import { classifyMail } from './classify.js';
import { evaluateRules, listRulesForSync, type MailRule } from './rules.js';
import { intlLocale, t } from '@avateam/shared';

// Правила читаем один раз на прогон приёма: писем за раз бывает много, а
// правила у человека одни и за эти секунды не меняются.
const rulesCache = new Map<string, MailRule[]>();

async function rulesFor(row: ImapSyncRow): Promise<MailRule[]> {
  const key = `${row.accountId}:${row.userId}`;
  const cached = rulesCache.get(key);
  if (cached) return cached;
  const rules = await listRulesForSync(row.accountId, row.userId);
  rulesCache.set(key, rules);
  return rules;
}

/** Сбросить кэш правил — вызывается в начале каждого прогона приёма. */
export function resetRulesCache(): void {
  rulesCache.clear();
}
import { log } from '../logger.js';

const lg = log('mail-link');
import { listEnabledSyncRows, saveSyncResult, type ImapSyncRow } from './imap-accounts.js';
import { accessTokenFor } from './mail-oauth.js';
import { claimMailbox } from './mailbox-claim.js';
import { ownerTimezone } from './owner-timezone.js';
import { maybeAutoReply } from './personal-auto-reply.js';
import { firstSyncStart, folderCursor, resolveCursor } from './imap-cursor.js';
import { describeImapError } from './imap-error.js';
import { addrList, firstFrom, listIdOf, saveAttachments, threadIdFor, HTML_MAX_LEN, TEXT_MAX_LEN } from './imap-message.js';
import { listUnsubscribeOf } from './list-unsubscribe.js';
import { syncSentFolder, type SentSyncResult } from './imap-sent.js';

// Курсор переехал в imap-cursor.ts; старый импорт из этого модуля остаётся рабочим.
export { resolveCursor } from './imap-cursor.js';

/** Найти/создать почтовый ящик сотрудника (по account_id + user_id). */
async function resolveMailboxId(row: ImapSyncRow): Promise<number> {
  if (row.mailboxId != null) return row.mailboxId;
  const found = (await bypassQuery(
    `SELECT id FROM email_mailboxes WHERE account_id=$1 AND user_id=$2 ORDER BY id LIMIT 1`,
    [row.accountId, row.userId]
  )).rows[0] as { id: number } | undefined;
  if (found) return found.id;
  const u = (await bypassQuery(
    `SELECT login, (name || ' ' || surname) AS name FROM users WHERE id=$1`,
    [row.userId]
  )).rows[0] as { login: string; name: string } | undefined;
  const local = u && /^[a-zA-Z0-9._-]+$/.test(u.login) ? u.login : `user${row.userId}`;
  // Чужой адрес по совпадению логина не отдаём: письма легли бы в чужой ящик
  // (аудит 16.10.2026, M13).
  const created = await claimMailbox({ query: bypassQuery }, {
    accountId: row.accountId, userId: row.userId, address: `${local}@avateam.ru`,
    displayName: (u?.name ?? '').trim() || null, explicit: false,
  });
  return created.id;
}

/** Вставить одно входящее письмо. Возвращает 'inserted' (новое) или 'duplicate'
 *  (уже есть по mailbox_id+message_id). Оба статуса означают «письмо у нас» —
 *  вызывающий может удалить его с сервера, если включён delete_on_fetch.
 *
 *  Дубль отсекает уникальный индекс (mailbox_id, message_id) — 0142. Было:
 *  SELECT «есть ли уже», потом INSERT; две синхронизации ящика разом (фоновая
 *  и «Проверить почту») обе проходили проверку и клали письмо дважды, и
 *  дважды заводили обращение (аудит 16.10.2026, M4). */
export async function insertInbound(row: ImapSyncRow, mailboxId: number, parsed: ParsedMail, uid: number, localFolder: 'inbox' | 'spam' = 'inbox'): Promise<'inserted' | 'duplicate'> {
  const messageId = (parsed.messageId || `imap-${row.id}-${uid}`).slice(0, 500);

  const from = firstFrom(parsed.from);
  const to = addrList(parsed.to);
  const cc = addrList(parsed.cc);
  const html = typeof parsed.html === 'string' ? parsed.html.slice(0, HTML_MAX_LEN) : null;
  const text = (parsed.text ?? '').slice(0, TEXT_MAX_LEN);
  const subject = (parsed.subject ?? '(без темы)').slice(0, 1000);
  const sentAt = parsed.date instanceof Date ? parsed.date.toISOString() : null;
  const threadId = await threadIdFor(mailboxId, messageId, parsed.inReplyTo, parsed.references);

  const listId = listIdOf(parsed.headers as Map<string, unknown> | undefined);
  // Заголовки отписки храним как прислал отправитель: по ним ИИ-агент (MCP,
  // mail_get_message) отписывается от рассылки, у которой List-Id пуст.
  const unsubscribe = listUnsubscribeOf(parsed);
  // Правила человека: полка, папка, «прочитано». Правило другого ящика здесь
  // не срабатывает (row.id — ящик, с которого письмо пришло).
  const outcome = evaluateRules(await rulesFor(row), from.email, subject,
    { to: [...to, ...cc].map((a) => a.email), listId }, row.id);
  const ruleCategory = outcome.category;
  // Папку правила ставим и поверх «Спама» сервера: решение человека сильнее
  // догадки фильтра, как и с полками.
  const folder = outcome.folder ?? localFolder;
  // Полка одна на приём и на ящик поддержки: «Уведомления» и «Рассылки»
  // обращением не становятся (support-inbox.ts, аудит 16.10.2026).
  const category = ruleCategory
    ?? classifyMail(from.email, subject, {
      // List-Unsubscribe и Precedence: bulk — самые надёжные признаки массовой
      // рассылки; разбор письма их уже прочитал.
      listUnsubscribe: Boolean(parsed.headers?.get('list-unsubscribe')),
      bulk: /bulk|list/i.test(String(parsed.headers?.get('precedence') ?? '')),
    });
  // UID можно продвигать только после фиксации всех обязательных шагов. Иначе при
  // повторе уникальный Message-ID скроет недописанные вложения и обращение.
  const accepted = await runWithAccount(row.accountId, () => tx(async client => {
    const inserted = (await client.query(
      `INSERT INTO email_messages
         (account_id, mailbox_id, folder, direction, from_name, from_email,
          to_addrs, cc_addrs, bcc_addrs, subject, body_text, body_html, is_read,
          thread_id, in_reply_to, message_id, contact_id, sent_at, imap_account_id, source_address,
          category, category_manual, list_id, list_unsubscribe, list_unsubscribe_post)
       VALUES ($1,$2,$16,'in',$3,$4,$5::jsonb,$6::jsonb,'[]'::jsonb,$7,$8,$9,$18,$10,NULL,$11,NULL,$12,$13,$14,
               $15,$17,$19,$20,$21)
       ON CONFLICT (mailbox_id, message_id) DO NOTHING
       RETURNING id`,
      [row.accountId, mailboxId, from.name, from.email,
       JSON.stringify(to), JSON.stringify(cc), subject, text, html, threadId, messageId, sentAt,
       row.id, row.imapUser, category, folder, ruleCategory !== null, outcome.markRead, listId,
       unsubscribe?.unsubscribe ?? null, unsubscribe?.post ?? null]
    )).rows[0] as { id: number } | undefined;
    if (!inserted) return null;
    for (const labelId of outcome.labelIds) {
      await client.query(
        `INSERT INTO email_message_labels (message_id, label_id)
         VALUES ($1,$2) ON CONFLICT (message_id, label_id) DO NOTHING`,
        [inserted.id, labelId],
      );
    }
    await saveAttachments(inserted.id, parsed, client);
    let ticketId: number | null = null;
    if (row.supportLine && localFolder === 'inbox' && folder !== 'spam' && folder !== 'trash') {
      ticketId = await routeSupportInTransaction(client, {
        imapAccountId: row.id, accountId: row.accountId, teamId: row.supportTeamId,
        messageId, fromName: from.name, fromEmail: from.email, subject, text, html,
        inReplyTo: parsed.inReplyTo, references: parsed.references, headers: parsed.headers, category,
        categoryByRule: ruleCategory !== null,
        mailId: inserted.id,
      });
    }
    return { inserted, ticketId };
  }));
  if (!accepted) return 'duplicate';
  const { inserted, ticketId } = accepted;

  // Письмо должно быть видно и в карточке того, с кем переписка, а не только в
  // разделе «Почта». Сбой связывания не повод терять само письмо — оно уже
  // сохранено, поэтому ошибку только записываем в журнал.
  const feedMsg = { subject, text, fromName: from.name, fromEmail: from.email, direction: 'in' as const };
  let contactId: number | null = null;
  try {
    contactId = await linkMessageToContact(row.accountId, inserted.id, feedMsg);
  } catch (e) {
    lg.warn({ err: e, messageId: inserted.id }, 'не удалось связать письмо с контактом');
  }

  // Личный автоответ («Меня нет на месте»): только во «Входящих» и не в ящике
  // поддержки — клиентам линии отвечает линия, а не отпуск сотрудника (M7).
  // Только свежим письмам: первая синхронизация нового ящика или забор после
  // долгого сбоя не должны рассылать «я в отпуске» авторам писем месячной давности.
  const fresh = parsed.date instanceof Date && Date.now() - parsed.date.getTime() < AUTO_REPLY_MAX_AGE_MS;
  if (folder === 'inbox' && !row.supportLine && row.lastSyncAt != null && fresh) {
    await maybeAutoReply(
      { accountId: row.accountId, userId: row.userId, mailboxId, imapAccountId: row.id, inReplyTo: inserted.id, threadId },
      { fromEmail: from.email, subject, headers: parsed.headers ?? new Map(), boxAddress: row.imapUser },
    );
  }

  if (ticketId != null && contactId == null) {
    await linkMessageToRecordContact(row.accountId, inserted.id, ticketId, feedMsg).catch((e: unknown) => {
      lg.warn({ err: e, messageId: inserted.id, ticketId }, 'не удалось связать письмо с клиентом обращения');
    });
  }

  return 'inserted';
}

/** Автоответ — только письмам моложе суток. */
const AUTO_REPLY_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// Явные таймауты IMAP: по умолчанию ImapFlow ждёт до 90 с на соединение и 5 минут на сокет.
const IMAP_SYNC_TIMEOUTS = { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 60_000 } as const;
const IMAP_PROBE_TIMEOUTS = { connectionTimeout: 12_000, greetingTimeout: 12_000, socketTimeout: 25_000 } as const;

/** Синхронизировать один ящик: вернуть {inserted, lastUid}. Бросает при ошибке связи. */
export async function syncAccount(
  row: ImapSyncRow
): Promise<SyncResult> {
  resetRulesCache();
  await assertPublicHost(row.imapHost, { allowSyntheticTestDomain: true });
  // OAuth-ящик — вход по XOAUTH2 (accessToken), обычный — по паролю.
  const auth = row.authType === 'oauth'
    ? { user: row.imapUser, accessToken: await accessTokenFor(row.id) }
    : { user: row.imapUser, pass: row.imapPass };
  const client = new ImapFlow({
    host: row.imapHost, port: row.imapPort, secure: row.useSsl,
    auth,
    ...IMAP_SYNC_TIMEOUTS,
    logger: false,
  });
  // ImapFlow эмитит 'error' асинхронно (сброс TLS-сокета и т.п.); без подписчика
  // Node роняет ВЕСЬ процесс (unhandled 'error' event). Ошибки операций и так
  // ловятся try/catch выше — здесь глушим только событие.
  client.on('error', () => { /* обработано в await-цепочке syncAccount */ });
  await client.connect();
  let inserted = 0;
  let maxUid = row.lastUid;
  let boxUidValidity: number | null = null;
  let restarted = false;
  let spamLastUid = row.spamLastUid;
  let spamUidValidity = row.spamUidValidity;
  let discoveredSpamFolder: string | null = null;
  let spamError: string | null = null;
  let sent: SentSyncResult | null = null;
  const toDelete: number[] = []; // UID, которые можно удалить с сервера (при delete_on_fetch)
  // Список папок нужен и спаму, и «Отправленным» — просим у сервера один раз.
  // При сбое сбрасываем кэш, чтобы изолированная ошибка спама не блокировала «Отправленные».
  let folderList: Promise<ListResponse[]> | null = null;
  const listFolders = (): Promise<ListResponse[]> => {
    if (!folderList) {
      folderList = client.list().catch((e) => {
        folderList = null;
        throw e;
      });
    }
    return folderList;
  };
  try {
    const folder = row.folder || 'INBOX';
    // Первый забор без удаления: не тянем всю историю, стартуем с (uidNext - CAP).
    // При delete_on_fetch забираем ВСЁ (потом удалим с сервера), иначе старое зависло бы.
    // STATUS и проверку UIDVALIDITY выполняем в обоих режимах, иначе пересоздание папки
    // при delete_on_fetch заморозит приём (#648).
    let sinceUid = row.lastUid;
    const status = await client.status(folder, { uidNext: true, uidValidity: true });
    const uidNext = Number(status.uidNext ?? 1);
    boxUidValidity = status.uidValidity == null ? null : Number(status.uidValidity);
    if (sinceUid === 0) {
      if (!row.deleteOnFetch) {
        sinceUid = firstSyncStart(uidNext);
        maxUid = sinceUid;
      }
    } else {
      // Ящик мог переехать или быть пересоздан — тогда прежний курсор врёт.
      const cursor = resolveCursor(
        { lastUid: row.lastUid, uidValidity: row.uidValidity },
        { uidNext, uidValidity: boxUidValidity },
        { fullRestart: row.deleteOnFetch },
      );
      restarted = cursor.restarted;
      sinceUid = cursor.sinceUid;
      if (restarted) maxUid = sinceUid;
    }
    const mailboxId = await resolveMailboxId(row);
    const lock = await client.getMailboxLock(folder);
    try {
      for await (const msg of client.fetch(`${sinceUid + 1}:*`, { uid: true, source: true }, { uid: true })) {
        const uid = Number(msg.uid);
        if (uid <= sinceUid) continue;
        if (!msg.source) throw new Error(t('IMAP UID {v0}: письмо не получено целиком', { v0: uid }));
        try {
          const parsed = await simpleParser(msg.source);
          const status = await insertInbound(row, mailboxId, parsed, uid);
          if (status === 'inserted') inserted++;
          // Письмо у нас (новое или дубль) — можно удалить с сервера при delete_on_fetch.
          if (row.deleteOnFetch) toDelete.push(uid);
        } catch (cause) {
          // Курсор нельзя двигать через письмо, которое не сохранилось:
          // временный сбой БД иначе превращается в незаметную потерю письма.
          throw new Error(t('IMAP UID {v0}: не удалось принять письмо', { v0: uid }), { cause });
        }
        if (uid > maxUid) maxUid = uid;
      }
      // Удаляем забранные письма с сервера (помечает \Deleted и делает EXPUNGE).
      if (row.deleteOnFetch && toDelete.length > 0) {
        await client.messageDelete(toDelete, { uid: true });
      }
    } finally {
      lock.release();
    }
    // UID и UIDVALIDITY действуют только внутри одной папки IMAP. Спам читаем
    // собственным курсором и сохраняем отдельно, иначе новые письма теряются.
    // null — автоопределение \Junk/Spam для уже подключённых и новых ящиков;
    // пустая строка — явный выбор «не забирать спам».
    // Ошибки папки «Спам» изолированы так же, как «Отправленных» (#479): сбой
    // спама не должен терять курсор «Входящих» и останавливать «Отправленные».
    let spamFolder = row.spamFolder;
    try {
      const autoDiscoverSpam = spamFolder === null;
      if (autoDiscoverSpam) {
        const folders = await listFolders();
        spamFolder = folders.find((f) => f.specialUse === '\\Junk')?.path
          ?? folders.find((f) => /(^|[/.])(spam|junk|спам|нежелательн)/i.test(f.path))?.path
          ?? '';
      }
      if (spamFolder && spamFolder !== folder) {
        const status = await client.status(spamFolder, { uidNext: true, uidValidity: true });
        const uidNext = Number(status.uidNext ?? 1);
        const nextSpamUidValidity = status.uidValidity == null ? null : Number(status.uidValidity);
        const nextSpamSince = folderCursor(
          { lastUid: spamLastUid, uidValidity: row.spamUidValidity },
          { uidNext, uidValidity: nextSpamUidValidity },
        );
        const spamLock = await client.getMailboxLock(spamFolder);
        // Найденную папку и обновлённый курсор запоминаем только после открытия:
        // ошибочную догадку незачем записывать в настройки ящика (аудит 16.10.2026, L9).
        if (autoDiscoverSpam) discoveredSpamFolder = spamFolder;
        spamUidValidity = nextSpamUidValidity;
        spamLastUid = nextSpamSince;
        try {
          for await (const msg of client.fetch(`${spamLastUid + 1}:*`, { uid: true, source: true }, { uid: true })) {
            const uid = Number(msg.uid);
            if (uid <= spamLastUid) continue;
            if (!msg.source) throw new Error(t('IMAP Spam UID {v0}: письмо не получено целиком', { v0: uid }));
            try {
              const parsed = await simpleParser(msg.source);
              if (await insertInbound(row, mailboxId, parsed, uid, 'spam') === 'inserted') inserted++;
            } catch (cause) {
              throw new Error(t('IMAP Spam UID {v0}: не удалось принять письмо', { v0: uid }), { cause });
            }
            spamLastUid = uid;
          }
        } finally {
          spamLock.release();
        }
      }
    } catch (e) {
      spamError = describeImapError(e).slice(0, 500);
      lg.warn({ err: e, imapAccountId: row.id, folder: spamFolder }, 'папка «Спам» не прочитана');
    }
    // «Отправленные» — последними и со своей обработкой ошибок: сбой этой
    // папки не должен останавливать приём «Входящих» (#60721).
    sent = await syncSentFolder(client, row, mailboxId, {
      exclude: [folder, spamFolder ?? ''], listFolders,
    });
  } finally {
    await client.logout().catch(() => { /* соединение всё равно закрываем */ });
  }
  return {
    inserted, lastUid: maxUid, uidValidity: boxUidValidity, restarted, spamLastUid, spamUidValidity,
    spamFolder: discoveredSpamFolder, spamError, sent,
  };
}

/** Итог прохода по ящику — его сохраняет saveSyncResult. */
export interface SyncResult {
  inserted: number;
  lastUid: number;
  uidValidity: number | null;
  restarted: boolean;
  spamLastUid: number;
  spamUidValidity: number | null;
  /** Спам-папка, найденная автоматически в этом проходе (её надо запомнить). */
  spamFolder: string | null;
  /** Ошибка чтения папки «Спам» (изолирована от «Входящих» и «Отправленных»). */
  spamError?: string | null;
  /** Итог чтения «Отправленных»; null — до них проход не дошёл. */
  sent: SentSyncResult | null;
}

/** Ящик уже синхронизируется другим проходом. */
export class MailboxBusyError extends Error {
  readonly status = 409;
  constructor() {
    super('Ящик уже проверяется — новые письма появятся через минуту');
    this.name = 'MailboxBusyError';
  }
}

/*
 * Пространство advisory-блокировок синхронизации ящика («imap»). Ключ — пара
 * (пространство, id ящика): не пересекается с блокировками по id записей.
 */
const SYNC_LOCK_SPACE = 0x696d6170;

/**
 * Синхронизировать ящик и сохранить курсор — под блокировкой ящика.
 *
 * Было (аудит 16.10.2026, M4): фоновый опрос, «Синхронизировать сейчас» и
 * «Проверить почту» могли идти по одному ящику одновременно: оба прохода
 * качали одно и то же, оба проходили проверку дубля, письмо ложилось дважды.
 * Стало: сессионная pg_try_advisory_lock на id ящика — второй проход не ждёт,
 * а сразу получает MailboxBusyError (фоновый цикл его просто пропускает).
 * Блокировка сессионная, а не транзакционная: проход длится минуты, держать
 * всё это время открытую транзакцию нельзя. Обрыв соединения её снимает.
 */
export async function syncAccountLocked(row: ImapSyncRow): Promise<SyncResult> {
  const lockClient = await bypassConnect();
  let released = false;
  try {
    const got = (await lockClient.query(
      'SELECT pg_try_advisory_lock($1::int, $2::int) AS ok', [SYNC_LOCK_SPACE, row.id]
    )).rows[0] as { ok: boolean } | undefined;
    if (!got?.ok) throw new MailboxBusyError();
    let unlocked = false;
    try {
      const result = await syncAccount(row);
      await saveSyncResult(row.id, result.lastUid, null, {
        uidValidity: result.uidValidity, inbound: result.inserted,
        spamLastUid: result.spamLastUid, spamUidValidity: result.spamUidValidity,
        spamFolder: result.spamFolder,
        ...(result.sent ? { sent: result.sent } : {}),
      });
      return result;
    } finally {
      await lockClient.query('SELECT pg_advisory_unlock($1::int, $2::int)', [SYNC_LOCK_SPACE, row.id])
        .then(() => { unlocked = true; })
        .catch((e: unknown) => lg.warn({ err: e, imapAccountId: row.id }, 'блокировка ящика не снята'));
      // Не снялась — соединение закрываем, а не возвращаем в пул: иначе
      // блокировка жила бы на нём, и ящик «вечно синхронизировался».
      if (!unlocked) { lockClient.release(true); released = true; }
    }
  } finally {
    if (!released) lockClient.release();
  }
}

/** Проверить соединение с IMAP (для кнопки «Проверить»). */
/** Проверка IMAP: паролем или ключом входа (ящик «Войти через …»). */
export async function verifyImap(cfg: {
  host: string; port: number; secure: boolean; user: string; pass?: string; accessToken?: string; folder?: string;
}): Promise<void> {
  await assertPublicHost(cfg.host);
  const client = new ImapFlow({
    host: cfg.host, port: cfg.port, secure: cfg.secure,
    auth: cfg.accessToken ? { user: cfg.user, accessToken: cfg.accessToken } : { user: cfg.user, pass: cfg.pass ?? '' },
    ...IMAP_PROBE_TIMEOUTS,
    logger: false,
  });
  client.on('error', () => { /* см. syncAccount: не даём уронить процесс */ });
  await client.connect();
  try {
    const lock = await client.getMailboxLock(cfg.folder || 'INBOX');
    lock.release();
  } finally {
    await client.logout().catch(() => { /* закрываем в любом случае */ });
  }
}

/** Папки, которые реально объявляет сервер подключённого ящика (IMAP LIST). */
export async function discoverImapFolders(row: ImapSyncRow): Promise<Array<{ path: string; role: string | null }>> {
  await assertPublicHost(row.imapHost);
  const auth = row.authType === 'oauth'
    ? { user: row.imapUser, accessToken: await accessTokenFor(row.id) }
    : { user: row.imapUser, pass: row.imapPass };
  const client = new ImapFlow({
    host: row.imapHost, port: row.imapPort, secure: row.useSsl, auth, ...IMAP_PROBE_TIMEOUTS, logger: false,
  });
  client.on('error', () => { /* ошибки операций обрабатываются вызывающим */ });
  await client.connect();
  try {
    const folders = await client.list();
    return folders
      .filter((f) => !f.flags.has('\\Noselect'))
      .slice(0, 500)
      .map((f) => ({ path: f.path, role: f.specialUse ?? null }));
  } finally {
    await client.logout().catch(() => {});
  }
}

/*
 * Сколько ошибок подряд терпим, прежде чем сказать хозяину ящика.
 *
 * Опрос идёт раз в две минуты, значит 30 ошибок — это час непрерывной
 * неудачи: короткий обрыв связи или перезагрузка почтового сервера в него не
 * попадут, а настоящая поломка — попадёт. Дальше повторяем раз в сутки
 * (720 проходов), чтобы предупреждение не превратилось в шум, который
 * перестают читать.
 *
 * Нужно это потому, что тишину никто не замечает: ящик user@example.com молчал
 * одиннадцать дней, и узнали об этом, когда человек сам открыл веб-почту
 * провайдера и увидел там 362 непрочитанных письма (21.09.2026).
 */
const MUTE_ALERT_AFTER = 30;
const MUTE_ALERT_REPEAT = 720;

/** «21.09.2026, 14:05» в заданном поясе — дата в уведомлении всегда с годом. */
export function formatSinceDate(at: Date, timeZone: string): string {
  return at.toLocaleString(intlLocale(), {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone,
  });
}

/** Предупредить владельца ящика, что приём не работает уже давно. */
export async function warnOwnerIfMute(row: ImapSyncRow, error: string): Promise<void> {
  const state = (await bypassQuery(
    `SELECT fail_streak AS "failStreak", last_success_at AS "lastSuccessAt"
       FROM email_imap_accounts WHERE id = $1`,
    [row.id]
  )).rows[0] as { failStreak: number; lastSuccessAt: Date | null } | undefined;
  const streak = Number(state?.failStreak ?? 0);
  const due = streak === MUTE_ALERT_AFTER
    || (streak > MUTE_ALERT_AFTER && (streak - MUTE_ALERT_AFTER) % MUTE_ALERT_REPEAT === 0);
  if (!due) return;

  // Дата — с годом и в поясе человека: «с 21.09, 14:05» по времени сервера
  // через полгода читалось как вчера (аудит 16.10.2026, M9).
  const since = state?.lastSuccessAt
    ? `с ${formatSinceDate(state.lastSuccessAt, await ownerTimezone(row.userId))}`
    : 'ни разу не получилось';
  // Если домен доставляет почту не туда, откуда мы читаем, — самое время это
  // сказать: именно так выглядел переезд user@example.com с Яндекса на Beget.
  const { serverHintFor } = await import('./server-mismatch.js');
  const hint = await serverHintFor(row.imapUser, row.imapHost, { patient: true }).catch(() => null);
  const { notify } = await import('../notifications.js');
  // Фоновый воркер работает без ALS-контекста аккаунта: под FORCE RLS без
  // runWithAccount pool.query выставляет app.current_account='0', и notify
  // не находит получателя (#493).
  await runWithAccount(row.accountId, () => notify(
    row.accountId, row.userId, 'mail_sync_failed',
    `Почта ${row.imapUser} не забирается ${since}: ${error.slice(0, 120)}. `
    + (hint ?? 'Проверьте настройки ящика в разделе «Почта».')
  ));
}

/** Прогнать синхронизацию всех включённых ящиков. Возвращает суммарно принято. */
export async function syncAllEnabled(log?: (m: string) => void): Promise<number> {
  const rows = await listEnabledSyncRows();
  let total = 0;
  for (const row of rows) {
    try {
      const { inserted, restarted } = await syncAccountLocked(row);
      total += inserted;
      /*
       * Ящик начал нумерацию заново — скажем об этом вслух. Это либо переезд
       * между провайдерами, либо пересозданная папка: почта после такого
       * пропускает всё, что пришло между переездом и первым проходом, и человек
       * должен об этом знать, а не обнаруживать дыру через месяц.
       */
      if (restarted) {
        log?.(`imap: ящик #${row.id} (${row.imapUser}) — нумерация писем началась заново, курсор сброшен`);
      }
      // insertInbound уже применил правила и классификацию. Повторный
      // reclassifyAll здесь стирал пользовательские правила первого приёма.
      if (inserted > 0) log?.(`imap: ящик #${row.id} (${row.imapUser}) — принято ${inserted}`);
    } catch (e) {
      // Ящик сейчас проверяет человек вручную — это не ошибка приёма.
      if (e instanceof MailboxBusyError) continue;
      const msg = describeImapError(e);
      await saveSyncResult(row.id, row.lastUid, msg.slice(0, 500));
      log?.(`imap: ящик #${row.id} (${row.imapUser}) — ошибка: ${msg}`);
      await warnOwnerIfMute(row, msg).catch((warnErr: unknown) => {
        lg.warn({ err: warnErr, imapAccountId: row.id, accountId: row.accountId },
          'не удалось отправить предупреждение mail_sync_failed');
      });
    }
  }
  return total;
}
