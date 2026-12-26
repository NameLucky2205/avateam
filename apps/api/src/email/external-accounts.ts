// Внешние почтовые адреса сотрудников: пер-юзерные SMTP-ящики для отправки
// писем «от своего адреса» (как «Внешние адреса сотрудников» в Planfix).
// Скоуп — аккаунт + владелец. smtp_pass наружу через API не отдаётся.

import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { verifySmtp, type SmtpConfig } from './provider.js';
import { encryptSecret, decryptSecret } from '../security/crypto.js';
import { assertPublicHost } from '../security/outbound-http.js';

export interface ExtViewer {
  userId: number;
  role: string;
}

/** Внешний адрес (без пароля) — то, что отдаём в API. */
export interface ExternalAccount {
  id: number;
  fromName: string;
  fromEmail: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  useSsl: boolean;
  useTls: boolean;
  replyToSelf: boolean;
  saveToSent: boolean;
  isDefault: boolean;
  signature: string;
}

export interface ExternalAccountInput {
  fromName?: string;
  fromEmail: string;
  smtpHost: string;
  smtpPort?: number;
  smtpUser?: string;
  smtpPass?: string;
  useSsl?: boolean;
  useTls?: boolean;
  replyToSelf?: boolean;
  saveToSent?: boolean;
  isDefault?: boolean;
  signature?: string;
}

interface Row {
  id: number; fromName: string; fromEmail: string; smtpHost: string; smtpPort: number;
  smtpUser: string; useSsl: boolean; useTls: boolean; replyToSelf: boolean;
  saveToSent: boolean; isDefault: boolean; signature: string;
}

const SELECT_COLS = `
  id, from_name AS "fromName", from_email AS "fromEmail", smtp_host AS "smtpHost",
  smtp_port AS "smtpPort", smtp_user AS "smtpUser", use_ssl AS "useSsl", use_tls AS "useTls",
  reply_to_self AS "replyToSelf", save_to_sent AS "saveToSent", is_default AS "isDefault", signature`;

function toAccount(r: Row): ExternalAccount {
  return { ...r };
}

/** SMTP-конфиг для nodemailer из полей ящика. Пароль расшифровывается (legacy-плейнтекст
 * проходит как есть) в момент использования. */
function smtpConfigOf(a: { smtpHost: string; smtpPort: number; smtpUser: string; smtpPass: string; useSsl: boolean; useTls: boolean }): SmtpConfig {
  return { host: a.smtpHost, port: a.smtpPort, secure: a.useSsl, requireTls: a.useTls, user: a.smtpUser, pass: decryptSecret(a.smtpPass) };
}

