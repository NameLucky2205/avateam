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

/** Понижение уровня шифрования SMTP: нельзя снять SSL/TLS без повторного ввода пароля. */
function isSmtpTlsDowngrade(
  prev: { useSsl: boolean; useTls: boolean },
  next: { useSsl: boolean; useTls: boolean },
): boolean {
  return (prev.useSsl && !next.useSsl) || (prev.useTls && !next.useSsl && !next.useTls);
}

/** Обновить внешний адрес (пароль меняем только если передан непустым). */
export async function updateExternalAccount(viewer: ExtViewer, id: number, input: ExternalAccountInput): Promise<ExternalAccount> {
  await assertPublicHost(input.smtpHost, { allowSyntheticTestDomain: true });
  const acc = await accountId();
  const nextPort = input.smtpPort ?? 587;
  const nextUser = input.smtpUser ?? '';
  const nextUseSsl = !!input.useSsl;
  const nextUseTls = !!input.useTls;
  const withPass = input.smtpPass != null && input.smtpPass.length > 0;
  return tx(async (c) => {
    const current = (await c.query(
      `SELECT e.smtp_host AS "smtpHost",
              e.smtp_port AS "smtpPort",
              e.smtp_user AS "smtpUser",
              e.smtp_pass AS "smtpPass",
              e.use_ssl AS "useSsl",
              e.use_tls AS "useTls",
              EXISTS (
                SELECT 1 FROM email_imap_accounts i
                 WHERE i.account_id = e.account_id AND i.user_id = e.user_id
                   AND i.smtp_account_id = e.id AND i.smtp_use_incoming = TRUE
              ) AS "linkedUseIncoming",
              EXISTS (
                SELECT 1 FROM email_imap_accounts i
                 WHERE i.account_id = e.account_id AND i.user_id = e.user_id
                   AND i.smtp_account_id = e.id AND i.auth_type = 'oauth'
              ) AS "linkedOauth"
         FROM email_external_accounts e
        WHERE e.account_id=$1 AND e.user_id=$2 AND e.id=$3`,
      [acc, viewer.userId, id]
    )).rows[0] as {
      smtpHost: string;
      smtpPort: number;
      smtpUser: string;
      smtpPass: string;
      useSsl: boolean;
      useTls: boolean;
      linkedUseIncoming: boolean;
      linkedOauth: boolean;
    } | undefined;
    if (!current) throw Object.assign(new Error('Внешний адрес не найден'), { status: 404 });

    // Защита сохранённого пароля SMTP и связанного IMAP-пароля (#285, #687):
    // при изменении хоста/порта/логина или понижении TLS требуется ввод пароля.
    if (!withPass) {
      if (current.linkedUseIncoming) {
        const transportChanged =
          input.smtpHost.trim().toLowerCase() !== current.smtpHost.trim().toLowerCase()
          || nextPort !== Number(current.smtpPort)
          || nextUseSsl !== Boolean(current.useSsl)
          || nextUseTls !== Boolean(current.useTls);
        if (transportChanged) {
          throw Object.assign(new Error(RETYPE_PASSWORD), { status: 400 });
        }
      }
      if (Boolean(current.smtpPass) || current.linkedOauth) {
        const targetMatches = sameTarget(
          { host: input.smtpHost, port: nextPort, user: nextUser },
          { host: current.smtpHost, port: Number(current.smtpPort), user: current.smtpUser },
        );
        const tlsDowngraded = isSmtpTlsDowngrade(
          { useSsl: Boolean(current.useSsl), useTls: Boolean(current.useTls) },
          { useSsl: nextUseSsl, useTls: nextUseTls },
        );
        if (!targetMatches || tlsDowngraded) {
          throw Object.assign(new Error(RETYPE_PASSWORD), { status: 400 });
        }
      }
    }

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
    set('smtp_port', nextPort);
    set('smtp_user', nextUser);
    if (withPass) set('smtp_pass', encryptSecret(input.smtpPass!));
    set('use_ssl', nextUseSsl);
    set('use_tls', nextUseTls);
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

    // Явно заданный отдельный smtpPass отключает smtp_use_incoming на связанном
    // IMAP-ящике, чтобы externalSenderWhere использовал новый пароль SMTP (#687).
    if (withPass && current.linkedUseIncoming) {
      await c.query(
        `UPDATE email_imap_accounts SET smtp_use_incoming=false
          WHERE account_id=$1 AND user_id=$2 AND smtp_account_id=$3 AND smtp_use_incoming=true`,
        [acc, viewer.userId, id]
      );
    }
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
      `SELECT smtp_host, smtp_port, smtp_user, smtp_pass, use_ssl, use_tls
         FROM email_external_accounts WHERE account_id=$1 AND user_id=$2 AND id=$3`,
      [acc, viewer.userId, id]
    )).rows[0] as { smtp_host: string; smtp_port: number; smtp_user: string; smtp_pass: string; use_ssl?: boolean; use_tls?: boolean } | undefined;
    if (row?.smtp_pass) {
      const targetMatches = sameTarget(
        { host: input.smtpHost, port, user },
        { host: row.smtp_host, port: Number(row.smtp_port), user: row.smtp_user },
      );
      const tlsDowngraded = isSmtpTlsDowngrade(
        { useSsl: Boolean(row.use_ssl), useTls: Boolean(row.use_tls) },
        { useSsl: !!input.useSsl, useTls: !!input.useTls },
      );
      if (!targetMatches || tlsDowngraded) {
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
            i.id AS "imapAccountId", i.auth_type AS "authType", i.oauth_provider AS "oauthProvider",
            i.smtp_use_incoming AS "smtpUseIncoming", i.imap_user AS "imapUser", i.imap_pass AS "imapPass"
       FROM email_external_accounts e
       LEFT JOIN LATERAL (
         SELECT x.id, x.auth_type, x.oauth_provider,
                x.smtp_use_incoming, x.imap_user, x.imap_pass
           FROM email_imap_accounts x
          WHERE x.smtp_account_id = e.id ORDER BY x.id LIMIT 1
       ) i ON TRUE
      WHERE e.account_id=$1 AND e.user_id=$2 AND ${cond}
      ORDER BY e.is_default DESC, e.id LIMIT 1`,
    [acc, viewer.userId, ...extra]
  )).rows[0] as
    { fromName: string; fromEmail: string; smtpHost: string; smtpPort: number; smtpUser: string; smtpPass: string;
      useSsl: boolean; useTls: boolean; signature: string; imapAccountId: number | null;
      authType: string | null; oauthProvider: string | null;
      smtpUseIncoming?: boolean | null; imapUser?: string | null; imapPass?: string | null } | undefined;
  if (!row || !row.smtpHost) return null;
  // При smtp_use_incoming=true берём логин/пароль входящего сервера, даже если
  // в smtp_pass оставался старый отдельный пароль до сохранения (#687).
  const useIncoming = row.smtpUseIncoming === true;
  const config = smtpConfigOf({
    ...row,
    smtpUser: useIncoming && row.imapUser ? row.imapUser : row.smtpUser,
    smtpPass: useIncoming && row.imapPass != null ? row.imapPass : row.smtpPass,
  });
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
