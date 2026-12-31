// Реальная интеграция с Google Calendar (read-only).
//
// OAuth 2.0 (authorization code): пользователь создаёт OAuth-клиент «Web
// application» в Google Cloud Console и задаёт env:
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI
// (redirect URI = <api>/api/calendar/oauth/google/callback). Токены (access/
// refresh/expiry/email) хранятся в calendar_accounts.config. Чтение событий —
// Calendar API v3 с singleEvents=true (Google сам разворачивает повторения).

import { pool } from '../db.js';
import type { CalendarProvider, ProviderEvent } from './provider.js';
import { encryptSecret, decryptSecret } from '../security/crypto.js';

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const USERINFO_ENDPOINT = 'https://www.googleapis.com/oauth2/v2/userinfo';
const EVENTS_ENDPOINT = (calendarId: string): string =>
  `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;

const SCOPES = [
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ');

const REQUEST_TIMEOUT_MS = 15_000;
const TOKEN_EXPIRY_SKEW_MS = 60_000; // обновляем токен за минуту до истечения

// ─── Конфиг приложения (env) ──────────────────────────────────────────────────

export interface GoogleOAuthAppConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/** Конфиг OAuth-приложения из env, либо null если не настроен. */
export function googleOAuthAppConfig(): GoogleOAuthAppConfig | null {
  const clientId = (process.env.GOOGLE_CLIENT_ID ?? '').trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET ?? '').trim();
  const redirectUri = (process.env.GOOGLE_REDIRECT_URI ?? '').trim();
  if (!clientId || !clientSecret || !redirectUri) return null;
  return { clientId, clientSecret, redirectUri };
}

/** Доступна ли Google-интеграция (заданы env). */
export function isGoogleConfigured(): boolean {
  return googleOAuthAppConfig() !== null;
}

/** URL согласия Google (offline + consent — чтобы получить refresh_token). */
export function buildGoogleAuthUrl(app: GoogleOAuthAppConfig, state: string): string {
  const p = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: app.redirectUri,
    response_type: 'code',
    scope: SCOPES,
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: 'consent',
    state,
  });
  return `${AUTH_ENDPOINT}?${p.toString()}`;
}

// ─── Обмен кода и refresh ──────────────────────────────────────────────────────

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

/** Обмен authorization code на токены. */
export async function exchangeGoogleCode(
  app: GoogleOAuthAppConfig,
  code: string
): Promise<{ accessToken: string; refreshToken: string; expiry: string; email: string | null }> {
  const tok = await postToken(app, {
    code,
    grant_type: 'authorization_code',
    redirect_uri: app.redirectUri,
  });
  if (!tok.access_token || !tok.refresh_token) {
    throw new Error('Google не вернул токены (нет refresh_token — переавторизуйтесь с prompt=consent)');
  }
  const email = await fetchGoogleEmail(tok.access_token);
  return {
    accessToken: tok.access_token,
    refreshToken: tok.refresh_token,
    expiry: expiryIso(tok.expires_in),
    email,
  };
}

/** POST на token endpoint с form-urlencoded телом. */
async function postToken(app: GoogleOAuthAppConfig, extra: Record<string, string>): Promise<TokenResponse> {
  const body = new URLSearchParams({
    client_id: app.clientId,
    client_secret: app.clientSecret,
    ...extra,
  });
  const res = await withTimeout((signal) =>
    fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal,
    })
  );
  const json = (await res.json()) as TokenResponse;
  if (!res.ok || json.error) {
    throw new Error(`Google token error: ${json.error_description || json.error || res.status}`);
  }
  return json;
}

/** Email подключаемого аккаунта (или null, если userinfo недоступен/пуст). */
async function fetchGoogleEmail(accessToken: string): Promise<string | null> {
  try {
    const res = await withTimeout((signal) =>
      fetch(USERINFO_ENDPOINT, { headers: { Authorization: `Bearer ${accessToken}` }, signal })
    );
    if (!res.ok) return null;
    const j = (await res.json()) as { email?: string; verified_email?: boolean };
    if (j.verified_email === false) return null;
    const email = typeof j.email === 'string' ? j.email.trim() : '';
    return email || null;
  } catch {
    return null;
  }
}

function expiryIso(expiresInSec: number | undefined): string {
  const ms = Date.now() + (expiresInSec ?? 3600) * 1000;
  return new Date(ms).toISOString();
}

// ─── Провайдер чтения событий ─────────────────────────────────────────────────

interface GoogleConfig {
  accessToken: string;
  refreshToken: string;
  expiry: string;
  calendarId: string;
}

/** Читает Google-креды из config подключения (или null без refresh_token). */
export function readGoogleConfig(config: Record<string, unknown>): GoogleConfig | null {
  // access_token/refresh_token хранятся зашифрованными (enc:v1:…); легаси-плейнтекст
  // проходит через decryptSecret как есть. Проверку наличия refresh_token делаем по
  // сырому значению (зашифрованный токен — непустая строка), а расшифровываем в
  // момент использования (для вызовов Google API и refresh).
  const refreshTokenRaw = typeof config.refresh_token === 'string' ? config.refresh_token : '';
  if (!refreshTokenRaw) return null;
  return {
    accessToken: decryptSecret(typeof config.access_token === 'string' ? config.access_token : ''),
    refreshToken: decryptSecret(refreshTokenRaw),
    expiry: typeof config.expiry === 'string' ? config.expiry : '1970-01-01T00:00:00.000Z',
    calendarId: typeof config.calendar_id === 'string' && config.calendar_id ? config.calendar_id : 'primary',
  };
}

export class GoogleCalendarProvider implements CalendarProvider {
  constructor(
    private readonly accountId: number,
    private readonly cfg: GoogleConfig,
    private readonly persist: (accountId: number, patch: Record<string, string>) => Promise<void> = persistGoogleTokens,
  ) {}

  async fetchEvents(from: Date, to: Date): Promise<ProviderEvent[]> {
    const app = googleOAuthAppConfig();
    if (!app) throw Object.assign(new Error('Google Calendar не настроен на сервере'), { code: 'CALENDAR_NOT_CONFIGURED' });
    const accessToken = await this.ensureAccessToken(app);

    const url = new URL(EVENTS_ENDPOINT(this.cfg.calendarId));
    url.searchParams.set('timeMin', from.toISOString());
    url.searchParams.set('timeMax', to.toISOString());
    url.searchParams.set('singleEvents', 'true');
    url.searchParams.set('orderBy', 'startTime');
    url.searchParams.set('maxResults', '2500');

    const res = await withTimeout((signal) =>
      fetch(url.toString(), { headers: { Authorization: `Bearer ${accessToken}` }, signal })
    );
    if (!res.ok) {
      throw Object.assign(new Error(`Google events ${res.status}`), { status: 502 });
    }
    const data = (await res.json()) as { items?: GoogleEvent[]; nextPageToken?: string };
    if (data.nextPageToken) {
      throw Object.assign(new Error('Google Calendar вернул неполное окно событий'), { code: 'CALENDAR_INCOMPLETE' });
    }
    const items = data.items ?? [];
    let synthetic = 1;
    const events: ProviderEvent[] = [];
    for (const it of items) {
      if (it.status === 'cancelled') continue;
      const startAt = googleDate(it.start);
      if (!startAt) continue;
      events.push({
        id: -synthetic++,
        title: it.summary || '(без названия)',
        startAt,
        endAt: googleDate(it.end),
        allDay: Boolean(it.start?.date),
        location: it.location ?? null,
        externalId: it.id ?? null,
      });
    }
    return events;
  }

  /** Возвращает валидный access_token, обновляя его по refresh при истечении. */
  private async ensureAccessToken(app: GoogleOAuthAppConfig): Promise<string> {
    const exp = new Date(this.cfg.expiry).getTime();
    if (this.cfg.accessToken && Number.isFinite(exp) && exp - TOKEN_EXPIRY_SKEW_MS > Date.now()) {
      return this.cfg.accessToken;
    }
    const tok = await postToken(app, { grant_type: 'refresh_token', refresh_token: this.cfg.refreshToken });
    if (!tok.access_token) throw new Error('Google не обновил access_token');
    const expiry = expiryIso(tok.expires_in);
    await this.persist(this.accountId, { access_token: encryptSecret(tok.access_token), expiry });
    return tok.access_token;
  }
}

interface GoogleEventDateTime {
  date?: string; // YYYY-MM-DD (all-day)
  dateTime?: string; // RFC3339
}
interface GoogleEvent {
  id?: string;
  summary?: string;
  location?: string | null;
  status?: string;
  start?: GoogleEventDateTime;
  end?: GoogleEventDateTime;
}

/** Дата Google-события (date или dateTime) → ISO (UTC), либо null. */
function googleDate(dt: GoogleEventDateTime | undefined): string | null {
  if (!dt) return null;
  const raw = dt.dateTime || (dt.date ? `${dt.date}T00:00:00.000Z` : '');
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Сохраняет уже зашифрованные токены в config подключения (слияние jsonb). */
async function persistGoogleTokens(accountId: number, partial: Record<string, string>): Promise<void> {
  await pool.query(
    `UPDATE calendar_accounts SET config = config || $2::jsonb WHERE id = $1`,
    [accountId, JSON.stringify(partial)]
  );
}

// ─── Утилита таймаута ──────────────────────────────────────────────────────────

async function withTimeout(run: (signal: AbortSignal) => Promise<Response>): Promise<Response> {
  // Сигнал остаётся активным до чтения тела: зависший JSON не удержит lease.
  return run(AbortSignal.timeout(REQUEST_TIMEOUT_MS));
}
