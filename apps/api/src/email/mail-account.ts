// Единый «Почтовый ящик» (как аккаунт в почтовом клиенте): одна сущность поверх двух
// таблиц — приём (email_imap_accounts, якорь) и отправка (email_external_accounts).
// IMAP-запись ссылается на свою SMTP-запись (smtp_account_id). Общий логин/пароль +
// опция «SMTP использует данные входящего сервера». Пароли наружу не отдаются.

import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { serverHintFor } from './server-mismatch.js';
import { encryptSecret, decryptSecret } from '../security/crypto.js';
import { assertPublicHost } from '../security/outbound-http.js';
import { verifySmtp } from './provider.js';
import { verifyImap } from './imap-ingest.js';
import { describeImapError } from './imap-error.js';
import { t } from '@avateam/shared';

export interface MailboxViewer {
  userId: number;
  role: string;
}

/** Единый ящик (без паролей) — то, что отдаём в API. */
export interface Mailbox {
  id: number;              // = id IMAP-записи (якорь)
  name: string;            // описание/отображаемое имя
  email: string;           // адрес ящика
  incomingHost: string;
  incomingPort: number;
  incomingSsl: boolean;
  folder: string;
  spamFolder: string | null;
  leaveCopies: boolean;    // оставлять копии на сервере (= НЕ удалять)
  enabled: boolean;
  outgoingHost: string;
  outgoingPort: number;
  outgoingSsl: boolean;
  smtpUseIncoming: boolean; // SMTP использует данные входящего сервера
  smtpUser: string;         // отдельный логин SMTP (или общий, если smtpUseIncoming=true)
  isDefault: boolean;
  authType: 'password' | 'oauth';
  oauthProvider: string | null; // google | microsoft | yandex (при auth_type=oauth)
  lastSyncAt: string | null;    // когда была последняя ПОПЫТКА опроса
  lastError: string | null;
  /**
   * Когда опрос в последний раз прошёл без ошибки, когда пришло последнее
   * письмо и сколько ошибок подряд. Без этих трёх «Подключено» врало: ящик
   * user@example.com молчал 11 дней и выглядел здоровым, потому что редкий
   * успешный — пустой — проход затирал ошибку (21.09.2026).
   */
  lastSuccessAt: string | null;
  lastInboundAt: string | null;
  failStreak: number;
  /**
   * «Почта домена уходит на beget.com, а читаем мы с yandex.ru» — заполняется
   * только у ящиков с ошибкой или давним молчанием (server-mismatch.ts).
   */
  serverHint?: string | null;
  /**
   * Папка «Отправленные» на сервере (#60721): null — ещё не найдена (ищем
   * сами), '' — не забирать. Когда прочитана и почему нет.
   */
  sentFolder: string | null;
  sentSyncedAt: string | null;
  sentError: string | null;
  /** Класть копию отправленного из ERP в «Отправленные» сервера. */
  appendSent: boolean;
  /** Рабочий ящик: переписка с клиентами видна команде в карточке контрагента (0279). */
  teamFeed: boolean;
  /** Ящик поддержки рабочий по смыслу: отметка ему не нужна. */
  supportLine: boolean;
}

export interface MailboxInput {
  name?: string;
  email: string;
  password?: string;        // общий; пустой при правке = «не менять»
  incomingHost: string;
  incomingPort?: number;
  incomingSsl?: boolean;
  folder?: string;
  spamFolder?: string | null;
  sentFolder?: string | null;
  appendSent?: boolean;
  leaveCopies?: boolean;
  enabled?: boolean;
  outgoingHost: string;
  outgoingPort?: number;
  outgoingSsl?: boolean;
  smtpUseIncoming?: boolean;
  smtpUser?: string;        // если smtpUseIncoming=false
  smtpPass?: string;        // если smtpUseIncoming=false
  isDefault?: boolean;
}

