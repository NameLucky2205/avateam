import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';

const mocks = vi.hoisted(() => ({
  bypassQuery: vi.fn(),
  runWithAccount: vi.fn((_acc: number, fn: () => unknown) => fn()),
  verifyPassword: vi.fn(async () => true),
  needsRehash: vi.fn(() => false),
  finishPasswordLogin: vi.fn(async () => ({ kind: 'success' as const, token: 'tok-123' })),
  isLoginRateLimited: vi.fn(async () => false),
  isAccountThrottled: vi.fn(async () => false),
  isIpAllowed: vi.fn(async () => true),
  recordAuthEvent: vi.fn(async () => undefined),
  sectionsOfUser: vi.fn(async () => null),
  sectionsOfUserAtLogin: vi.fn(async () => null),
}));

vi.mock('../db.js', () => ({
  bypassQuery: mocks.bypassQuery,
  runWithAccount: mocks.runWithAccount,
}));
vi.mock('./password.js', () => ({
  DUMMY_PASSWORD_HASH: 'dummy',
  MAX_PASSWORD_LENGTH: 256,
  verifyPassword: mocks.verifyPassword,
  hashPassword: vi.fn(async () => 'rehashed'),
  needsRehash: mocks.needsRehash,
}));
vi.mock('./two-factor.js', () => ({
  beginTwoFactor: vi.fn(),
  confirmTwoFactor: vi.fn(),
  disableTwoFactor: vi.fn(),
  finishPasswordLogin: mocks.finishPasswordLogin,
  twoFactorStatus: vi.fn(),
}));
vi.mock('../security/login-guard.js', () => ({
  clientIp: () => '127.0.0.1',
  accountKeys: (login: string) => [login],
  isAccountThrottled: mocks.isAccountThrottled,
  isIpAllowed: mocks.isIpAllowed,
  isLoginRateLimited: mocks.isLoginRateLimited,
  recordAuthEvent: mocks.recordAuthEvent,
}));
vi.mock('../security/rate-limit.js', () => ({
  makeLimiter: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));
vi.mock('../sections.js', () => ({
  sectionsOfUser: mocks.sectionsOfUser,
  sectionsOfUserAtLogin: mocks.sectionsOfUserAtLogin,
}));
vi.mock('./middleware.js', () => ({
  requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as express.Request & { auth?: unknown }).auth = {
      userId: 10,
      accountId: 42,
      sessionId: 1,
      role: 'member',
      login: 'alice',
      name: 'Alice Smith',
      isStaff: true,
      avatarUrl: null,
      avatarVersion: 0,
      avatarDisplaySize: 'normal',
      permissionRoleId: null,
      permissionRoleKey: null,
      permissionRoleName: null,
      locale: null,
    };
    next();
  },
}));

const { authRouter } = await import('./routes.js');

beforeEach(() => {
  vi.clearAllMocks();
  mocks.verifyPassword.mockResolvedValue(true);
  mocks.needsRehash.mockReturnValue(false);
  mocks.finishPasswordLogin.mockResolvedValue({ kind: 'success', token: 'tok-123' });
  mocks.isLoginRateLimited.mockResolvedValue(false);
  mocks.isAccountThrottled.mockResolvedValue(false);
  mocks.isIpAllowed.mockResolvedValue(true);
  mocks.sectionsOfUser.mockResolvedValue(null);
  mocks.sectionsOfUserAtLogin.mockResolvedValue(null);
});

describe('Auth routes return accountId (M-3 backend)', () => {
  it('POST /api/auth/login and GET /api/auth/me both include accountId', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api', authRouter);

    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

    try {
      mocks.bypassQuery.mockResolvedValueOnce({
        rows: [{
          id: 10,
          account_id: 42,
          login: 'alice',
          email: 'alice@example.com',
          name: 'Alice Smith',
          password_hash: 'hash',
          status: 'active',
          role: 'member',
          is_staff: true,
          avatar_hash: null,
          avatar_version: 0,
          avatar_display_size: 'normal',
          permission_role_id: null,
          permission_role_key: null,
          permission_role_name: null,
          locale: null,
        }],
      });

      const loginRes = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login: 'alice', password: 'secret-password' }),
      });
      expect(loginRes.status).toBe(200);
      const loginBody = await loginRes.json();
      expect(loginBody.user).toMatchObject({ id: 10, accountId: 42, login: 'alice' });

      const meRes = await fetch(`${base}/api/auth/me`);
      expect(meRes.status).toBe(200);
      const meBody = await meRes.json();
      expect(meBody).toMatchObject({ id: 10, accountId: 42, login: 'alice' });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
