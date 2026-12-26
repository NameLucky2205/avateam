import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { bypassConnect, bypassQuery } from '../src/db.js';
import { authRouter } from '../src/auth/routes.js';
import { attachSession } from '../src/auth/middleware.js';
import { createSession, findSession, type SessionUser } from '../src/auth/sessions.js';
import { hashPassword } from '../src/auth/password.js';
import { beginTwoFactor, confirmTwoFactor, disableTwoFactor, finishPasswordLogin } from '../src/auth/two-factor.js';
import { recoveryHash, totpAtStep } from '../src/auth/totp.js';

const SLOW = { timeout: 60000 };
const PASSWORD = 'two-factor-test-password';
let hash = '', userId = 0, raw = '', base = '', login = '', ip = 0;
let auth: SessionUser, server: Server;
let now = Date.now();
const otp = (secret: string) => totpAtStep(secret, Math.floor(now / 30_000));
const finish = (code: string, patch = {}) => finishPasswordLogin({ accountId: 1, userId, verifiedHash: hash, password: PASSWORD, code, ip: '198.51.100.90', userAgent: 'two-factor-test', ...patch });
const post = (path: string, body: unknown, authenticated = false) => fetch(base + path, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${++ip}`, ...(authenticated ? { authorization: `Bearer ${raw}` } : {}) }, body: JSON.stringify(body),
});

beforeAll(async () => {
  hash = await hashPassword(PASSWORD);
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json(), attachSession, authRouter);
  app.use((err: { status?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => res.status(err.status ?? 500).json({ error: err.message }));
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => {
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`; resolve();
  }); });
}, 60000);

beforeEach(async () => {
  now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  login = `two-factor-${now}-${Math.random().toString(16).slice(2)}`;
  userId = Number((await bypassQuery(`INSERT INTO users(account_id,login,name,role,kind,status,password_hash)
    VALUES(1,$1,'Two factor','member','staff','active',$2) RETURNING id`, [login, hash])).rows[0].id);
  raw = await createSession(1, userId);
  auth = (await findSession(raw))!;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await bypassQuery('DELETE FROM auth_audit WHERE login=$1', [login]);
  await bypassQuery('DELETE FROM sessions WHERE user_id=$1', [userId]);
  await bypassQuery('DELETE FROM users WHERE id=$1', [userId]);
});
afterAll(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });

async function enable() {
  const { secret } = await beginTwoFactor(auth, PASSWORD);
  const { recoveryCodes } = await confirmTwoFactor(auth, PASSWORD, otp(secret));
  return { secret, recoveryCodes };
}

it('вход без 2FA сохраняет контракт, настройки требуют своей сессии', SLOW, async () => {
  const response = await post('/auth/login', { login, password: PASSWORD });
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.token).toEqual(expect.any(String));
  expect(body.user.id).toBe(userId);
  expect((await fetch(base + '/auth/two-factor')).status).toBe(401);
  const settings = await fetch(base + '/auth/two-factor', { headers: { authorization: `Bearer ${raw}` } });
  expect(await settings.json()).toEqual({ enabled: false, recoveryCodesLeft: 0 });
});

it('подключение требует пароля, не включает фактор до кода и хранит секрет зашифрованным', SLOW, async () => {
  await expect(beginTwoFactor(auth, 'wrong')).rejects.toMatchObject({ status: 400 });
  const { secret } = await beginTwoFactor(auth, PASSWORD);
  const f = (await bypassQuery('SELECT * FROM user_two_factor WHERE user_id=$1', [userId])).rows[0];
  expect(f.enabled_at).toBeNull();
  expect(f.pending_secret_enc).toMatch(/^enc:v1:/);
  expect(f.pending_secret_enc).not.toContain(secret);
  expect((await finish('')).kind).toBe('success');
  await bypassQuery("UPDATE user_two_factor SET pending_expires_at=now()-interval '1 minute' WHERE user_id=$1", [userId]);
  await expect(confirmTwoFactor(auth, PASSWORD, otp(secret))).rejects.toMatchObject({ status: 400 });
});

it('пароль без кода не выдаёт сессию; повтор и два параллельных расхода TOTP запрещены', SLOW, async () => {
  const other = await createSession(1, userId);
  const { secret, recoveryCodes } = await enable();
  expect(await findSession(other)).toBeNull();
  expect(await findSession(raw)).not.toBeNull();
  const f = (await bypassQuery('SELECT recovery_hashes FROM user_two_factor WHERE user_id=$1', [userId])).rows[0];
  expect(f.recovery_hashes).toEqual(recoveryCodes.map(recoveryHash));
  const response = await post('/auth/login', { login, password: PASSWORD });
  expect(await response.json()).toEqual({ requiresTwoFactor: true });
  expect((await finish(otp(secret))).kind).toBe('invalid'); // код подключения уже потрачен
  now += 30_000;
  const results = await Promise.all([finish(otp(secret)), finish(otp(secret))]);
  expect(results.map((r) => r.kind).sort()).toEqual(['invalid', 'success']);
  const success = results.find((r) => r.kind === 'success');
  expect(success?.kind === 'success' && (await findSession(success.token))?.userId).toBe(userId);
});

