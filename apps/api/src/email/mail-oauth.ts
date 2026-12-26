// OAuth-подключение почтовых ящиков «как в почтовом клиенте»: пользователь жмёт
// «Войти через Google/Microsoft/Яндекс», подтверждает в окне провайдера — мы получаем
// refresh_token и дальше ходим в IMAP/SMTP по XOAUTH2, без пароля.
//
// Ключи приложений задаются env-переменными (создаёт владелец в кабинете провайдера):
//   GOOGLE_MAIL_CLIENT_ID / GOOGLE_MAIL_CLIENT_SECRET
//   MS_MAIL_CLIENT_ID     (Azure AD, public client — секрет не обязателен)
//   YANDEX_MAIL_CLIENT_ID / YANDEX_MAIL_CLIENT_SECRET
// Redirect URI: <MAIL_OAUTH_REDIRECT_BASE|http://localhost:API_PORT>/api/mail/oauth/<provider>/callback
// *_AUTH_URL/*_TOKEN_URL можно переопределить (используется в тестах с mock-сервером).

import { randomBytes } from 'node:crypto';
import { bypassQuery } from '../db.js';
import { encryptSecret, decryptSecret, isEncrypted } from '../security/crypto.js';
import { log } from '../logger.js';
import { fetchWithTimeout } from '../http/fetch-timeout.js';
import { t as tr } from '@avateam/shared';

const lg = log('mail-oauth');

export type OAuthProviderKey = 'google' | 'microsoft' | 'yandex';

interface OAuthProvider {
  key: OAuthProviderKey;
  title: string;
  authUrl: string;
  tokenUrl: string;
  scope: string;
  clientId: string | undefined;
  clientSecret: string | undefined;
  secretRequired: boolean;
  imapHost: string; imapPort: number;
  smtpHost: string; smtpPort: number;
  /** Узнать e-mail подключённого ящика по токенам. */
  resolveEmail: (tokens: TokenResponse) => Promise<string | null>;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  id_token?: string;
}

/** Достать e-mail из JWT id_token (без проверки подписи: токен получен нами же по TLS). */
function emailFromIdToken(idToken: string | undefined): string | null {
  if (!idToken) return null;
  const parts = idToken.split('.');
  if (parts.length < 2 || !parts[1]) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
    const email = payload.email ?? payload.preferred_username ?? payload.upn;
    return typeof email === 'string' && email.includes('@') ? email.toLowerCase() : null;
  } catch {
    return null;
  }
}

function providers(): Record<OAuthProviderKey, OAuthProvider> {
  const env = process.env;
  return {
    google: {
      key: 'google', title: 'Google',
      authUrl: env.GOOGLE_MAIL_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: env.GOOGLE_MAIL_TOKEN_URL || 'https://oauth2.googleapis.com/token',
      scope: 'https://mail.google.com/ openid email',
      clientId: env.GOOGLE_MAIL_CLIENT_ID, clientSecret: env.GOOGLE_MAIL_CLIENT_SECRET,
      secretRequired: true,
      imapHost: 'imap.gmail.com', imapPort: 993, smtpHost: 'smtp.gmail.com', smtpPort: 465,
      resolveEmail: async (t) => emailFromIdToken(t.id_token),
    },
    microsoft: {
      key: 'microsoft', title: 'Microsoft',
      authUrl: env.MS_MAIL_AUTH_URL || 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
      tokenUrl: env.MS_MAIL_TOKEN_URL || 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
      // Ресурс для IMAP/SMTP у Microsoft — outlook.office.com (office365.com даёт
      // invalid_scope для личных аккаунтов). openid/email/offline_access — OIDC-скоупы,
      // их можно комбинировать с одним ресурсом.
      scope: 'https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access openid email',
      clientId: env.MS_MAIL_CLIENT_ID, clientSecret: env.MS_MAIL_CLIENT_SECRET,
      secretRequired: false, // Azure public client работает без секрета
      imapHost: 'outlook.office365.com', imapPort: 993, smtpHost: 'smtp.office365.com', smtpPort: 587,
      resolveEmail: async (t) => emailFromIdToken(t.id_token),
    },
    yandex: {
      key: 'yandex', title: 'Яндекс',
      authUrl: env.YANDEX_MAIL_AUTH_URL || 'https://oauth.yandex.ru/authorize',
      tokenUrl: env.YANDEX_MAIL_TOKEN_URL || 'https://oauth.yandex.ru/token',
      scope: 'mail:imap_full mail:smtp login:email',
      clientId: env.YANDEX_MAIL_CLIENT_ID, clientSecret: env.YANDEX_MAIL_CLIENT_SECRET,
      secretRequired: true,
      imapHost: 'imap.yandex.ru', imapPort: 993, smtpHost: 'smtp.yandex.ru', smtpPort: 465,
      resolveEmail: async (t) => {
        const infoUrl = process.env.YANDEX_MAIL_INFO_URL || 'https://login.yandex.ru/info?format=json';
        const r = await fetchWithTimeout(infoUrl, { headers: { Authorization: `OAuth ${t.access_token}` } },
          { timeoutMs: USERINFO_TIMEOUT_MS, what: 'Яндекс: запрос адреса ящика' });
        if (!r.ok) return null;
        const j = (await r.json()) as { default_email?: string };
        return j.default_email?.toLowerCase() ?? null;
      },
    },
  };
}

