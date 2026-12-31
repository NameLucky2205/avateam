import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type NextFunction, type Request, type Response } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReportConfig } from '../reports.js';

const dbState = vi.hoisted(() => ({
  query: vi.fn(),
  hiddenFields: new Set<string>(['margin']),
  currentAccount: null as number | null,
}));

vi.mock('../db.js', () => ({
  pool: { query: dbState.query },
  bypassQuery: vi.fn(),
  tx: vi.fn(),
  currentAccountId: () => dbState.currentAccount,
  runWithAccount: <T>(acc: number, fn: () => T): T => {
    const prev = dbState.currentAccount;
    dbState.currentAccount = acc;
    try {
      const res = fn();
      if (res instanceof Promise) return res.finally(() => { dbState.currentAccount = prev; }) as T;
      dbState.currentAccount = prev;
      return res;
    } catch (err) {
      dbState.currentAccount = prev;
      throw err;
    }
  },
}));
vi.mock('../metamodel.js', () => ({
  accountId: async () => dbState.currentAccount ?? 1,
  accountTimezone: async () => 'UTC',
  getObjectTypeByKey: async () => null,
}));
vi.mock('../permissions.js', () => ({
  hiddenFieldKeys: async (_scope: string | null) => dbState.hiddenFields,
  assertFieldsViewable: async () => {},
  can: async () => true,
  viewableObjectTypeIds: async () => [1],
}));
vi.mock('../records.js', () => ({ recordReadScopeSql: () => '' }));
vi.mock('../security/rate-limit.js', () => ({
  makeLimiter: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));
vi.mock('../views.js', () => ({}));
vi.mock('../overview.js', () => ({}));
vi.mock('../email/model.js', () => ({ sendMessage: vi.fn() }));

import { runWithAccount } from '../db.js';
import { runWithActorPermissions } from '../permission-context.js';
import { reportsRouter } from '../routes/reports-routes.js';
import { listReports } from '../reports.js';

const BOB = { userId: 20, role: 'member' as const };
const ALICE = { userId: 10, role: 'member' as const };

const CFG_SHARED: ReportConfig = {
  objectTypeKey: 'deal',
  dimension: { kind: 'status' },
  metric: { kind: 'count' },
  chartType: 'bar',
};
const CFG_PRIVATE: ReportConfig = {
  objectTypeKey: 'deal',
  dimension: { kind: 'status' },
  metric: { kind: 'count' },
  chartType: 'bar',
};
const CFG_HIDDEN: ReportConfig = {
  objectTypeKey: 'deal',
  dimension: { kind: 'field', fieldKey: 'margin' },
  metric: { kind: 'sum', fieldKey: 'margin' },
  chartType: 'bar',
};

interface MockBoard {
  id: number;
  name: string;
  createdBy: number;
  createdAt: string;
}
interface MockItem {
  id: number;
  dashboardId: number;
  reportId: number;
  reportName: string;
  config: ReportConfig;
  position: number;
  width: number;
  reportShared: boolean;
  reportCreatedBy: number;
}

const BOARDS: MockBoard[] = [
  { id: 1, name: 'Смешанный (приватный)', createdBy: BOB.userId, createdAt: '2026-12-01T00:00:00Z' },
  { id: 2, name: 'Смешанный (скрытое поле)', createdBy: BOB.userId, createdAt: '2026-12-02T00:00:00Z' },
  { id: 3, name: 'Чистый дашборд Боба', createdBy: BOB.userId, createdAt: '2026-12-03T00:00:00Z' },
];

const ITEMS: MockItem[] = [
  // Board 1: owned by Bob, has 1 shared card + 1 Alice's private card (shared=false)
  { id: 101, dashboardId: 1, reportId: 50, reportName: 'Общий', config: CFG_SHARED, position: 0, width: 1, reportShared: true, reportCreatedBy: BOB.userId },
  { id: 102, dashboardId: 1, reportId: 51, reportName: 'Секретный Алисы', config: CFG_PRIVATE, position: 1, width: 1, reportShared: false, reportCreatedBy: ALICE.userId },
  // Board 2: owned by Bob, has 1 shared card + 1 shared card with hidden field `margin`
  { id: 201, dashboardId: 2, reportId: 50, reportName: 'Общий', config: CFG_SHARED, position: 0, width: 1, reportShared: true, reportCreatedBy: BOB.userId },
  { id: 202, dashboardId: 2, reportId: 60, reportName: 'Маржа', config: CFG_HIDDEN, position: 1, width: 1, reportShared: true, reportCreatedBy: 1 },
  // Board 3: owned by Bob, only visible shared card
  { id: 301, dashboardId: 3, reportId: 50, reportName: 'Общий', config: CFG_SHARED, position: 0, width: 1, reportShared: true, reportCreatedBy: BOB.userId },
];

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  // Симулируем реальный HTTP-конвейер: runWithAccount + runWithActorPermissions для member Bob.
  app.use((req, _res, next) => {
    req.auth = {
      sessionId: 1,
      accountId: 1,
      userId: BOB.userId,
      login: 'bob',
      name: 'Bob',
      role: BOB.role,
      isStaff: true,
    };
    runWithAccount(1, () => {
      void runWithActorPermissions(BOB.userId, async () => {
        await new Promise<void>((resolve) => {
          _res.on('finish', resolve);
          _res.on('close', resolve);
          next();
        });
      }).catch(next);
    });
  });
  app.use('/api', reportsRouter);
  app.use((err: { status?: number; message?: string }, _req: Request, res: Response, _next: NextFunction) => {
    res.status(err.status ?? 500).json({ error: err.message });
  });
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  vi.clearAllMocks();
  dbState.query.mockImplementation(async (sql: string, params?: unknown[]) => {
    if (sql.startsWith('UPDATE dashboards SET name')) return { rows: [], rowCount: 1 };
    if (sql.startsWith('DELETE FROM dashboards')) return { rows: [], rowCount: 1 };
    if (sql.includes('u.permission_role_id')) {
      return { rows: [{ roleId: null, active: null, status: 'active' }] };
    }
    if (sql.includes('SELECT role FROM users')) {
      return { rows: [{ role: 'member' }] };
    }
    if (sql.includes('FROM dashboards d')) {
      const actorId = Number(params?.[1] ?? -1);
      return {
        rows: BOARDS.map((b) => ({
          ...b,
          hasPrivateHidden: ITEMS.some(
            (it) => it.dashboardId === b.id && !it.reportShared && it.reportCreatedBy !== actorId,
          ),
        })),
      };
    }
    if (sql.includes('FROM dashboard_items i') && sql.includes('i.dashboard_id = $1')) {
      const dashId = Number(params?.[0]);
      return { rows: ITEMS.filter((it) => it.dashboardId === dashId) };
    }
    if (sql.includes('FROM dashboard_items i')) {
      // Симулируем реальный Postgres WHERE (r.shared IS NOT FALSE OR r.created_by = $2)
      const actorId = Number(params?.[1] ?? -1);
      return {
        rows: ITEMS.filter((it) => it.reportShared || it.reportCreatedBy === actorId),
      };
    }
    if (sql.includes('SELECT created_by AS "createdBy" FROM dashboards')) {
      const dashId = Number(params?.[0]);
      const found = BOARDS.find((b) => b.id === dashId);
      return { rows: found ? [{ createdBy: found.createdBy }] : [] };
    }
    if (sql.includes('FROM reports WHERE account_id')) {
      return {
        rows: [
          { id: 50, name: 'Общий', config: CFG_SHARED, createdBy: BOB.userId, shared: true, createdAt: '2026-12-01' },
          { id: 51, name: 'Секретный Алисы', config: CFG_PRIVATE, createdBy: ALICE.userId, shared: false, createdAt: '2026-12-01' },
        ],
      };
    }
    return { rows: [], rowCount: 0 };
  });
});

