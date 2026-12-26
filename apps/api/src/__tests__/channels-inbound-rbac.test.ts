import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { pool } from '../db.js';

/**
 * Ручной приём «от клиента» — только владельцу и администратору.
 *
 * Было: POST /api/inbound/:channel и /api/inbound/simulate были открыты любой
 * роли после входа. Рядовой сотрудник мог дописать сообщение «от клиента» в
 * чужое обращение — от имени любого контакта и в любом канале. Стало: только
 * owner и admin; симуляция на боевом выключена (404), а в разработке снова
 * достижима — раньше её перехватывал /inbound/:channel с «каналом simulate».
 */
vi.mock('../channels/inbound.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../channels/inbound.js')>()),
  ingestInbound: vi.fn(async () => ({ contactId: 1, recordId: 2, actionId: 3, created: true })),
}));
vi.mock('../channels/health.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../channels/health.js')>()),
  collectChannelHealth: vi.fn(async () => ({})),
}));

const { ingestInbound } = await import('../channels/inbound.js');
const { collectChannelHealth } = await import('../channels/health.js');
const { channelsRouter } = await import('../channels/routes.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.auth = {
    userId: 1,
    accountId: 1,
    role: String(req.headers['x-test-role'] ?? 'member'),
    login: 't',
    isStaff: req.headers['x-test-staff'] !== 'false',
  } as never;
  next();
});
app.use('/api', channelsRouter);
app.get('/api/records', (_req, res) => { res.json({ ok: true }); });
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(500).json({ error: err.message });
});

let server: Server;
let base = '';
beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const a = server.address();
      base = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
      resolve();
    });
  });
});
afterAll(async () => { await new Promise<void>((r) => { server.close(() => r()); }); });

const savedEnv = process.env.NODE_ENV;
beforeEach(() => {
  vi.mocked(ingestInbound).mockClear();
  vi.mocked(collectChannelHealth).mockClear();
  // requireRole reads the active user's additional-role profile before ingest.
  // Keep that real gate, with an explicit unrestricted-user fixture and no DB.
  vi.spyOn(pool, 'query').mockImplementation(async (sql, params) => {
    if (sql.includes('u.permission_role_id AS "roleId"')) {
      expect(params).toEqual([1, 1]);
      return { rows: [{ roleId: null, active: null, status: 'active' }], rowCount: 1 } as never;
    }
    throw new Error('Unexpected database query in inbound RBAC unit test');
  });
});
afterEach(() => { process.env.NODE_ENV = savedEnv; vi.restoreAllMocks(); });

const message = { externalId: 'chat-1', from: { name: 'Клиент' }, text: 'Здравствуйте' };
const post = (role: string, path: string, body: unknown) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-test-role': role },
    body: JSON.stringify(body),
  });

describe('ручной приём входящих', () => {
  it('рядовой сотрудник не дописывает сообщение «от клиента»', async () => {
    expect((await post('member', '/api/inbound/telegram', message)).status).toBe(403);
    expect((await post('member', '/api/inbound/simulate', { ...message, channel: 'max' })).status).toBe(403);
    expect(ingestInbound).not.toHaveBeenCalled();
  });

  it('владелец и администратор принимают сообщение вручную', async () => {
    for (const role of ['owner', 'admin']) {
      const response = await post(role, '/api/inbound/telegram', message);
      expect(response.status, await response.text()).toBe(201);
    }
    expect(ingestInbound).toHaveBeenCalledTimes(2);
  });

  it('дополнительная ограничивающая роль не разрешает администратору ручной приём', async () => {
    vi.mocked(pool.query)
      .mockResolvedValueOnce({ rows: [{ roleId: 17, active: true, status: 'active' }], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 0 } as never);
    expect((await post('admin', '/api/inbound/telegram', message)).status).toBe(403);
    expect(ingestInbound).not.toHaveBeenCalled();
  });

  it('симуляция в разработке достижима — её больше не перехватывает /inbound/:channel', async () => {
    const r = await post('admin', '/api/inbound/simulate', { ...message, channel: 'max' });
    expect(r.status, await r.text()).toBe(201);
    expect(vi.mocked(ingestInbound).mock.calls[0]?.[0]).toMatchObject({ channel: 'max', externalId: 'chat-1' });
  });

  it('на боевом симуляции нет: 404 любой роли, до приёма дело не доходит', async () => {
    process.env.NODE_ENV = 'production';
    for (const role of ['owner', 'admin', 'member']) {
      expect((await post(role, '/api/inbound/simulate', { ...message, channel: 'max' })).status).toBe(404);
    }
    expect(ingestInbound).not.toHaveBeenCalled();
  });

  it('гейт не трогает соседние маршруты под /api', async () => {
    const r = await fetch(`${base}/api/records`, { headers: { 'x-test-role': 'member' } });
    expect(r.status).toBe(200);
  });
});

describe('GET /api/channels/status — только для сотрудников (#298)', () => {
  it('не-сотрудник (клиент портала) получает 403 и здоровье каналов не запрашивается', async () => {
    const r = await fetch(`${base}/api/channels/status`, {
      headers: { 'x-test-role': 'member', 'x-test-staff': 'false' },
    });
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'Доступно сотрудникам' });
    expect(collectChannelHealth).not.toHaveBeenCalled();
  });

  it('сотрудник (даже рядовой member) получает 200 со статусами каналов', async () => {
    const r = await fetch(`${base}/api/channels/status`, {
      headers: { 'x-test-role': 'member', 'x-test-staff': 'true' },
    });
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(Array.isArray(body)).toBe(true);
    expect(body.length).toBeGreaterThan(0);
    expect(collectChannelHealth).toHaveBeenCalledTimes(1);
  });
});