// Пределы ожидания OAuth-эндпоинтов. Обмен кода щедрее: он идёт в окне входа,
// где человек и так ждёт, а провайдер бывает нетороплив.
const TOKEN_TIMEOUT_MS = 20_000;
const USERINFO_TIMEOUT_MS = 15_000;

function redirectBase(): string {
  return process.env.MAIL_OAUTH_REDIRECT_BASE || `http://localhost:${process.env.API_PORT || 4000}`;
}

function redirectUri(p: OAuthProviderKey): string {
  return `${redirectBase()}/api/mail/oauth/${p}/callback`;
}

/** Провайдер настроен (есть ключи)? */
export function providerConfigured(p: OAuthProviderKey): boolean {
  const cfg = providers()[p];
  return Boolean(cfg.clientId && (!cfg.secretRequired || cfg.clientSecret));
}

// state: шифрованный JSON {acc, user, p, nonce, exp} — защищает callback от подделки
// и несёт контекст (какому пользователю создавать ящик). Живёт 10 минут.
// kind различает, что подключаем одним и тем же окном провайдера: почтовый ящик
// или календарь. Благодаря этому адрес возврата в кабинете провайдера — ОДИН.
// graph — второй вход ящика Microsoft: свой refresh_token на Graph для отправки.
export type OAuthKind = 'mail' | 'calendar' | 'graph';

interface StatePayload { acc: number; user: number; p: OAuthProviderKey; kind?: OAuthKind; nonce: string; exp: number; }

function makeState(acc: number, userId: number, p: OAuthProviderKey, kind: OAuthKind): string {
  const payload: StatePayload = { acc, user: userId, p, kind, nonce: randomBytes(8).toString('hex'), exp: Date.now() + 10 * 60_000 };
  return Buffer.from(encryptSecret(JSON.stringify(payload))).toString('base64url');
}

function parseState(state: string): StatePayload | null {
  try {
    const raw = Buffer.from(state, 'base64url').toString('utf8');
    // decryptSecret пропускает нешифрованный легаси-плейнтекст как есть;
    // state обязан быть зашифрован AES-256-GCM, иначе его можно подделать.
    if (!isEncrypted(raw)) return null;
    const payload = JSON.parse(decryptSecret(raw)) as Partial<StatePayload> | null;
    if (
      !payload || typeof payload !== 'object'
      || typeof payload.acc !== 'number' || !Number.isInteger(payload.acc) || payload.acc <= 0
      || typeof payload.user !== 'number' || !Number.isInteger(payload.user) || payload.user <= 0
      || typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp < Date.now()
    ) return null;
    return payload as StatePayload;
  } catch {
    return null;
  }
}