/** Заголовок From: «Имя» <email> либо просто email. */
function fromHeader(fromName: string, fromEmail: string): string {
  const name = (fromName || '').replace(/"/g, '').trim();
  return name ? `"${name}" <${fromEmail}>` : fromEmail;
}

/** Список внешних адресов текущего сотрудника. */
export async function listExternalAccounts(viewer: ExtViewer): Promise<ExternalAccount[]> {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT ${SELECT_COLS} FROM email_external_accounts WHERE account_id=$1 AND user_id=$2 ORDER BY is_default DESC, id`,
    [acc, viewer.userId]
  )).rows as Row[];
  return rows.map(toAccount);
}

/** Снять флаг default со всех адресов сотрудника (внутри транзакции). */
async function clearDefault(c: import('pg').PoolClient, acc: number, userId: number, exceptId?: number): Promise<void> {
  await c.query(
    `UPDATE email_external_accounts SET is_default=false WHERE account_id=$1 AND user_id=$2 ${exceptId ? 'AND id<>$3' : ''}`,
    exceptId ? [acc, userId, exceptId] : [acc, userId]
  );
}

/** Добавить внешний адрес. */
export async function createExternalAccount(viewer: ExtViewer, input: ExternalAccountInput): Promise<ExternalAccount> {
  await assertPublicHost(input.smtpHost, { allowSyntheticTestDomain: true });
  const acc = await accountId();
  return tx(async (c) => {
    if (input.isDefault) await clearDefault(c, acc, viewer.userId);
    const row = (await c.query(
      `INSERT INTO email_external_accounts
         (account_id, user_id, from_name, from_email, smtp_host, smtp_port, smtp_user, smtp_pass,
          use_ssl, use_tls, reply_to_self, save_to_sent, is_default, signature)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING ${SELECT_COLS}`,
      [acc, viewer.userId, input.fromName ?? '', input.fromEmail, input.smtpHost, input.smtpPort ?? 587,
       input.smtpUser ?? '', encryptSecret(input.smtpPass ?? ''), !!input.useSsl, !!input.useTls,
       !!input.replyToSelf, input.saveToSent !== false, !!input.isDefault, input.signature ?? '']
    )).rows[0] as Row;
    return toAccount(row);
  });
}

/** Обновить внешний адрес (пароль меняем только если передан непустым). */
export async function updateExternalAccount(viewer: ExtViewer, id: number, input: ExternalAccountInput): Promise<ExternalAccount> {
  await assertPublicHost(input.smtpHost, { allowSyntheticTestDomain: true });
  const acc = await accountId();
  return tx(async (c) => {
    if (input.isDefault) await clearDefault(c, acc, viewer.userId, id);
    // Список SET строим динамически: smtp_pass добавляем только при непустом пароле,
    // чтобы плейсхолдеры шли подряд ($4, $5, …) без «дыр» (иначе Postgres не может
    // определить тип неиспользованного параметра).
    const params: unknown[] = [acc, viewer.userId, id];
    const sets: string[] = [];
    const set = (col: string, value: unknown): void => {
      params.push(value);
      sets.push(`${col}=$${params.length}`);
    };
    set('from_name', input.fromName ?? '');
    set('from_email', input.fromEmail);
    set('smtp_host', input.smtpHost);
    set('smtp_port', input.smtpPort ?? 587);
    set('smtp_user', input.smtpUser ?? '');
    if (input.smtpPass != null && input.smtpPass.length > 0) set('smtp_pass', encryptSecret(input.smtpPass));
    set('use_ssl', !!input.useSsl);
    set('use_tls', !!input.useTls);
    set('reply_to_self', !!input.replyToSelf);
    set('save_to_sent', input.saveToSent !== false);
    set('is_default', !!input.isDefault);
    set('signature', input.signature ?? '');
    const row = (await c.query(
      `UPDATE email_external_accounts SET ${sets.join(', ')}
       WHERE account_id=$1 AND user_id=$2 AND id=$3
       RETURNING ${SELECT_COLS}`,
      params
    )).rows[0] as Row | undefined;
    if (!row) throw Object.assign(new Error('Внешний адрес не найден'), { status: 404 });
    return toAccount(row);
  });
}

/** Удалить внешний адрес. */
export async function deleteExternalAccount(viewer: ExtViewer, id: number): Promise<{ ok: true }> {
  const acc = await accountId();
  const res = await pool.query(
    `DELETE FROM email_external_accounts WHERE account_id=$1 AND user_id=$2 AND id=$3`,
    [acc, viewer.userId, id]
  );
  if (!res.rowCount) throw Object.assign(new Error('Внешний адрес не найден'), { status: 404 });
  return { ok: true };
}

const RETYPE_PASSWORD = 'Сервер или логин изменены — введите пароль, чтобы проверить новое подключение';

export function sameTarget(
  a: { host: string; port: number; user: string },
  b: { host: string; port: number; user: string },
): boolean {
  const norm = (v: string): string => v.trim().toLowerCase();
  return norm(a.host) === norm(b.host) && a.port === b.port && norm(a.user) === norm(b.user);
}

/**
 * Проверить SMTP-соединение по введённым данным. Если пароль не передан, но указан
 * id существующего адреса — берём сохранённый пароль ТОЛЬКО при совпадении хоста,
 * порта и логина (иначе сохранённый пароль ушёл бы на подставной хост, #285).
 */
export async function testExternalAccount(viewer: ExtViewer, input: ExternalAccountInput, id?: number): Promise<{ ok: true }> {
  let pass = input.smtpPass ?? '';
  const port = input.smtpPort ?? 587;
  const user = input.smtpUser ?? '';
  if (!pass && id != null) {
    const acc = await accountId();
    const row = (await pool.query(
      `SELECT smtp_host, smtp_port, smtp_user, smtp_pass
         FROM email_external_accounts WHERE account_id=$1 AND user_id=$2 AND id=$3`,
      [acc, viewer.userId, id]
    )).rows[0] as { smtp_host: string; smtp_port: number; smtp_user: string; smtp_pass: string } | undefined;
    if (row?.smtp_pass) {
      if (!sameTarget({ host: input.smtpHost, port, user }, { host: row.smtp_host, port: Number(row.smtp_port), user: row.smtp_user })) {
        throw Object.assign(new Error(RETYPE_PASSWORD), { status: 400 });
      }
      pass = row.smtp_pass;
    }
  }
  try {
    await verifySmtp(smtpConfigOf({
      smtpHost: input.smtpHost, smtpPort: port, smtpUser: user,
      smtpPass: pass, useSsl: !!input.useSsl, useTls: !!input.useTls,
    }));
    return { ok: true };
  } catch (e) {
    throw Object.assign(new Error(`SMTP: ${(e as Error).message}`), { status: 400 });
  }
}

/** Отправитель: готовый SMTP/OAuth-канал + кто именно шлёт письмо. */
export interface ExternalSender {
  config: SmtpConfig;
  from: string;            // заголовок From целиком: «Имя <адрес>»
  fromName: string;        // те же данные по отдельности — их пишем в email_messages,
  fromEmail: string;       // чтобы в «Отправленных» стоял реальный адрес, а не внутренний
  signature: string;
  imapAccountId: number | null;   // подключённый ящик, к которому относится этот отправитель
  oauthAnchorId: number | null;   // ящик с OAuth-токенами (для отправки через Graph)
  oauthProvider: string | null;   // 'microsoft' | 'google' | 'yandex' — чей OAuth
}

/** Ящик отправки по умолчанию — или null, если выбрать не из чего.
 *  Если ящик подключён через OAuth (окно входа Google/Microsoft/Яндекс) —
 *  вместо пароля используется свежий accessToken (XOAUTH2).
 *
 *  Было (аудит почты 16.10.2026): брался только ящик с отметкой «по умолчанию».
 *  У человека с одним ящиком отметки обычно нет — отправитель не находился, и
 *  письмо уходило в офлайн-заглушку, но помечалось «Отправлено».
 *  Стало: отмеченный ящик, а если ящик отправки у человека один — он: выбирать
 *  тут не из чего, и угадывать за человека нечего. */
export async function defaultExternalSmtp(viewer: ExtViewer): Promise<ExternalSender | null> {
  return externalSenderWhere(viewer, `btrim(e.smtp_host) <> '' AND (e.is_default = true OR (
      SELECT count(*) FROM email_external_accounts x
       WHERE x.account_id = e.account_id AND x.user_id = e.user_id AND btrim(x.smtp_host) <> ''
    ) = 1)`, []);
}

/** Отправитель по конкретному подключённому ящику (email_imap_accounts.id). */
export async function externalSenderByMailbox(viewer: ExtViewer, imapAccountId: number): Promise<ExternalSender | null> {
  return externalSenderWhere(viewer, 'i.id=$3', [imapAccountId]);
}

/** Общая выборка отправителя: внешний SMTP-адрес + связанный с ним подключённый ящик. */
async function externalSenderWhere(viewer: ExtViewer, cond: string, extra: unknown[]): Promise<ExternalSender | null> {
  const acc = await accountId();
  const row = (await pool.query(
    `SELECT e.id, e.from_name AS "fromName", e.from_email AS "fromEmail", e.smtp_host AS "smtpHost",
            e.smtp_port AS "smtpPort", e.smtp_user AS "smtpUser", e.smtp_pass AS "smtpPass",
            e.use_ssl AS "useSsl", e.use_tls AS "useTls", e.signature,
            i.id AS "imapAccountId", i.auth_type AS "authType", i.oauth_provider AS "oauthProvider"
       FROM email_external_accounts e
       LEFT JOIN LATERAL (
         SELECT x.id, x.auth_type, x.oauth_provider FROM email_imap_accounts x
          WHERE x.smtp_account_id = e.id ORDER BY x.id LIMIT 1
       ) i ON TRUE
      WHERE e.account_id=$1 AND e.user_id=$2 AND ${cond}
      ORDER BY e.is_default DESC, e.id LIMIT 1`,
    [acc, viewer.userId, ...extra]
  )).rows[0] as
    { fromName: string; fromEmail: string; smtpHost: string; smtpPort: number; smtpUser: string; smtpPass: string;
      useSsl: boolean; useTls: boolean; signature: string; imapAccountId: number | null;
      authType: string | null; oauthProvider: string | null } | undefined;
  if (!row || !row.smtpHost) return null;
  const config = smtpConfigOf(row);
  const oauthAnchorId = row.authType === 'oauth' && row.imapAccountId != null ? Number(row.imapAccountId) : null;
  if (oauthAnchorId != null) {
    const { accessTokenFor } = await import('./mail-oauth.js');
    config.accessToken = await accessTokenFor(oauthAnchorId);
  }
  return {
    config,
    from: fromHeader(row.fromName, row.fromEmail),
    fromName: row.fromName,
    fromEmail: row.fromEmail,
    signature: row.signature,
    imapAccountId: row.imapAccountId == null ? null : Number(row.imapAccountId),
    oauthAnchorId,
    oauthProvider: row.oauthProvider ?? null,
  };
}
