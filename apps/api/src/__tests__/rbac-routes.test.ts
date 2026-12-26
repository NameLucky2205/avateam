import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { workflowsRouter } from '../workflows/routes.js';
import { currentAccountId, runWithAccount } from '../db.js';
import { runWithPermissionRole } from '../permission-context.js';

const authDb = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../db.js', async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks');
  const tenant = new AsyncLocalStorage<number>();
  return {
    pool: { query: authDb.query },
    currentAccountId: () => tenant.getStore() ?? null,
    runWithAccount: <T>(accountId: number, fn: () => T): T => tenant.run(accountId, fn),
  };
});

beforeEach(() => {
  authDb.query.mockReset();
  authDb.query.mockImplementation(async (sql: string, params: number[]) => {
    expect(currentAccountId()).toBe(7);
    expect(params[0]).toBe(7);
    if (sql.includes('u.permission_role_id')) return { rows: [{ roleId: params[1] === 2 ? 9 : null, active: true, status: 'active' }] };
    if (sql.includes('FROM permission_role_rules') || sql.includes('FROM workflows')) return { rows: [] };
    throw new Error('Unexpected workflow authorization fixture query');
  });
});

/**
 * Автоматизации — только владельцу и администратору (найдено диагностикой
 * на боевом 08.09). Прогон исполняет шаги: меняет статусы, пишет комментарии,
 * дёргает http_request, отвечает в каналы. Рядовой сотрудник запускал чужой
 * сценарий (runId 345), а список автоматизаций служил ему разведкой.
 *
 * Второе требование теста — гейт не должен резать чужие маршруты: роутер
 * смонтирован под '/api', и middleware без пути обрывал бы всё, что ниже
 * (ровно так уже ломался раздел «Финансы»).
 */
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const userId = req.headers['x-test-profile'] === 'restricted' ? 2 : 1;
  req.auth = { userId, accountId: 7, role: String(req.headers['x-test-role'] ?? 'member'), login: 't', isStaff: true } as never;
  // Как в requireAuth: реальный permission-context внутри tenant, без
  // зависимости от существования случайного пользователя #1 в CI.
  void runWithAccount(7, () => runWithPermissionRole(userId, () => next()).catch(next));
});
app.use('/api', workflowsRouter);
app.get('/api/records', (_req, res) => { res.json({ ok: true }); });
app.use((err: { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(err.status ?? 500).json({ error: 'Запрос отклонён' });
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

const as = (role: string, path: string, init: RequestInit = {}) =>
  fetch(`${base}${path}`, { ...init, headers: { 'content-type': 'application/json', 'x-test-role': role, ...(init.headers ?? {}) } });

describe('доступ к автоматизациям', () => {
  it('рядовой сотрудник не запускает автоматизацию', async () => {
    const r = await as('member', '/api/workflows/1/run', { method: 'POST', body: '{}' });
    expect(r.status).toBe(403);
  });

  it('рядовой сотрудник не видит список автоматизаций и историю прогонов', async () => {
    expect((await as('member', '/api/workflows')).status).toBe(403);
    expect((await as('member', '/api/workflows/1')).status).toBe(403);
    expect((await as('member', '/api/workflows/1/runs')).status).toBe(403);
  });

  it('администратор и владелец проходят настоящий гейт и читают список своего tenant', async () => {
    for (const role of ['admin', 'owner']) {
      const r = await as(role, '/api/workflows');
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual([]);
    }
  });

  it('администратор с дополнительным ограничением не читает и не запускает автоматизации', async () => {
    const headers = { 'x-test-profile': 'restricted' };
    expect((await as('admin', '/api/workflows', { headers })).status).toBe(403);
    expect((await as('admin', '/api/workflows/1/run', { headers, method: 'POST', body: '{}' })).status).toBe(403);
    expect(authDb.query.mock.calls.some(([sql]) => String(sql).includes('FROM workflows'))).toBe(false);
  });

  it('гейт не трогает чужие маршруты, смонтированные ниже', async () => {
    const r = await as('member', '/api/records');
    expect(r.status).toBe(200);
  });
});