// Одноразовость state: шифрование и exp не мешают переиграть перехваченный
// callback-URL в пределах 10 минут. Использованные nonce держим в памяти до
// истечения их exp (процесс один — реестра в БД не нужно).
const usedStateNonces = new Map<string, number>(); // nonce → exp (ms)

function consumeStateNonce(nonce: string, exp: number): boolean {
  const now = Date.now();
  for (const [n, e] of usedStateNonces) {
    if (e <= now) usedStateNonces.delete(n);
  }
  if (usedStateNonces.has(nonce)) return false;
  usedStateNonces.set(nonce, exp);
  return true;
}

// Права для календаря (Graph) — отдельно от почтовых.
const CALENDAR_SCOPES: Record<OAuthProviderKey, string> = {
  google: 'https://www.googleapis.com/auth/calendar.readonly openid email',
  microsoft: 'https://graph.microsoft.com/Calendars.Read offline_access openid email',
  yandex: 'calendar:all login:email',
};

// Отправка с ящика Microsoft идёт через Graph: SMTP-порты хостинга закрыты. Graph
// принимает ключ только своего ресурса, а ключ IMAP/SMTP выдан для outlook.office.com —
// с ним Graph отвечал 401 «The token could not be read», и письма с ящика не уходили
// (жалоба владельца 03.11.2026). Microsoft выдаёт ключ одного ресурса за запрос:
// согласие на оба просим в окне входа, ключ Graph берём отдельно по тому же refresh_token.
// Mail.ReadWrite — черновик, ответ в переписку и вложения; Mail.Send — сама отправка.
const MS_GRAPH_MAIL_SCOPES = 'https://graph.microsoft.com/Mail.Send https://graph.microsoft.com/Mail.ReadWrite';
const MS_GRAPH_MAIL_TOKEN_SCOPE = `${MS_GRAPH_MAIL_SCOPES} offline_access`;
// У личной учётной записи Microsoft refresh_token годится только для ресурса, на
// который его обменяли: по токену входа в почту Graph отвечал AADSTS70000 (после
// переподключения, 03.11.2026). Поэтому ключ Graph даёт отдельный вход «graph» —
// его окно подключения запускает само; openid email — узнать, чей это ящик.
const MS_GRAPH_SIGNIN_SCOPE = `${MS_GRAPH_MAIL_TOKEN_SCOPE} openid email`;

/** Права, которые просим в окне входа: у почты Microsoft — ещё и согласие на Graph. */
function authScope(cfg: OAuthProvider, kind: OAuthKind): string {
  if (kind === 'calendar') return CALENDAR_SCOPES[cfg.key];
  if (kind === 'graph') return MS_GRAPH_SIGNIN_SCOPE;
  return cfg.key === 'microsoft' ? `${cfg.scope} ${MS_GRAPH_MAIL_SCOPES}` : cfg.scope;
}

/** URL окна авторизации провайдера (кнопка «Войти через …»). */
export function buildAuthUrl(
  p: OAuthProviderKey, acc: number, userId: number, kind: OAuthKind = 'mail', loginHint?: string,
): { url: string } {
  const cfg = providers()[p];
  if (!providerConfigured(p)) {
    throw Object.assign(
      new Error(tr('Вход через {v0} не настроен: нужны ключи приложения ({v1}). Инструкция: Настройки → Почта.', { v0: cfg.title, v1: p === 'microsoft' ? 'MS_MAIL_CLIENT_ID' : p.toUpperCase() + '_MAIL_CLIENT_ID/SECRET' })),
      { status: 409 },
    );
  }
  const u = new URL(cfg.authUrl);
  u.searchParams.set('client_id', cfg.clientId!);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('redirect_uri', redirectUri(p));
  u.searchParams.set('scope', authScope(cfg, kind));
  u.searchParams.set('state', makeState(acc, userId, p, kind));
  // Второй вход — тем же аккаунтом: подсказка убирает выбор учётной записи.
  if (loginHint) u.searchParams.set('login_hint', loginHint);
  if (p === 'google') {
    u.searchParams.set('access_type', 'offline'); // иначе Google не выдаст refresh_token
    u.searchParams.set('prompt', 'consent');
  }
  return { url: u.toString() };
}