interface Row {
  id: number; name: string; email: string;
  incomingHost: string; incomingPort: number; incomingSsl: boolean;
  folder: string; spamFolder: string | null; leaveCopies: boolean; enabled: boolean; smtpUseIncoming: boolean;
  outgoingHost: string | null; outgoingPort: number | null; outgoingSsl: boolean | null; smtpUser: string | null;
  isDefault: boolean | null; authType: 'password' | 'oauth'; oauthProvider: string | null;
  lastSyncAt: string | null; lastError: string | null;
  /**
   * Когда опрос в последний раз прошёл без ошибки и когда пришло последнее
   * письмо. Без этих двух дат «Подключено» врало: ящик с протухшей настройкой
   * выглядел здоровым, пока кто-нибудь не открывал веб-почту провайдера.
   */
  lastSuccessAt: string | null; lastInboundAt: string | null; failStreak: number;
  sentFolder: string | null; sentSyncedAt: string | null; sentError: string | null; appendSent: boolean;
  teamFeed: boolean; supportLine: boolean;
}

// Ящик = IMAP-запись (якорь) + связанная SMTP-запись (LEFT JOIN — отправка не обязательна).
const SELECT_MAILBOX = `
  SELECT i.id,
         COALESCE(e.from_name, '')  AS "name",
         i.imap_user                AS "email",
         i.imap_host                AS "incomingHost",
         i.imap_port                AS "incomingPort",
         i.use_ssl                  AS "incomingSsl",
         i.folder                   AS "folder",
         i.spam_folder              AS "spamFolder",
         NOT i.delete_on_fetch      AS "leaveCopies",
         i.enabled                  AS "enabled",
         i.smtp_use_incoming        AS "smtpUseIncoming",
         e.smtp_host                AS "outgoingHost",
         e.smtp_port                AS "outgoingPort",
         e.smtp_user                AS "smtpUser",
         (COALESCE(e.use_ssl,false) OR COALESCE(e.use_tls,false)) AS "outgoingSsl",
         e.is_default               AS "isDefault",
         i.auth_type                AS "authType",
         i.oauth_provider           AS "oauthProvider",
         i.last_sync_at             AS "lastSyncAt",
         i.last_error               AS "lastError",
         i.last_success_at          AS "lastSuccessAt",
         i.last_inbound_at          AS "lastInboundAt",
         i.fail_streak              AS "failStreak",
         i.sent_folder              AS "sentFolder",
         i.sent_synced_at           AS "sentSyncedAt",
         i.sent_error               AS "sentError",
         i.append_sent              AS "appendSent",
         i.team_feed                AS "teamFeed",
         i.support_line             AS "supportLine"
    FROM email_imap_accounts i
    LEFT JOIN email_external_accounts e ON e.id = i.smtp_account_id`;

function toMailbox(r: Row): Mailbox {
  return {
    id: r.id, name: r.name, email: r.email,
    incomingHost: r.incomingHost, incomingPort: r.incomingPort, incomingSsl: r.incomingSsl,
    folder: r.folder, spamFolder: r.spamFolder, leaveCopies: r.leaveCopies, enabled: r.enabled,
    outgoingHost: r.outgoingHost ?? '', outgoingPort: r.outgoingPort ?? 465,
    outgoingSsl: r.outgoingSsl ?? true, smtpUseIncoming: r.smtpUseIncoming, smtpUser: r.smtpUser ?? '',
    isDefault: r.isDefault ?? false, authType: r.authType, oauthProvider: r.oauthProvider,
    lastSyncAt: r.lastSyncAt, lastError: r.lastError,
    lastSuccessAt: r.lastSuccessAt, lastInboundAt: r.lastInboundAt,
    failStreak: Number(r.failStreak ?? 0),
    sentFolder: r.sentFolder, sentSyncedAt: r.sentSyncedAt, sentError: r.sentError,
    appendSent: r.appendSent,
    teamFeed: r.teamFeed === true, supportLine: r.supportLine === true,
  };
}

/** SSL 465 → implicit TLS (secure); 587 → STARTTLS (requireTls). */
function smtpFlags(ssl: boolean, port: number): { useSsl: boolean; useTls: boolean } {
  if (!ssl) return { useSsl: false, useTls: false };
  return port === 587 ? { useSsl: false, useTls: true } : { useSsl: true, useTls: false };
}

/** Логин/пароль отправки: те же, что у приёма, либо отдельные. */
function smtpCreds(input: MailboxInput): { user: string | null; pass: string | null } {
  if (input.smtpUseIncoming !== false) {
    return { user: input.email, pass: input.password != null && input.password.length > 0 ? input.password : null };
  }
  const user = (input.smtpUser ?? '').trim();
  return {
    user: user.length > 0 ? user : null,
    pass: input.smtpPass != null && input.smtpPass.length > 0 ? input.smtpPass : null,
  };
}

