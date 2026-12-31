// OAuth-поток подключения Google Calendar.
//
// Сессии авторизуются Bearer-токеном (не cookie), а callback Google — это
// браузерный редирект без заголовка Authorization. Поэтому личность пользователя
// переносим в подписанном `state` (HMAC-SHA256), который генерируется на
// аутентифицированном /start и проверяется на публичном /callback.

import crypto from 'node:crypto';
import { type Viewer } from '../records.js';
import { bypassQuery, runWithAccount } from '../db.js';
import {
  googleOAuthAppConfig,
  buildGoogleAuthUrl,
  exchangeGoogleCode,
  isGoogleConfigured,
} from './google.js';
import { upsertAccountWithConfig, type CalendarAccount } from './model.js';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 минут на завершение согласия

function stateSecret(): string {
  const secret = (process.env.CALENDAR_OAUTH_SECRET || process.env.APP_ENCRYPTION_KEY || '').trim();
  if (secret) return secret;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('CALENDAR_OAUTH_SECRET или APP_ENCRYPTION_KEY не задан — обязателен для OAuth календаря в production');
  }
  return 'avateam-dev-oauth-secret-change-me';
}

interface StatePayload {
  uid: number;
  role: Viewer['role'];
  exp: number;
  nonce?: string;
}

const usedStateNonces = new Map<string, number>();

function consumeStateNonce(nonce: string, exp: number): boolean {
  const now = Date.now();
  for (const [key, expiresAt] of usedStateNonces) {
    if (expiresAt <= now) usedStateNonces.delete(key);
  }
  if (usedStateNonces.has(nonce)) return false;
  usedStateNonces.set(nonce, exp);
  return true;
}

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function signState(payload: StatePayload): string {
  const body = b64url(Buffer.from(JSON.stringify(payload), 'utf8'));
  const sig = b64url(crypto.createHmac('sha256', stateSecret()).update(body).digest());
  return `${body}.${sig}`;
}

/** Проверяет подпись и срок state; возвращает payload или null. */
export function verifyState(token: string): StatePayload | null {
  const dot = token.indexOf('.');
  if (dot < 0) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = b64url(crypto.createHmac('sha256', stateSecret()).update(body).digest());
  // Сравнение постоянного времени.
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const json = JSON.parse(Buffer.from(body.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as StatePayload;
    if (
      typeof json.uid !== 'number' || !Number.isInteger(json.uid) || json.uid <= 0
      || typeof json.exp !== 'number' || !Number.isFinite(json.exp) || json.exp < Date.now()
    ) return null;
    return json;
  } catch {
    return null;
  }
}

/** Шаг 1: URL согласия Google для текущего пользователя (или ошибка 400, если не настроено). */
export function startGoogleOAuth(viewer: Viewer): { url: string } {
  const app = googleOAuthAppConfig();
  if (!app) {
    throw Object.assign(
      new Error('Google-интеграция не настроена на сервере (нет GOOGLE_CLIENT_ID/SECRET/REDIRECT_URI)'),
      { status: 400 }
    );
  }
  const state = signState({
    uid: viewer.userId,
    role: viewer.role,
    exp: Date.now() + STATE_TTL_MS,
    nonce: crypto.randomBytes(8).toString('hex'),
  });
  return { url: buildGoogleAuthUrl(app, state) };
}

/** Шаг 2 (публичный callback): обменивает код, создаёт подключение, возвращает его. */
export async function handleGoogleCallback(code: string, state: string): Promise<CalendarAccount> {
  const app = googleOAuthAppConfig();
  if (!app) throw Object.assign(new Error('Google-интеграция не настроена'), { status: 400 });
  const payload = verifyState(state);
  if (!payload) throw Object.assign(new Error('Недействительный или просроченный state'), { status: 400 });
  if (typeof payload.nonce === 'string' && !consumeStateNonce(payload.nonce, payload.exp)) {
    throw Object.assign(new Error('State уже использован — начните подключение заново'), { status: 400 });
  }

  const tokens = await exchangeGoogleCode(app, code);
  // Читаем актуальный аккаунт, роль, статус и признак сотрудника из БД (bypassQuery —
  // публичный callback идёт до tenant-middleware), чтобы заблокированный или пониженный
  // пользователь не мог использовать устаревший снимок из state.
  const userRow = (await bypassQuery(
    'SELECT account_id AS "accountId", role, is_staff AS "isStaff", status FROM users WHERE id = $1',
    [payload.uid]
  )).rows[0] as { accountId: number; role: Viewer['role']; isStaff: boolean; status: string } | undefined;
  if (!userRow || userRow.status !== 'active') {
    throw Object.assign(new Error('Пользователь не найден или не активен'), { status: 403 });
  }
  const viewer: Viewer = {
    userId: payload.uid,
    role: userRow.role,
    isStaff: userRow.isStaff !== false,
  };
  const email = tokens.email?.trim() || null;
  const config: Record<string, unknown> = {
    access_token: tokens.accessToken,
    refresh_token: tokens.refreshToken,
    expiry: tokens.expiry,
    calendar_id: 'primary',
  };
  if (email) config.email = email;
  return runWithAccount(Number(userRow.accountId), () => upsertAccountWithConfig(viewer, {
    provider: 'google',
    name: email ?? 'Google Calendar',
    config,
    matchEmail: email,
  }));
}

export { isGoogleConfigured };