async function exchangeCode(cfg: OAuthProvider, code: string, kind: OAuthKind = 'mail'): Promise<TokenResponse> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: cfg.clientId!,
    redirect_uri: redirectUri(cfg.key),
  });
  if (cfg.clientSecret) body.set('client_secret', cfg.clientSecret);
  if (cfg.key === 'microsoft') body.set('scope', kind === 'mail' ? cfg.scope : authScope(cfg, kind));
  const r = await fetchWithTimeout(cfg.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
 
  }, { timeoutMs: TOKEN_TIMEOUT_MS, what: `${cfg.title}: обмен кода авторизации` });
  if (!r.ok) throw new Error(tr('обмен кода не удался: HTTP {v0} {v1}', { v0: r.status, v1: await r.text().then((t) => t.slice(0, 200)) }));
  return (await r.json()) as TokenResponse;
}

/** Callback окна авторизации: обменять код, определить e-mail, создать/обновить ящик. */
export async function handleCallback(
  p: OAuthProviderKey, code: string, state: string,
): Promise<{ email: string; sendWarning?: string | null; next?: string }> {
  const st = parseState(state);
  if (!st || st.p !== p) throw Object.assign(new Error('Недействительный state (окно устарело — попробуйте ещё раз)'), { status: 400 });
  if (typeof st.nonce !== 'string' || !consumeStateNonce(st.nonce, st.exp)) {
    throw Object.assign(new Error('State уже использован — начните подключение заново'), { status: 400 });
  }
  // Перепроверяем актуальный статус и аккаунт пользователя в БД (bypassQuery —
  // публичный callback идёт до tenant-middleware), чтобы заблокированный
  // сотрудник не мог завершить OAuth-поток по ранее выданному state.
  const userRow = (await bypassQuery(
    'SELECT account_id AS "accountId", status FROM users WHERE id = $1',
    [st.user]
  )).rows[0] as { accountId: number; status: string } | undefined;
  if (!userRow || userRow.status !== 'active' || Number(userRow.accountId) !== st.acc) {
    throw Object.assign(new Error('Пользователь не найден или не активен'), { status: 403 });
  }
  const cfg = providers()[p];
  const kind: OAuthKind = st.kind === 'calendar' || st.kind === 'graph' ? st.kind : 'mail';
  const tokens = await exchangeCode(cfg, code, kind);
  if (!tokens.refresh_token) {
    throw Object.assign(new Error(tr('{v0} не выдал refresh_token — переподтвердите доступ (revoke в аккаунте) и попробуйте снова', { v0: cfg.title })), { status: 400 });
  }
  const email = (await cfg.resolveEmail(tokens)) ?? `unknown@${p}`;
  const expiresAt = new Date(Date.now() + (tokens.expires_in ?? 3600) * 1000).toISOString();

  if (kind === 'graph') return saveGraphGrant(st, email, tokens);

  // Календарь: заводим подключение в calendar_accounts (ящик не трогаем).
  if (kind === 'calendar') {
    const { outlookConfigToStore } = await import('../calendar/outlook.js');
    const config = outlookConfigToStore({
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiry: expiresAt,
      email,
    });
    const existing = (await bypassQuery(
      `SELECT id FROM calendar_accounts
        WHERE account_id=$1 AND user_id=$2 AND provider='outlook' AND config->>'email' = $3`,
      [st.acc, st.user, email]
    )).rows[0] as { id: number } | undefined;
    if (existing) {
      await bypassQuery(
        `UPDATE calendar_accounts
            SET config = config || $2::jsonb, active = true, sync_revision = sync_revision + 1
          WHERE id = $1 AND account_id = $3 AND user_id = $4`,
        [existing.id, JSON.stringify(config), st.acc, st.user]
      );
      lg.info(`oauth: календарь ${email} (${p}) переподключён`);
    } else {
      await bypassQuery(
        `INSERT INTO calendar_accounts (account_id, user_id, provider, name, color, config)
         VALUES ($1,$2,'outlook',$3,'#0F6CBD',$4::jsonb)`,
        [st.acc, st.user, `Outlook · ${email}`, JSON.stringify(config)]
      );
      lg.info(`oauth: календарь ${email} (${p}) подключён`);
    }
    return { email };
  }

  // Ящик пользователя с этим адресом: обновить или создать (IMAP-якорь + SMTP-запись).
  const existing = (await bypassQuery(
    `SELECT id, smtp_account_id AS "smtpId" FROM email_imap_accounts
      WHERE account_id=$1 AND user_id=$2 AND lower(imap_user)=lower($3)`,
    [st.acc, st.user, email]
  )).rows[0] as { id: number; smtpId: number | null } | undefined;

  const oauthCols = {
    refresh: encryptSecret(tokens.refresh_token),
    access: encryptSecret(tokens.access_token),
  };

  if (existing) {
    await bypassQuery(
      `UPDATE email_imap_accounts
          SET auth_type='oauth', oauth_provider=$2, oauth_refresh_token=$3,
              oauth_access_token=$4, oauth_expires_at=$5,
              imap_host=$6, imap_port=$7, use_ssl=true, enabled=true, last_error=NULL
        WHERE id=$1`,
      [existing.id, p, oauthCols.refresh, oauthCols.access, expiresAt, cfg.imapHost, cfg.imapPort]
    );
    graphTokens.delete(existing.id);
    lg.info(`oauth: ящик ${email} (${p}) переподключён через окно входа`);
    return { email, next: graphSigninUrl(st, p, email) };
  }

  // Первый подключённый адрес делаем адресом отправки по умолчанию: иначе письма
  // продолжат уходить через системный SMTP от внутреннего адреса, и «Отправленные»
  // снова окажутся ничьими.
  const defaultCount = (await bypassQuery(
    `SELECT 1 FROM email_external_accounts WHERE account_id=$1 AND user_id=$2 AND is_default LIMIT 1`,
    [st.acc, st.user]
  )).rowCount ?? 0;
  const hasDefault = defaultCount > 0;

  const smtp = (await bypassQuery(
    `INSERT INTO email_external_accounts
       (account_id, user_id, from_name, from_email, smtp_host, smtp_port, smtp_user, smtp_pass,
        use_ssl, use_tls, is_default, save_to_sent)
     VALUES ($1,$2,'',$3,$4,$5,$3,$6,$7,$8,$9,true) RETURNING id`,
    [st.acc, st.user, email, cfg.smtpHost, cfg.smtpPort, encryptSecret(''),
     cfg.smtpPort !== 587, cfg.smtpPort === 587, !hasDefault]
  )).rows[0] as { id: number };

  await bypassQuery(
    `INSERT INTO email_imap_accounts
       (account_id, user_id, imap_host, imap_port, imap_user, imap_pass, use_ssl, folder,
        enabled, delete_on_fetch, smtp_account_id, smtp_use_incoming,
        auth_type, oauth_provider, oauth_refresh_token, oauth_access_token, oauth_expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,true,'INBOX',true,false,$7,true,'oauth',$8,$9,$10,$11)`,
    [st.acc, st.user, cfg.imapHost, cfg.imapPort, email, encryptSecret(''),
     smtp.id, p, oauthCols.refresh, oauthCols.access, expiresAt]
  );
  lg.info(`oauth: ящик ${email} (${p}) подключён через окно входа`);
  return { email, next: graphSigninUrl(st, p, email) };
}

