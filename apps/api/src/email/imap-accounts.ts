// IMAP-ящики сотрудников: конфигурация приёма входящей почты. Пара к
// external-accounts.ts (SMTP-отправка). Скоуп — аккаунт + владелец, изоляция
// через WHERE (как 0044/email_external_accounts). imap_pass наружу не отдаётся:
// шифруется тем же crypto, что и smtp_pass; для sync-строк расшифровывается.

import { pool, tx, bypassQuery } from '../db.js';
import { accountId } from '../metamodel.js';
import { encryptSecret, decryptSecret } from '../security/crypto.js';
import { assertPublicHost } from '../security/outbound-http.js';
import type { SentSyncResult } from './imap-sent.js';

export interface ImapViewer {
  userId: number;
  role: string;
}

/** IMAP-ящик (без пароля) — то, что отдаём в API. */
export interface ImapAccount {
  id: number;
  imapHost: string;
  imapPort: number;
  imapUser: string;
  useSsl: boolean;
  folder: string;
  spamFolder: string | null;
  enabled: boolean;
  deleteOnFetch: boolean;
  lastUid: number;
  lastSyncAt: string | null;
  lastError: string | null;
  /** Рабочий ящик: переписка с клиентами видна команде в карточке контрагента (0279). */
  teamFeed: boolean;
}

export interface ImapAccountInput {
  imapHost: string;
  imapPort?: number;
  imapUser: string;
  imapPass?: string;
  useSsl?: boolean;
  folder?: string;
  spamFolder?: string | null;
  enabled?: boolean;
  deleteOnFetch?: boolean;
}

/** Строка для фоновой синхронизации: с расшифрованным паролем и скоупом. */
export interface ImapSyncRow {
  id: number;
  accountId: number;
  userId: number;
  mailboxId: number | null;
  imapHost: string;
  imapPort: number;
  imapUser: string;
  imapPass: string;
  useSsl: boolean;
  folder: string;
  spamFolder: string | null;
  spamLastUid: number;
  spamUidValidity: number | null;
  deleteOnFetch: boolean;
  lastUid: number;
  /**
   * Метка нумерации папки на сервере. Разошлась с сохранённой — значит ящик
   * пересоздан или переехал, и курсор из прошлой жизни надо забыть.
   */
  uidValidity: number | null;
  authType: 'password' | 'oauth';
  /** null — ящик ещё ни разу не синхронизировался. */
  lastSyncAt: string | null;
  /** Ящик поддержки: письма клиентов становятся обращениями (0130). */
  supportLine: boolean;
  /** Команда обращений ящика; null — команда по умолчанию. */
  supportTeamId: number | null;
  /**
   * Папка «Отправленные» на сервере (0145): null — определять самому, '' — не
   * забирать. Курсор свой: UID действуют только внутри одной папки IMAP.
   */
  sentFolder: string | null;
  sentLastUid: number;
  sentUidValidity: number | null;
  /** Класть копию отправленного из ERP в «Отправленные» сервера (IMAP APPEND). */
  appendSent: boolean;
}

interface Row {
  id: number; imapHost: string; imapPort: number; imapUser: string;
  useSsl: boolean; folder: string; spamFolder: string | null; enabled: boolean; deleteOnFetch: boolean; lastUid: number;
  lastSyncAt: string | null; lastError: string | null;
  /** Рабочий ящик: переписка с клиентами видна команде в карточке контрагента (0279). */
  teamFeed: boolean; supportLine: boolean;
}

const SELECT_COLS = `
  id, imap_host AS "imapHost", imap_port AS "imapPort", imap_user AS "imapUser",
  use_ssl AS "useSsl", folder, spam_folder AS "spamFolder", enabled, delete_on_fetch AS "deleteOnFetch", last_uid AS "lastUid",
  last_sync_at AS "lastSyncAt", last_error AS "lastError", team_feed AS "teamFeed", support_line AS "supportLine"`;

// Столбцы для sync-строки (с расшифровкой пароля вызывающим).
const SYNC_COLS = `
  id, account_id AS "accountId", user_id AS "userId", mailbox_id AS "mailboxId",
  imap_host AS "imapHost", imap_port AS "imapPort", imap_user AS "imapUser",
  imap_pass AS "imapPass", use_ssl AS "useSsl", folder, spam_folder AS "spamFolder",
  spam_last_uid AS "spamLastUid", spam_uid_validity AS "spamUidValidity",
  delete_on_fetch AS "deleteOnFetch", last_uid AS "lastUid", auth_type AS "authType",
  uid_validity AS "uidValidity", last_sync_at AS "lastSyncAt",
  support_line AS "supportLine", support_team_id AS "supportTeamId",
  sent_folder AS "sentFolder", sent_last_uid AS "sentLastUid", sent_uid_validity AS "sentUidValidity",
  append_sent AS "appendSent"`;