export async function listMailboxes(viewer: MailboxViewer): Promise<Mailbox[]> {
  const acc = await accountId();
  const rows = (await pool.query(
    `${SELECT_MAILBOX} WHERE i.account_id=$1 AND i.user_id=$2 ORDER BY i.id`,
    [acc, viewer.userId]
  )).rows as Row[];
  const boxes = rows.map(toMailbox);
  /*
   * Подсказку считаем для всех ящиков, а не только для «подозрительных».
   *
   * Сначала она считалась по ошибке или долгой тишине — и именно на разборе
   * user@example.com выяснилось, что этого мало: ящик успел затянуть старую почту,
   * тишина «обновилась», и переезд снова оказался невидим. DNS стоит дёшево
   * (MX кэшируются на час, доменов у аккаунта единицы, а устаревший ответ
   * отдаётся сразу и обновляется в фоне — список ящиков DNS не ждёт), ложные
   * тревоги сняты семейством провайдеров — см. server-mismatch.ts.
   */
  return Promise.all(boxes.map(async (b) => ({
    ...b, serverHint: await serverHintFor(b.email, b.incomingHost),
  })));
}

async function getMailbox(acc: number, viewer: MailboxViewer, id: number): Promise<Mailbox | null> {
  const r = (await pool.query(
    `${SELECT_MAILBOX} WHERE i.account_id=$1 AND i.user_id=$2 AND i.id=$3`,
    [acc, viewer.userId, id]
  )).rows[0] as Row | undefined;
  return r ? toMailbox(r) : null;
}