const EXPIRY_MARGIN_MS = 120_000; // обновляем токен за 2 минуты до истечения

interface OAuthRow {
  p: OAuthProviderKey; refresh: string; graphRefresh: string | null; access: string | null; exp: string | null;
}

async function oauthRow(imapAccountId: number): Promise<OAuthRow> {
  const row = (await bypassQuery(
    `SELECT oauth_provider AS p, oauth_refresh_token AS refresh, oauth_graph_refresh_token AS "graphRefresh",
            oauth_access_token AS access, oauth_expires_at AS exp
       FROM email_imap_accounts WHERE id=$1 AND auth_type='oauth'`,
    [imapAccountId]
  )).rows[0] as OAuthRow | undefined;
  if (!row) throw new Error('OAuth-ящик не найден');
  return row;
}

/** Обмен refresh_token на ключ; scope — права ресурса (у Microsoft обязателен). */
async function refreshRequest(cfg: OAuthProvider, refreshToken: string, scope: string | null): Promise<Response> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: cfg.clientId ?? '',
  });
  if (cfg.clientSecret) body.set('client_secret', cfg.clientSecret);
  if (scope) body.set('scope', scope);
  return fetchWithTimeout(cfg.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  }, { timeoutMs: TOKEN_TIMEOUT_MS, what: `${cfg.title}: обновление токена` });
}

