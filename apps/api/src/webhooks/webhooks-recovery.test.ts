import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
  deliverWebhook: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  bypassQuery: vi.fn(),
  runWithAccount: async <T>(_acc: number, fn: () => Promise<T>): Promise<T> => fn(),
}));

vi.mock('../permission-context.js', () => ({
  hasPermissionRole: () => false,
  runWithActorPermissions: async <T>(_userId: number, fn: () => Promise<T>): Promise<T> => fn(),
}));

vi.mock('../metamodel.js', () => ({
  accountId: mocks.accountId,
}));

vi.mock('./delivery.js', () => ({
  deliverWebhook: mocks.deliverWebhook,
}));

import { listWebhooks, updateWebhook } from './model.js';
import { resetWebhookFailures } from './deliveries.js';
import { webhooksRouter } from './routes.js';

const ADMIN = { userId: 1, role: 'admin' as const, isStaff: true };

describe('Исходящие вебхуки (#490): видимость disabledAt/failureCount/lastError и восстановление', () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { userId: 1, accountId: 1, role: 'admin', isStaff: true, login: 'admin' } as never;
    next();
  });
  app.use('/api', webhooksRouter);
  app.use((err: { status?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.status ?? 500).json({ error: err.message });
  });

  let server: Server;
  let base = '';

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.accountId.mockResolvedValue(1);
  });

  it('listWebhooks возвращает disabledAt, failureCount и lastError в WebhookInfo', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: 5,
        name: 'ERP Hook',
        url: 'https://hooks.example.com/events',
        secret: 'whsec_secret',
        events: ['record.*'],
        active: true,
        failureCount: 20,
        disabledAt: new Date('2026-12-29T12:00:00.000Z'),
        lastError: 'HTTP 503',
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
      }],
    });

    const list = await listWebhooks(ADMIN);
    expect(list).toEqual([{
      id: 5,
      name: 'ERP Hook',
      url: 'https://hooks.example.com/events',
      events: ['record.*'],
      active: true,
      failureCount: 20,
      disabledAt: '2026-12-29T12:00:00.000Z',
      lastError: 'HTTP 503',
      createdAt: '2026-12-01T00:00:00.000Z',
    }]);
    expect((list[0] as unknown as Record<string, unknown>).secret).toBeUndefined();
  });

  it('updateWebhook сбрасывает disabled_at, failure_count и last_error при active: true и при смене url', async () => {
    const recoveredRow = {
      id: 5,
      name: 'ERP Hook',
      url: 'https://hooks.example.com/v2',
      secret: 'whsec_secret',
      events: ['*'],
      active: true,
      failureCount: 0,
      disabledAt: null,
      lastError: null,
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
    };

    mocks.query.mockResolvedValueOnce({ rows: [recoveredRow] });
    const reenabled = await updateWebhook(ADMIN, 5, { active: true });
    expect(reenabled).toMatchObject({ active: true, disabledAt: null, failureCount: 0, lastError: null });
    const sqlActive = String(mocks.query.mock.calls[0]?.[0]);
    expect(sqlActive).toContain('disabled_at = NULL');
    expect(sqlActive).toContain('failure_count = 0');
    expect(sqlActive).toContain('last_error = NULL');

    mocks.query.mockResolvedValueOnce({ rows: [recoveredRow] });
    await updateWebhook(ADMIN, 5, { url: 'https://hooks.example.com/v2' });
    const sqlUrl = String(mocks.query.mock.calls[1]?.[0]);
    expect(sqlUrl).toContain('disabled_at = NULL');
    expect(sqlUrl).toContain('failure_count = 0');
    expect(sqlUrl).toContain('last_error = NULL');

    // Простое переименование или выключение НЕ должно сбрасывать disabled_at.
    mocks.query.mockResolvedValueOnce({ rows: [{ ...recoveredRow, disabledAt: '2026-12-29T12:00:00.000Z', failureCount: 20 }] });
    await updateWebhook(ADMIN, 5, { name: 'Renamed' });
    const sqlName = String(mocks.query.mock.calls[2]?.[0]);
    expect(sqlName).not.toContain('disabled_at = NULL');
  });

  it('resetWebhookFailures очищает failure_count, disabled_at и last_error', async () => {
    mocks.query.mockResolvedValueOnce({ rowCount: 1, rows: [] });
    await resetWebhookFailures(5);
    const [sql, params] = mocks.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('failure_count = 0');
    expect(sql).toContain('disabled_at = NULL');
    expect(sql).toContain('last_error = NULL');
    expect(params).toEqual([5]);
  });

  it('POST /api/webhooks/:id/test сбрасывает авто-отключение только при успешной доставке', async () => {
    // 1. Успешный ping → resetWebhookFailures вызывается.
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 5, url: 'https://hooks.example.com/events', secret: 'whsec_1', events: ['*'] }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] });
    mocks.deliverWebhook.mockResolvedValueOnce(true);

    const okRes = await fetch(`${base}/api/webhooks/5/test`, { method: 'POST' });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ delivered: true });
    expect(mocks.query).toHaveBeenCalledTimes(2);
    expect(String(mocks.query.mock.calls[1]?.[0])).toContain('disabled_at = NULL');

    // 2. Неуспешный ping → resetWebhookFailures НЕ вызывается.
    vi.clearAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 5, url: 'https://hooks.example.com/events', secret: 'whsec_1', events: ['*'] }] });
    mocks.deliverWebhook.mockResolvedValueOnce(false);

    const failRes = await fetch(`${base}/api/webhooks/5/test`, { method: 'POST' });
    expect(failRes.status).toBe(200);
    expect(await failRes.json()).toEqual({ delivered: false });
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });

  it('PATCH /api/webhooks/:id с { active: true } перевключает авто-отключённый вебхук и возвращает очищенный WebhookInfo', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: 5,
        name: 'ERP Hook',
        url: 'https://hooks.example.com/events',
        secret: 'whsec_secret',
        events: ['*'],
        active: true,
        failureCount: 0,
        disabledAt: null,
        lastError: null,
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
      }],
    });

    const res = await fetch(`${base}/api/webhooks/5`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ active: true }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id: 5,
      active: true,
      failureCount: 0,
      disabledAt: null,
      lastError: null,
    });
  });
});