/** Создать ящик: SMTP-запись + IMAP-запись (со ссылкой на SMTP). */
export async function createMailbox(viewer: MailboxViewer, input: MailboxInput): Promise<Mailbox> {
  await assertPublicHost(input.incomingHost, { allowSyntheticTestDomain: true });
  if (input.outgoingHost && input.outgoingHost.trim().length > 0) {
    await assertPublicHost(input.outgoingHost, { allowSyntheticTestDomain: true });
  }
  const acc = await accountId();
  const { useSsl, useTls } = smtpFlags(input.outgoingSsl !== false, input.outgoingPort ?? 465);
  const creds = smtpCreds(input);
  const id = await tx(async (c) => {
    if (input.isDefault) {
      await c.query(`UPDATE email_external_accounts SET is_default=false WHERE account_id=$1 AND user_id=$2`, [acc, viewer.userId]);
    }
    const smtp = (await c.query(
      `INSERT INTO email_external_accounts
         (account_id, user_id, from_name, from_email, smtp_host, smtp_port, smtp_user, smtp_pass,
          use_ssl, use_tls, is_default, save_to_sent)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true) RETURNING id`,
      [acc, viewer.userId, input.name ?? '', input.email, input.outgoingHost, input.outgoingPort ?? 465,
       creds.user ?? '', encryptSecret(creds.pass ?? ''), useSsl, useTls, !!input.isDefault]
    )).rows[0] as { id: number };
    const imap = (await c.query(
      `INSERT INTO email_imap_accounts
         (account_id, user_id, imap_host, imap_port, imap_user, imap_pass, use_ssl, folder, spam_folder,
          enabled, delete_on_fetch, smtp_account_id, smtp_use_incoming, sent_folder, append_sent)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [acc, viewer.userId, input.incomingHost, input.incomingPort ?? 993, input.email,
       encryptSecret(input.password ?? ''), input.incomingSsl !== false, input.folder ?? 'INBOX', input.spamFolder ?? null,
       input.enabled !== false, input.leaveCopies === false, smtp.id, input.smtpUseIncoming !== false,
       input.sentFolder ?? null, !!input.appendSent]
    )).rows[0] as { id: number };
    return imap.id;
  });
  const mb = await getMailbox(acc, viewer, id);
  if (!mb) throw Object.assign(new Error('Ящик не найден после создания'), { status: 500 });
  return mb;
}

/** Обновить ящик (пароли меняем только если переданы непустыми). */
export async function updateMailbox(viewer: MailboxViewer, id: number, input: MailboxInput): Promise<Mailbox> {
  await assertPublicHost(input.incomingHost, { allowSyntheticTestDomain: true });
  if (input.outgoingHost && input.outgoingHost.trim().length > 0) {
    await assertPublicHost(input.outgoingHost, { allowSyntheticTestDomain: true });
  }
  const acc = await accountId();
  const nextIncomingPort = input.incomingPort ?? 993;
  const nextIncomingSsl = input.incomingSsl !== false;
  const nextOutgoingPort = input.outgoingPort ?? 465;
  const nextOutgoingSsl = input.outgoingSsl !== false;
  const nextSmtpUseIncoming = input.smtpUseIncoming !== false;
  const { useSsl, useTls } = smtpFlags(nextOutgoingSsl, nextOutgoingPort);
  const creds = smtpCreds(input);
  const withPassword = input.password != null && input.password.length > 0;
  const withSmtpPass = creds.pass != null;
  const hasOutgoingHost = input.outgoingHost.trim().length > 0;

  await tx(async (c) => {
    const anchor = (await c.query(
      `SELECT i.smtp_account_id AS "smtpId",
              i.imap_pass AS "imapPass",
              i.imap_host AS "imapHost",
              i.imap_port AS "imapPort",
              i.imap_user AS "imapUser",
              i.use_ssl AS "imapSsl",
              i.folder AS "folder",
              i.spam_folder AS "spamFolder",
              i.sent_folder AS "sentFolder",
              i.smtp_use_incoming AS "smtpUseIncoming",
              i.auth_type AS "authType",
              e.smtp_host AS "smtpHost",
              e.smtp_port AS "smtpPort",
              e.smtp_user AS "smtpUser",
              e.smtp_pass AS "smtpPass",
              e.use_ssl AS "smtpUseSsl",
              e.use_tls AS "smtpUseTls"
         FROM email_imap_accounts i
         LEFT JOIN email_external_accounts e ON e.id = i.smtp_account_id
        WHERE i.account_id=$1 AND i.user_id=$2 AND i.id=$3`,
      [acc, viewer.userId, id]
    )).rows[0] as {
      smtpId: number | null;
      imapPass?: string | null;
      imapHost: string;
      imapPort: number;
      imapUser: string;
      imapSsl?: boolean;
      folder: string;
      spamFolder: string | null;
      sentFolder: string | null;
      smtpUseIncoming?: boolean;
      authType?: string | null;
      smtpHost?: string | null;
      smtpPort?: number | null;
      smtpUser?: string | null;
      smtpPass?: string | null;
      smtpUseSsl?: boolean | null;
      smtpUseTls?: boolean | null;
    } | undefined;
    if (!anchor) throw Object.assign(new Error('Ящик не найден'), { status: 404 });

    // Защита сохранённых паролей и OAuth-токенов (#285, #687): нельзя сменить
    // сервер, порт, логин или понизить TLS без повторного ввода пароля — иначе
    // сохранённый секрет уйдёт на подставной сервер или в открытом виде.
    const hasStoredImapCred = Boolean(anchor.imapPass) || anchor.authType === 'oauth';
    if (!withPassword && hasStoredImapCred) {
      const incomingSame = sameTarget(
        { host: input.incomingHost, port: nextIncomingPort, user: input.email },
        { host: anchor.imapHost, port: Number(anchor.imapPort), user: anchor.imapUser },
      );
      const incomingTlsDowngraded = Boolean(anchor.imapSsl) && !nextIncomingSsl;
      if (!incomingSame || incomingTlsDowngraded) {
        throw Object.assign(new Error(RETYPE_PASSWORD), { status: 400 });
      }
    }

    const prevSmtpHost = (anchor.smtpHost ?? '').trim();
    const prevSmtpPort = Number(anchor.smtpPort ?? 0);
    const prevSmtpUser = (anchor.smtpUser ?? '').trim();
    const prevSmtpSsl = Boolean(anchor.smtpUseSsl) || Boolean(anchor.smtpUseTls);
    const prevSmtpUseIncoming = anchor.smtpUseIncoming === true;
    const outgoingTlsDowngraded = prevSmtpSsl && !nextOutgoingSsl;

    if (hasOutgoingHost && !withSmtpPass) {
      if (nextSmtpUseIncoming) {
        const hasOutgoingSecret = Boolean(anchor.imapPass) || Boolean(anchor.smtpPass) || anchor.authType === 'oauth';
        if (hasOutgoingSecret) {
          // Переключение smtp_use_incoming false→true без пароля нельзя разрешать:
          // иначе можно в два шага подменить smtp_host со своим dummy smtpPass,
          // а затем включить smtpUseIncoming и увести сохранённый imap_pass.
          const switchingToIncoming = anchor.smtpUseIncoming === false && Boolean(anchor.imapPass);
          const storedSmtpUser = prevSmtpUseIncoming ? anchor.imapUser : prevSmtpUser;
          const outgoingSame = prevSmtpHost.length > 0 && sameTarget(
            { host: input.outgoingHost, port: nextOutgoingPort, user: input.email },
            { host: prevSmtpHost, port: prevSmtpPort, user: storedSmtpUser },
          );
          if (switchingToIncoming || !outgoingSame || outgoingTlsDowngraded) {
            throw Object.assign(new Error(RETYPE_PASSWORD), { status: 400 });
          }
        }
      } else {
        const hasStoredSmtpCred = Boolean(anchor.smtpPass) || anchor.authType === 'oauth'
          || (prevSmtpUseIncoming && Boolean(anchor.imapPass));
        if (hasStoredSmtpCred) {
          // Пустой smtpUser при smtpUseIncoming=false означает «не менять логин» (#685).
          const effectiveNextSmtpUser = creds.user ?? prevSmtpUser;
          const storedSmtpUser = prevSmtpUseIncoming ? (prevSmtpUser || anchor.imapUser) : prevSmtpUser;
          const outgoingSame = prevSmtpHost.length > 0 && sameTarget(
            { host: input.outgoingHost, port: nextOutgoingPort, user: effectiveNextSmtpUser },
            { host: prevSmtpHost, port: prevSmtpPort, user: storedSmtpUser },
          );
          if (!outgoingSame || outgoingTlsDowngraded) {
            throw Object.assign(new Error(RETYPE_PASSWORD), { status: 400 });
          }
        }
      }
    }

    if (input.isDefault) {
      await c.query(`UPDATE email_external_accounts SET is_default=false WHERE account_id=$1 AND user_id=$2`, [acc, viewer.userId]);
    }

    // При «Использовать данные сервера входящей почты» без ввода нового пароля
    // копируем сохранённый imap_pass в smtp_pass только если целевой SMTP-сервер
    // уже был задан, не изменился и TLS не понижен (#687, #285).
    const canCopyImapPassToSmtp = nextSmtpUseIncoming
      && hasOutgoingHost
      && prevSmtpHost.length > 0
      && prevSmtpUseIncoming
      && anchor.imapPass != null;
    const syncedSmtpPass = creds.pass != null
      ? encryptSecret(creds.pass)
      : (canCopyImapPassToSmtp ? anchor.imapPass! : null);

    // SMTP-запись: обновить существующую или создать, если её нет.
    let smtpId = anchor.smtpId;
    if (smtpId != null) {
      const params: unknown[] = [acc, viewer.userId, smtpId];
      const sets: string[] = [];
      const set = (col: string, v: unknown): void => { params.push(v); sets.push(`${col}=$${params.length}`); };
      set('from_name', input.name ?? '');
      set('from_email', input.email);
      set('smtp_host', input.outgoingHost);
      set('smtp_port', nextOutgoingPort);
      if (creds.user != null) set('smtp_user', creds.user);
      if (syncedSmtpPass != null) set('smtp_pass', syncedSmtpPass);
      set('use_ssl', useSsl);
      set('use_tls', useTls);
      set('is_default', !!input.isDefault);
      await c.query(`UPDATE email_external_accounts SET ${sets.join(', ')} WHERE account_id=$1 AND user_id=$2 AND id=$3`, params);
    } else {
      const smtp = (await c.query(
        `INSERT INTO email_external_accounts
           (account_id, user_id, from_name, from_email, smtp_host, smtp_port, smtp_user, smtp_pass,
            use_ssl, use_tls, is_default, save_to_sent)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true) RETURNING id`,
        [acc, viewer.userId, input.name ?? '', input.email, input.outgoingHost, nextOutgoingPort,
         creds.user ?? '', syncedSmtpPass ?? encryptSecret(''), useSsl, useTls, !!input.isDefault]
      )).rows[0] as { id: number };
      smtpId = smtp.id;
    }

    const iparams: unknown[] = [acc, viewer.userId, id];
    const isets: string[] = [];
    const iset = (col: string, v: unknown): void => { iparams.push(v); isets.push(`${col}=$${iparams.length}`); };
    iset('imap_host', input.incomingHost);
    iset('imap_port', nextIncomingPort);
    iset('imap_user', input.email);
    if (withPassword) {
      iset('imap_pass', encryptSecret(input.password!));
      /*
       * Ввели пароль — значит ящик больше не по OAuth.
       *
       * Обратного пути из OAuth не было вовсе: user@example.com когда-то подключили
       * через Яндекс, а когда ящик переехал на Beget, форма приняла пароль и
       * молча его не применила — приём продолжал ходить за яндексовым токеном
       * (21.09.2026). Токены здесь же и забываем: чужой провайдер их всё равно
       * не примет, а лежать протухшему секрету незачем.
       */
      iset('auth_type', 'password');
      iset('oauth_provider', null);
      iset('oauth_refresh_token', null);
      iset('oauth_access_token', null);
      iset('oauth_expires_at', null);
    }
    /*
     * Переехали на другой сервер, логин или папку — курсор из прошлой жизни
     * врёт: у нового ящика своя нумерация писем, и «новее 20241» там не будет
     * никогда. Начинаем считать заново, иначе перенастройка выглядит
     * бесполезной — подключение есть, писем нет.
     */
    const movedElsewhere = (
      anchor.imapHost !== input.incomingHost
      || anchor.imapUser !== input.email
      || anchor.folder !== (input.folder ?? 'INBOX')
    );
    if (movedElsewhere) {
      iset('last_uid', 0);
      iset('uid_validity', null);
      iset('last_error', null);
      iset('fail_streak', 0);
      iset('spam_last_uid', 0);
      iset('spam_uid_validity', null);
    } else if (input.spamFolder !== undefined && anchor.spamFolder !== input.spamFolder) {
      iset('spam_last_uid', 0);
      iset('spam_uid_validity', null);
    }
    // «Отправленные» — свой курсор: другой сервер или другая папка — с начала.
    if (movedElsewhere || (input.sentFolder !== undefined && anchor.sentFolder !== input.sentFolder)) {
      iset('sent_last_uid', 0);
      iset('sent_uid_validity', null);
      iset('sent_error', null);
      // Переехали, а папку выбирали руками: на новом сервере ищем заново.
      if (movedElsewhere && input.sentFolder === undefined) iset('sent_folder', null);
    }
    if (input.sentFolder !== undefined) iset('sent_folder', input.sentFolder);
    if (input.appendSent !== undefined) iset('append_sent', input.appendSent);
    iset('use_ssl', nextIncomingSsl);
    iset('folder', input.folder ?? 'INBOX');
    if (input.spamFolder !== undefined) iset('spam_folder', input.spamFolder);
    iset('enabled', input.enabled !== false);
    iset('delete_on_fetch', input.leaveCopies === false);
    iset('smtp_use_incoming', nextSmtpUseIncoming);
    iset('smtp_account_id', smtpId);
    await c.query(`UPDATE email_imap_accounts SET ${isets.join(', ')} WHERE account_id=$1 AND user_id=$2 AND id=$3`, iparams);
  });
  const mb = await getMailbox(acc, viewer, id);
  if (!mb) throw Object.assign(new Error('Ящик не найден'), { status: 404 });
  return mb;
}

/** Удалить ящик: IMAP-запись и связанную SMTP-запись. */
export async function deleteMailbox(viewer: MailboxViewer, id: number): Promise<{ ok: true }> {
  const acc = await accountId();
  await tx(async (c) => {
    const anchor = (await c.query(
      `DELETE FROM email_imap_accounts WHERE account_id=$1 AND user_id=$2 AND id=$3 RETURNING smtp_account_id AS "smtpId"`,
      [acc, viewer.userId, id]
    )).rows[0] as { smtpId: number | null } | undefined;
    if (!anchor) throw Object.assign(new Error('Ящик не найден'), { status: 404 });
    if (anchor.smtpId != null) {
      await c.query(`DELETE FROM email_external_accounts WHERE account_id=$1 AND user_id=$2 AND id=$3`, [acc, viewer.userId, anchor.smtpId]);
    }
  });
  return { ok: true };
}

interface SavedMailboxAuth {
  authType: string | null;
  oauthProvider: string | null;
  imapPass: string | null;
  smtpPass: string | null;
  imapHost: string;
  imapPort: number;
  imapUser: string;
  imapSsl: boolean;
  smtpUseIncoming?: boolean | null;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpUser: string | null;
  smtpUseSsl?: boolean | null;
  smtpUseTls?: boolean | null;
}

/** Куда ушёл бы секрет: сервер, порт и логин. Сравниваем без регистра и пробелов. */
interface SecretTarget { host: string; port: number; user: string }

const RETYPE_PASSWORD = 'Сервер или логин изменены — введите пароль, чтобы проверить новое подключение';

function sameTarget(a: SecretTarget, b: SecretTarget): boolean {
  const norm = (v: string): string => v.trim().toLowerCase();
  return norm(a.host) === norm(b.host) && a.port === b.port && norm(a.user) === norm(b.user);
}

async function savedMailboxAuth(acc: number, userId: number, id: number): Promise<SavedMailboxAuth | undefined> {
  return (await pool.query(
    `SELECT i.auth_type AS "authType", i.oauth_provider AS "oauthProvider",
            i.imap_pass AS "imapPass", e.smtp_pass AS "smtpPass",
            i.imap_host AS "imapHost", i.imap_port AS "imapPort", i.imap_user AS "imapUser", i.use_ssl AS "imapSsl",
            i.smtp_use_incoming AS "smtpUseIncoming",
            e.smtp_host AS "smtpHost", e.smtp_port AS "smtpPort", e.smtp_user AS "smtpUser",
            e.use_ssl AS "smtpUseSsl", e.use_tls AS "smtpUseTls"
       FROM email_imap_accounts i LEFT JOIN email_external_accounts e ON e.id = i.smtp_account_id
      WHERE i.account_id=$1 AND i.user_id=$2 AND i.id=$3`,
    [acc, userId, id]
  )).rows[0] as SavedMailboxAuth | undefined;
}

/**
 * Проверка ящика, подключённого «Войти через …»: пароля у него нет. IMAP — ключом
 * входа; у Microsoft отправка идёт через Graph (SMTP-порты хостинга закрыты), её и
 * проверяем ключом Graph. Раньше проверка шла пустым паролем и по закрытому порту
 * 587 и висела до тайм-аута (жалоба владельца 03.11.2026).
 */
async function testOAuthMailbox(input: MailboxInput, id: number, saved: SavedMailboxAuth): Promise<{ ok: true }> {
  const { accessTokenFor, graphAccessTokenFor } = await import('./mail-oauth.js');
  try {
    // Ключ входа — только на сохранённый сервер провайдера; сервер и логин из
    // запроса не берём, иначе ключ можно увести на свой хост (#285).
    await verifyImap({
      host: saved.imapHost, port: saved.imapPort, secure: saved.imapSsl,
      user: saved.imapUser, accessToken: await accessTokenFor(id), folder: input.folder,
    });
  } catch (e) {
    throw Object.assign(new Error(`IMAP: ${describeImapError(e)}`), { status: 400 });
  }
  if (saved.oauthProvider === 'microsoft') {
    try {
      await graphAccessTokenFor(id);
    } catch (e) {
      throw Object.assign(new Error(t('Отправка: {v0}', { v0: (e as Error).message })), { status: 400 });
    }
  }
  return { ok: true };
}

/**
 * Сохранённые пароли для проверки. Подставляем, только если сервер, порт и логин
 * те же, что сохранены, а TLS не понижен: иначе пароль ящика ушёл бы на хост из
 * запроса или в открытом виде (#285, #687). Изменили подключение — пусть введут
 * пароль заново.
 */
function savedPasswords(
  input: MailboxInput, saved: SavedMailboxAuth, smtpUser: string, need: { imap: boolean; smtp: boolean },
): { imap: string; smtp: string; smtpUser?: string } {
  const out: { imap: string; smtp: string; smtpUser?: string } = { imap: '', smtp: '' };
  const hasSmtp = input.outgoingHost.trim().length > 0;
  if (need.imap && saved.imapPass) {
    const asked = { host: input.incomingHost, port: input.incomingPort ?? 993, user: input.email };
    const kept = { host: saved.imapHost, port: Number(saved.imapPort), user: saved.imapUser };
    const imapTlsDowngraded = Boolean(saved.imapSsl) && input.incomingSsl === false;
    if (!sameTarget(asked, kept) || imapTlsDowngraded) {
      throw Object.assign(new Error(RETYPE_PASSWORD), { status: 400 });
    }
    out.imap = decryptSecret(saved.imapPass);
  }
  if (need.smtp && hasSmtp) {
    const prevSmtpSsl = Boolean(saved.smtpUseSsl) || Boolean(saved.smtpUseTls);
    const nextSmtpSsl = input.outgoingSsl !== false;
    const smtpTlsDowngraded = prevSmtpSsl && !nextSmtpSsl;
    const savedSmtpHost = (saved.smtpHost ?? '').trim();
    const useSavedIncomingForSmtp = input.smtpUseIncoming !== false
      && Boolean(saved.imapPass)
      && (saved.smtpUseIncoming === true || (saved.smtpUseIncoming !== false && !saved.smtpPass));
    if (useSavedIncomingForSmtp) {
      const asked = { host: input.outgoingHost, port: input.outgoingPort ?? 465, user: smtpUser || saved.imapUser };
      const kept = { host: savedSmtpHost, port: Number(saved.smtpPort ?? 0), user: saved.imapUser };
      if (!savedSmtpHost || !sameTarget(asked, kept) || smtpTlsDowngraded) {
        throw Object.assign(new Error(RETYPE_PASSWORD), { status: 400 });
      }
      out.smtp = decryptSecret(saved.imapPass!);
      out.smtpUser = saved.imapUser;
    } else if (saved.smtpPass) {
      const asked = { host: input.outgoingHost, port: input.outgoingPort ?? 465, user: smtpUser };
      const kept = { host: savedSmtpHost, port: Number(saved.smtpPort ?? 0), user: saved.smtpUser ?? '' };
      if (!savedSmtpHost || !sameTarget(asked, kept) || smtpTlsDowngraded) {
        throw Object.assign(new Error(RETYPE_PASSWORD), { status: 400 });
      }
      out.smtp = decryptSecret(saved.smtpPass);
    }
  }
  return out;
}

/** Проверить соединение: IMAP (обязательно) + SMTP (если задан хост). Пустой пароль
 *  при указанном id → берём сохранённые пароли; ящик «Войти через …» — его ключом. */
export async function testMailbox(viewer: MailboxViewer, input: MailboxInput, id?: number): Promise<{ ok: true }> {
  const acc = await accountId();
  let imapPass = input.password ?? '';
  const creds = smtpCreds(input);
  let smtpPass = creds.pass ?? '';
  const saved = id != null ? await savedMailboxAuth(acc, viewer.userId, id) : undefined;
  if (saved?.authType === 'oauth' && id != null) return testOAuthMailbox(input, id, saved);
  // Проверка из строки списка отдельный логин SMTP не присылает — берём сохранённый.
  let smtpUser = creds.user || (saved?.smtpUseIncoming === true ? saved.imapUser : (saved?.smtpUser ?? ''));
  if (saved && (!imapPass || !smtpPass)) {
    const kept = savedPasswords(input, saved, smtpUser, { imap: !imapPass, smtp: !smtpPass });
    if (!imapPass) imapPass = kept.imap;
    if (!smtpPass) {
      smtpPass = kept.smtp;
      if (kept.smtpUser) smtpUser = kept.smtpUser;
    }
  }
  // IMAP
  try {
    await verifyImap({
      host: input.incomingHost, port: input.incomingPort ?? 993, secure: input.incomingSsl !== false,
      user: input.email, pass: imapPass, folder: input.folder,
    });
  } catch (e) {
    throw Object.assign(new Error(`IMAP: ${describeImapError(e)}`), { status: 400 });
  }
  // SMTP (если указан сервер)
  if (input.outgoingHost && input.outgoingHost.trim().length > 0) {
    const { useSsl, useTls } = smtpFlags(input.outgoingSsl !== false, input.outgoingPort ?? 465);
    try {
      await verifySmtp({
        host: input.outgoingHost, port: input.outgoingPort ?? 465, secure: useSsl, requireTls: useTls,
        user: smtpUser, pass: smtpPass,
      });
    } catch (e) {
      throw Object.assign(new Error(`SMTP: ${(e as Error).message}`), { status: 400 });
    }
  }
  return { ok: true };
}