/** Свежий access_token для OAuth-ящика (по id IMAP-якоря); рефреш при необходимости. */
export async function accessTokenFor(imapAccountId: number): Promise<string> {
  const row = await oauthRow(imapAccountId);
  if (row.access && row.exp && new Date(row.exp).getTime() - Date.now() > EXPIRY_MARGIN_MS) {
    return decryptSecret(row.access);
  }
  const cfg = providers()[row.p];
  const r = await refreshRequest(cfg, decryptSecret(row.refresh), row.p === 'microsoft' ? cfg.scope : null);
  if (!r.ok) throw new Error(tr('обновление токена {v0} не удалось: HTTP {v1}', { v0: cfg.title, v1: r.status }));
  const t = (await r.json()) as TokenResponse;
  const expiresAt = new Date(Date.now() + (t.expires_in ?? 3600) * 1000).toISOString();
  await bypassQuery(
    `UPDATE email_imap_accounts
        SET oauth_access_token=$2, oauth_expires_at=$3,
            oauth_refresh_token=COALESCE($4, oauth_refresh_token)
      WHERE id=$1`,
    [imapAccountId, encryptSecret(t.access_token), expiresAt,
     t.refresh_token ? encryptSecret(t.refresh_token) : null]
  );
  return t.access_token;
}

// Ключи Graph живут час и нужны только на время отправки — в базе не храним,
// держим в памяти процесса до истечения (по id IMAP-якоря).
const graphTokens = new Map<number, { token: string; exp: number }>();

/** Отказ Microsoft выдать ключ Graph: без согласия на Graph — просим переподключить ящик. */
export const GRAPH_RECONNECT_MESSAGE =
  'Ящик Microsoft подключён без права отправки через Microsoft Graph — переподключите ящик: '
  + 'Почта → Настройки → ящик → «Войти через Microsoft» и подтвердите доступ';

/**
 * Причина отказа Microsoft: код ошибки и первая строка пояснения (там AADSTS-код).
 * Хвост с Trace ID и временем отрезаем; токенов в ответе об ошибке нет.
 */
function microsoftReason(text: string): string {
  try {
    const j = JSON.parse(text) as { error?: string; error_description?: string };
    const desc = (j.error_description ?? '').split(/\r?\n/)[0]!.replace(/\s*Trace ID:.*$/i, '').trim();
    return [j.error, desc].filter(Boolean).join(': ').slice(0, 240);
  } catch {
    return text.slice(0, 240);
  }
}

function graphTokenError(status: number, text: string): Error {
  const reason = microsoftReason(text);
  lg.warn({ status, reason }, 'Microsoft не выдал ключ Graph для отправки');
  if (/AADSTS65001|consent_required|interaction_required|invalid_scope|invalid_grant/i.test(text)) {
    return new Error(tr('{v0}. Ответ Microsoft: {v1} (HTTP {v2})', { v0: GRAPH_RECONNECT_MESSAGE, v1: reason, v2: status }));
  }
  return new Error(tr('Microsoft: ключ для отправки через Graph не выдан: HTTP {v0} {v1}', { v0: status, v1: reason }));
}