function toAccount(r: Row): ImapAccount {
  return { ...r };
}

/** Список IMAP-ящиков текущего сотрудника. */
export async function listImapAccounts(viewer: ImapViewer): Promise<ImapAccount[]> {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT ${SELECT_COLS} FROM email_imap_accounts WHERE account_id=$1 AND user_id=$2 ORDER BY id`,
    [acc, viewer.userId]
  )).rows as Row[];
  return rows.map(toAccount);
}

/** Добавить IMAP-ящик. */
export async function createImapAccount(viewer: ImapViewer, input: ImapAccountInput): Promise<ImapAccount> {
  await assertPublicHost(input.imapHost, { allowSyntheticTestDomain: true });
  const acc = await accountId();
  const row = (await pool.query(
    `INSERT INTO email_imap_accounts
       (account_id, user_id, imap_host, imap_port, imap_user, imap_pass, use_ssl, folder, spam_folder, enabled, delete_on_fetch)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING ${SELECT_COLS}`,
    [acc, viewer.userId, input.imapHost, input.imapPort ?? 993, input.imapUser,
     encryptSecret(input.imapPass ?? ''), input.useSsl !== false, input.folder ?? 'INBOX', input.spamFolder ?? null,
     input.enabled !== false, !!input.deleteOnFetch]
  )).rows[0] as Row;
  return toAccount(row);
}

/** Обновить IMAP-ящик (пароль меняем только если передан непустым). */
export async function updateImapAccount(viewer: ImapViewer, id: number, input: ImapAccountInput): Promise<ImapAccount> {
  await assertPublicHost(input.imapHost, { allowSyntheticTestDomain: true });
  const acc = await accountId();
  // Плейсхолдеры строим подряд (без «дыр»): imap_pass добавляем только при непустом
  // пароле, иначе Postgres не может вывести тип неиспользованного параметра.
  const params: unknown[] = [acc, viewer.userId, id];
  const sets: string[] = [];
  const set = (col: string, value: unknown): void => {
    params.push(value);
    sets.push(`${col}=$${params.length}`);
  };
  /*
   * Сменили сервер, логин или папку — курсор из прошлой жизни не годится.
   *
   * Иначе выходит ловушка: ящик user@example.com переехал на другой сервер, где
   * нумерация писем начинается заново, а ERP продолжала просить «письма новее
   * 20241». Подключение проходило, ошибок не было, писем не было — и человек
   * решал, что перенастройка не помогла (21.09.2026).
   */
  const prev = (await pool.query(
    `SELECT imap_host AS "imapHost", imap_user AS "imapUser", folder, spam_folder AS "spamFolder"
       FROM email_imap_accounts WHERE account_id=$1 AND user_id=$2 AND id=$3`,
    [acc, viewer.userId, id]
  )).rows[0] as { imapHost: string; imapUser: string; folder: string; spamFolder: string | null } | undefined;
  const movedElsewhere = prev != null && (
    prev.imapHost !== input.imapHost
    || prev.imapUser !== input.imapUser
    || prev.folder !== (input.folder ?? 'INBOX')
  );

  set('imap_host', input.imapHost);
  set('imap_port', input.imapPort ?? 993);
  set('imap_user', input.imapUser);
  if (movedElsewhere) {
    set('last_uid', 0);
    set('uid_validity', null);
    set('last_error', null);
    set('fail_streak', 0);
    set('spam_last_uid', 0);
    set('spam_uid_validity', null);
    set('sent_last_uid', 0);
    set('sent_uid_validity', null);
    set('sent_error', null);
  } else if (input.spamFolder !== undefined && prev?.spamFolder !== input.spamFolder) {
    set('spam_last_uid', 0);
    set('spam_uid_validity', null);
  }
  if (input.imapPass != null && input.imapPass.length > 0) set('imap_pass', encryptSecret(input.imapPass));
  set('use_ssl', input.useSsl !== false);
  set('folder', input.folder ?? 'INBOX');
  if (input.spamFolder !== undefined) set('spam_folder', input.spamFolder);
  set('enabled', input.enabled !== false);
  set('delete_on_fetch', !!input.deleteOnFetch);
  const row = (await pool.query(
    `UPDATE email_imap_accounts SET ${sets.join(', ')}
     WHERE account_id=$1 AND user_id=$2 AND id=$3
     RETURNING ${SELECT_COLS}`,
    params
  )).rows[0] as Row | undefined;
  if (!row) throw Object.assign(new Error('IMAP-ящик не найден'), { status: 404 });
  return toAccount(row);
}

/** Удалить IMAP-ящик. */
export async function deleteImapAccount(viewer: ImapViewer, id: number): Promise<{ ok: true }> {
  const acc = await accountId();
  const res = await pool.query(
    `DELETE FROM email_imap_accounts WHERE account_id=$1 AND user_id=$2 AND id=$3`,
    [acc, viewer.userId, id]
  );
  if (!res.rowCount) throw Object.assign(new Error('IMAP-ящик не найден'), { status: 404 });
  return { ok: true };
}

/** Одна sync-строка сотрудника (с расшифрованным паролем). Пустой пароль в input
 *  при указанном id → берём сохранённый (как в testExternalAccount). */
export async function syncRowOf(viewer: ImapViewer, id: number): Promise<ImapSyncRow | null> {
  const acc = await accountId();
  const r = (await pool.query(
    `SELECT ${SYNC_COLS} FROM email_imap_accounts WHERE account_id=$1 AND user_id=$2 AND id=$3`,
    [acc, viewer.userId, id]
  )).rows[0] as (Omit<ImapSyncRow, 'imapPass'> & { imapPass: string }) | undefined;
  if (!r) return null;
  return { ...r, imapPass: decryptSecret(r.imapPass) };
}

/** Sync-строка ящика по id без проверки владельца — для фоновой отправки (superuser). */
export async function syncRowById(id: number): Promise<ImapSyncRow | null> {
  const r = (await bypassQuery(
    `SELECT ${SYNC_COLS} FROM email_imap_accounts WHERE id=$1`, [id]
  )).rows[0] as (Omit<ImapSyncRow, 'imapPass'> & { imapPass: string }) | undefined;
  return r ? { ...r, imapPass: decryptSecret(r.imapPass) } : null;
}

/** Все включённые IMAP-ящики всех аккаунтов — для фонового поллера (superuser). */
export async function listEnabledSyncRows(): Promise<ImapSyncRow[]> {
  const rows = (await bypassQuery(
    `SELECT ${SYNC_COLS} FROM email_imap_accounts WHERE enabled=true ORDER BY id`
  )).rows as (Omit<ImapSyncRow, 'imapPass'> & { imapPass: string })[];
  return rows.map((r) => ({ ...r, imapPass: decryptSecret(r.imapPass) }));
}

/**
 * Обновить курсор и итог синхронизации (superuser: вызывается из поллера).
 *
 * Кроме курсора ведём три отметки, без которых поломка приёма невидима:
 * last_success_at (когда опрос в последний раз прошёл без ошибки),
 * last_inbound_at (когда в последний раз пришло письмо) и fail_streak (ошибок
 * подряд). Прежде был только last_error, и его затирал первый же успешный —
 * пусть и пустой — проход: ящик, молчавший 11 дней, выглядел здоровым.
 */
export async function saveSyncResult(
  id: number, lastUid: number, error: string | null,
  opts: {
    uidValidity?: number | null; inbound?: number; spamLastUid?: number; spamUidValidity?: number | null;
    /** Спам-папка, найденная автоматически: запоминаем, только если её не выбирали. */
    spamFolder?: string | null;
    /** Итог чтения «Отправленных»; нет — проход до них не дошёл, их поля не трогаем. */
    sent?: SentSyncResult;
  } = {}
): Promise<void> {
  const sent = opts.sent;
  await bypassQuery(
    `UPDATE email_imap_accounts
        SET last_uid = $2,
            sent_last_uid = COALESCE($9, sent_last_uid),
            sent_uid_validity = COALESCE($10, sent_uid_validity),
            sent_folder = CASE WHEN sent_folder IS NULL THEN COALESCE($11::text, sent_folder) ELSE sent_folder END,
            sent_synced_at = CASE WHEN $12::boolean THEN now() ELSE sent_synced_at END,
            sent_error = CASE WHEN $13::boolean THEN $14::text ELSE sent_error END,
            last_sync_at = now(),
            last_error = $3,
            uid_validity = COALESCE($4, uid_validity),
            spam_last_uid = COALESCE($6, spam_last_uid),
            spam_uid_validity = COALESCE($7, spam_uid_validity),
            spam_folder = CASE WHEN spam_folder IS NULL THEN COALESCE($8::text, spam_folder) ELSE spam_folder END,
            last_success_at = CASE WHEN $3::text IS NULL THEN now() ELSE last_success_at END,
            last_inbound_at = CASE WHEN $5::int > 0 THEN now() ELSE last_inbound_at END,
            fail_streak = CASE WHEN $3::text IS NULL THEN 0 ELSE fail_streak + 1 END
      WHERE id = $1`,
    [id, lastUid, error, opts.uidValidity ?? null, opts.inbound ?? 0,
     opts.spamLastUid ?? null, opts.spamUidValidity ?? null, opts.spamFolder || null,
     sent?.lastUid ?? null, sent?.uidValidity ?? null, sent?.discoveredFolder || null,
     sent?.status === 'ok', sent != null, sent?.error ?? null]
  );
}