it('резервный код одноразовый даже параллельно; отключение требует пароль и фактор', SLOW, async () => {
  const { recoveryCodes } = await enable();
  const results = await Promise.all([finish(recoveryCodes[0]!), finish(recoveryCodes[0]!)]);
  expect(results.map((r) => r.kind).sort()).toEqual(['invalid', 'success']);
  await expect(disableTwoFactor(auth, 'wrong', recoveryCodes[1]!)).rejects.toMatchObject({ status: 400 });
  await expect(disableTwoFactor(auth, PASSWORD, 'bad')).rejects.toMatchObject({ status: 400 });
  await disableTwoFactor(auth, PASSWORD, recoveryCodes[1]!);
  expect((await finish('')).kind).toBe('success');
  expect((await bypassQuery('SELECT * FROM user_two_factor WHERE user_id=$1', [userId])).rowCount).toBe(0);
});

it('10 неверных кодов блокируют фактор на 15 минут независимо от IP', SLOW, async () => {
  const { secret } = await enable();
  for (let i = 0; i < 10; i++) expect((await finish('bad')).kind).toBe('invalid');
  expect((await finish(otp(secret))).kind).toBe('locked');
  now += 16 * 60_000;
  expect((await finish(otp(secret))).kind).toBe('success');
});

it('смена пароля между проверкой и выдачей сессии не обходит вход; чужой аккаунт недоступен', SLOW, async () => {
  await enable();
  await expect(finish('', { accountId: 987654321 })).rejects.toMatchObject({ status: 403 });
  await bypassQuery('UPDATE users SET password_hash=$2 WHERE id=$1', [userId, await hashPassword('changed-password')]);
  expect((await finish('')).kind).toBe('invalid');
});

it('RLS скрывает настройки другого аккаунта и запрос без контекста', SLOW, async () => {
  await enable();
  const db = await bypassConnect();
  try {
    await db.query('BEGIN');
    await db.query('SET LOCAL ROLE avateam_app');
    for (const account of ['', '987654321']) {
      await db.query("SELECT set_config('app.current_account',$1,true)", [account]);
      expect((await db.query('SELECT user_id FROM user_two_factor WHERE user_id=$1', [userId])).rows).toEqual([]);
    }
  } finally { await db.query('ROLLBACK'); db.release(); }
});

/**
 * #201 на живой базе: 20 неверных паролей одного логина с 20 разных адресов —
 * верный пароль с нового адреса получает 429, а с адреса, откуда человек уже
 * входил, — сессию. Неизвестный логин ведёт себя так же: 429 не выдаёт, есть ли учётка.
 */
it('подбор пароля одной учётки с многих адресов упирается в порог, свой адрес открыт', SLOW, async () => {
  const home = '203.0.113.250';
  const fromHome = (body: unknown) => fetch(base + '/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': home }, body: JSON.stringify(body) });
  expect((await fromHome({ login, password: PASSWORD })).status).toBe(200);
  for (let i = 0; i < 20; i++) expect((await post('/auth/login', { login, password: `wrong-${i}` })).status).toBe(401);
  // Регистр логина счётчик не обходит.
  expect((await post('/auth/login', { login: login.toUpperCase(), password: PASSWORD })).status).toBe(429);
  expect((await post('/auth/login', { login, password: PASSWORD })).status).toBe(429);
  expect((await fromHome({ login, password: PASSWORD })).status).toBe(200);
  const locked = await bypassQuery(`SELECT count(*)::int AS n FROM auth_audit WHERE lower(login)=lower($1) AND event='locked' AND details->>'scope'='account'`, [login]);
  expect(locked.rows[0].n).toBe(2);
  await bypassQuery('DELETE FROM auth_audit WHERE lower(login)=lower($1)', [login]);
});

it('неизвестный логин после 20 неудач тоже получает 429', SLOW, async () => {
  const ghost = `${login}-ghost`;
  try {
    for (let i = 0; i < 20; i++) expect((await post('/auth/login', { login: ghost, password: `wrong-${i}` })).status).toBe(401);
    expect((await post('/auth/login', { login: ghost, password: PASSWORD })).status).toBe(429);
  } finally {
    await bypassQuery('DELETE FROM auth_audit WHERE lower(login)=lower($1)', [ghost]);
  }
});