/**
 * Ключ Microsoft Graph для отправки с OAuth-ящика Microsoft (по id IMAP-якоря).
 * Отдельный от ключа IMAP/SMTP: тот выдан для outlook.office.com, Graph его не читает.
 */
export async function graphAccessTokenFor(imapAccountId: number): Promise<string> {
  const cached = graphTokens.get(imapAccountId);
  if (cached && cached.exp - Date.now() > EXPIRY_MARGIN_MS) return cached.token;
  const row = await oauthRow(imapAccountId);
  if (row.p !== 'microsoft') throw new Error('Отправка через Microsoft Graph — только для ящиков Microsoft');
  const cfg = providers().microsoft;
  // Свой токен Graph (второй вход). Без него — токен входа в почту: у рабочих
  // аккаунтов Microsoft 365 он годится и для Graph, у личных — нет (AADSTS70000).
  const own = row.graphRefresh != null;
  const refresh = decryptSecret(own ? row.graphRefresh! : row.refresh);
  const r = await refreshRequest(cfg, refresh, MS_GRAPH_MAIL_TOKEN_SCOPE);
  if (!r.ok) throw graphTokenError(r.status, await r.text());
  const t = (await r.json()) as TokenResponse;
  graphTokens.set(imapAccountId, { token: t.access_token, exp: Date.now() + (t.expires_in ?? 3600) * 1000 });
  if (t.refresh_token) {
    await bypassQuery(
      own
        ? `UPDATE email_imap_accounts SET oauth_graph_refresh_token=$2 WHERE id=$1`
        : `UPDATE email_imap_accounts SET oauth_refresh_token=$2 WHERE id=$1`,
      [imapAccountId, encryptSecret(t.refresh_token)]
    );
  }
  return t.access_token;
}

/**
 * Сразу после входа проверить, выдаёт ли Microsoft ключ Graph: отказ видно в окне
 * подключения, а не через час в «Исходящих». null — отправка разрешена.
 */
export async function probeGraphSend(imapAccountId: number): Promise<string | null> {
  try {
    await graphAccessTokenFor(imapAccountId);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Адрес второго входа (ресурс Graph) для ящика Microsoft; у других провайдеров его нет. */
function graphSigninUrl(st: StatePayload, p: OAuthProviderKey, email: string): string | undefined {
  return p === 'microsoft' ? buildAuthUrl('microsoft', st.acc, st.user, 'graph', email).url : undefined;
}

/** Второй вход: сохранить у ящика свой refresh_token на Graph и сразу проверить ключ. */
async function saveGraphGrant(st: StatePayload, email: string, tokens: TokenResponse): Promise<{ email: string; sendWarning: string | null }> {
  const box = (await bypassQuery(
    `SELECT id FROM email_imap_accounts
      WHERE account_id=$1 AND user_id=$2 AND lower(imap_user)=lower($3) AND oauth_provider='microsoft'`,
    [st.acc, st.user, email]
  )).rows[0] as { id: number } | undefined;
  if (!box) {
    throw Object.assign(new Error(tr('Ящик {v0} не найден — сначала подключите его «Войти через Microsoft»', { v0: email })), { status: 400 });
  }
  await bypassQuery(
    `UPDATE email_imap_accounts SET oauth_graph_refresh_token=$2 WHERE id=$1`,
    [box.id, encryptSecret(tokens.refresh_token!)]
  );
  graphTokens.set(box.id, { token: tokens.access_token, exp: Date.now() + (tokens.expires_in ?? 3600) * 1000 });
  lg.info(`oauth: ящику ${email} разрешена отправка через Microsoft Graph`);
  return { email, sendWarning: await probeGraphSend(box.id) };
}