describe('H2 — route-level RBAC для смешанных дашбордов внутри runWithActorPermissions', () => {
  it('смешанные дашборды (приватная карточка или скрытое поле) возвращают canDelete: false и блокируют PATCH/DELETE с 404 для member-владельца', async () => {
    const getRes = await fetch(`${baseUrl}/api/dashboards`);
    expect(getRes.status).toBe(200);
    const boards = await getRes.json() as Array<{ id: number; canDelete: boolean; items: Array<{ id: number }> }>;

    const byId = new Map(boards.map((b) => [b.id, b]));
    // Board 1 (private card from Alice): visible item 101 only, canDelete MUST be false!
    expect(byId.get(1)?.items.map((i) => i.id)).toEqual([101]);
    expect(byId.get(1)?.canDelete).toBe(false);

    // Board 2 (hidden-field card): visible item 201 only, canDelete MUST be false!
    expect(byId.get(2)?.items.map((i) => i.id)).toEqual([201]);
    expect(byId.get(2)?.canDelete).toBe(false);

    // Board 3 (clean owned board): canDelete is true
    expect(byId.get(3)?.items.map((i) => i.id)).toEqual([301]);
    expect(byId.get(3)?.canDelete).toBe(true);

    // PATCH and DELETE on both mixed boards MUST return 404 (not 200 and not 409!)
    for (const mixedId of [1, 2]) {
      const patchRes = await fetch(`${baseUrl}/api/dashboards/${mixedId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Переименованный' }),
      });
      expect(patchRes.status).toBe(404);

      const delRes = await fetch(`${baseUrl}/api/dashboards/${mixedId}`, { method: 'DELETE' });
      expect(delRes.status).toBe(404);
    }

    // Ни один UPDATE/DELETE не должен был дойти до БД для смешанных дашбордов
    const mutatingCalls = dbState.query.mock.calls.filter(
      ([sql]) => String(sql).startsWith('UPDATE dashboards') || String(sql).startsWith('DELETE FROM dashboards'),
    );
    expect(mutatingCalls).toHaveLength(0);

    // На чистом собственном дашборде PATCH и DELETE проходят (200)
    const cleanPatch = await fetch(`${baseUrl}/api/dashboards/3`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Обновлённый чистый' }),
    });
    expect(cleanPatch.status).toBe(200);

    const cleanDel = await fetch(`${baseUrl}/api/dashboards/3`, { method: 'DELETE' });
    expect(cleanDel.status).toBe(200);
  });

  it('listReports("member") без viewerId закрывается fail-closed и скрывает личные (shared=false) отчёты', async () => {
    const reports = await runWithAccount(1, () => listReports('member'));
    expect(reports.map((r) => r.id)).toEqual([50]);
    expect(JSON.stringify(reports)).not.toContain('Секретный Алисы');

    // Автор личного отчёта при явном viewerId его видит
    const forAlice = await runWithAccount(1, () => listReports('member', undefined, ALICE.userId));
    expect(forAlice.map((r) => r.id)).toEqual([50, 51]);
  });
});
