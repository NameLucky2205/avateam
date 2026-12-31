import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  recordReadScopeSql: vi.fn(),
  recordVisibleTo: vi.fn(),
  withRecordActor: vi.fn((_actorId: number | null | undefined, fn: () => unknown) => fn()),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  runWithAccount: async (_acc: number, fn: () => unknown) => fn(),
}));

vi.mock('../metamodel.js', () => ({
  accountId: async () => 1,
}));

vi.mock('../records.js', () => ({
  recordReadScopeSql: mocks.recordReadScopeSql,
  recordVisibleTo: mocks.recordVisibleTo,
}));

vi.mock('../records/scope.js', () => ({
  withRecordActor: mocks.withRecordActor,
}));

vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: <T>(_userId: number, fn: () => T): T => fn(),
  hasPermissionRole: () => false,
}));

import {
  bindingsRouter,
  createBinding,
  isRecordBindingSenderAllowed,
  listBindings,
  normalizeAddress,
  resolveBinding,
  resolveBindingDecision,
} from './bindings.js';

const MEMBER: Viewer = { userId: 42, role: 'member', isStaff: true };
const ADMIN: Viewer = { userId: 7, role: 'admin', isStaff: true };

async function withServer(
  auth: { userId: number; accountId: number; role: 'owner' | 'admin' | 'member'; login: string; isStaff: boolean } | null,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (auth) req.auth = auth as never;
    next();
  });
  app.use('/api', bindingsRouter);
  app.use((err: { status?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.status ?? 500).json({ error: err.message ?? 'error' });
  });

  let srv!: Server;
  await new Promise<void>((resolve) => { srv = app.listen(0, '127.0.0.1', resolve); });
  const addr = srv.address();
  const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  try {
    await fn(base);
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.recordVisibleTo.mockResolvedValue(true);
  mocks.recordReadScopeSql.mockImplementation((viewer: Viewer, params: unknown[]) => {
    params.push(viewer.userId);
    return `AND EXISTS (SELECT 1 FROM test_record_rbac WHERE uid = $${params.length})`;
  });
  mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });
});

describe('#637 email bindings access scope and deleted record filtering', () => {
  it('listBindings(viewer) runs in withRecordActor, enforces recordReadScopeSql and r.deleted_at IS NULL via INNER JOIN', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: 11,
        targetType: 'record',
        targetId: 200,
        targetTitle: 'Видимая задача',
        address: 'visible@example.com',
        config: { allowedSenders: ['client@example.com'] },
        isActive: true,
      }],
      rowCount: 1,
    });

    const items = await listBindings(MEMBER);

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: 11,
      targetId: 200,
      targetTitle: 'Видимая задача',
      address: 'visible@example.com',
    });
    expect(mocks.withRecordActor).toHaveBeenCalledWith(42, expect.any(Function));
    expect(mocks.recordReadScopeSql).toHaveBeenCalledWith(MEMBER, expect.any(Array));

    const [sql, params] = mocks.query.mock.calls[0] as [string, unknown[]];
    expect(sql).not.toMatch(/\bLEFT\s+JOIN\s+records\b/i);
    expect(sql).toMatch(/\bJOIN\s+records\s+r\b/i);
    expect(sql).toContain('r.deleted_at IS NULL');
    expect(sql).toContain('b.account_id=$1');
    expect(sql).toContain('test_record_rbac WHERE uid = $2');
    expect(params).toEqual([1, 42]);
  });

  it('GET /api/email-bindings passes viewerOf(req) to listBindings and never leaks inaccessible or deleted bindings', async () => {
    // Only binding for accessible record #200 passes DB scope; secret/deleted records are omitted.
    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: 12,
        targetType: 'task',
        targetId: 200,
        targetTitle: 'Открытая задача',
        address: 'open@example.com',
        config: { createCommentsFromBody: true },
        isActive: true,
      }],
      rowCount: 1,
    });

    await withServer(
      { userId: 42, accountId: 1, role: 'member', login: 'alice', isStaff: true },
      async (base) => {
        const res = await fetch(`${base}/api/email-bindings`);
        expect(res.status).toBe(200);
        const body = await res.json() as Array<{ targetTitle: string; address: string }>;
        expect(body).toEqual([{
          id: 12,
          targetType: 'task',
          targetId: 200,
          targetTitle: 'Открытая задача',
          address: 'open@example.com',
          config: { createCommentsFromBody: true },
          isActive: true,
        }]);
      },
    );

    expect(mocks.withRecordActor).toHaveBeenCalledWith(42, expect.any(Function));
    expect(mocks.recordReadScopeSql).toHaveBeenCalledWith(
      { userId: 42, role: 'member', isStaff: true },
      expect.any(Array),
    );
  });

  it('GET /api/email-bindings scopes admin requests too (private projects / object permissions)', async () => {
    await withServer(
      { userId: ADMIN.userId, accountId: 1, role: 'admin', login: 'boss', isStaff: true },
      async (base) => {
        const res = await fetch(`${base}/api/email-bindings`);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual([]);
      },
    );

    expect(mocks.withRecordActor).toHaveBeenCalledWith(7, expect.any(Function));
    expect(mocks.recordReadScopeSql).toHaveBeenCalledWith(ADMIN, expect.any(Array));
  });

  it('GET /api/email-bindings returns 401 when session is absent', async () => {
    await withServer(null, async (base) => {
      const res = await fetch(`${base}/api/email-bindings`);
      expect(res.status).toBe(401);
    });
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('listBindings() without viewer still excludes deleted records via JOIN records r AND r.deleted_at IS NULL', async () => {
    await listBindings();

    expect(mocks.withRecordActor).not.toHaveBeenCalled();
    expect(mocks.recordReadScopeSql).not.toHaveBeenCalled();
    const [sql, params] = mocks.query.mock.calls[0] as [string, unknown[]];
    expect(sql).not.toMatch(/\bLEFT\s+JOIN\s+records\b/i);
    expect(sql).toContain('r.deleted_at IS NULL');
    expect(params).toEqual([1]);
  });

  it('createBinding and resolveBinding reject soft-deleted target records via deleted_at IS NULL', async () => {
    // createBinding checks target record existence with deleted_at IS NULL
    mocks.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(createBinding({
      targetType: 'record',
      targetId: 999,
      address: 'deleted@example.com',
    })).rejects.toMatchObject({ status: 404 });
    expect(String(mocks.query.mock.calls[0]?.[0])).toContain('deleted_at IS NULL');

    mocks.query.mockReset();
    // resolveBinding finds active binding row, then checks target record with deleted_at IS NULL
    mocks.query
      .mockResolvedValueOnce({
        rows: [{ id: 5, targetType: 'task', targetId: 999, config: {} }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });

    await expect(resolveBinding('deleted@example.com', 'sender@example.com')).resolves.toBeNull();
    expect(String(mocks.query.mock.calls[1]?.[0])).toContain('r.deleted_at IS NULL');
  });

  it('resolveBindingDecision distinguishes rejected whitelist sender from missing binding (#638)', async () => {
    mocks.query.mockReset();
    // Active binding with allowedSenders + live target record
    mocks.query
      .mockResolvedValueOnce({
        rows: [{ id: 12, targetType: 'record', targetId: 500, config: { allowedSenders: ['allowed@example.com'], createCommentsFromBody: true } }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [{ id: 500 }], rowCount: 1 });

    await expect(resolveBindingDecision('qa-test@example.com', 'other@example.com')).resolves.toEqual({
      status: 'rejected',
      bindingId: 12,
      address: 'qa-test@example.com',
    });

    // Authorized sender matches with config
    mocks.query.mockReset();
    mocks.query
      .mockResolvedValueOnce({
        rows: [{ id: 12, targetType: 'record', targetId: 500, config: { allowedSenders: ['allowed@example.com'], createCommentsFromBody: true } }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [{ id: 500 }], rowCount: 1 });

    await expect(resolveBindingDecision('qa-test@example.com', 'ALLOWED@example.com')).resolves.toEqual({
      status: 'matched',
      binding: {
        bindingId: 12,
        address: 'qa-test@example.com',
        recordId: 500,
        asComment: true,
      },
    });

    // Missing binding returns status: 'none'
    mocks.query.mockReset();
    mocks.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(resolveBindingDecision('unbound@example.com', 'other@example.com')).resolves.toEqual({
      status: 'none',
    });
  });

  it('GET /api/email-bindings rejects external non-staff users with 403 and POST rejects invisible target records with 404', async () => {
    await withServer(
      { userId: 99, accountId: 1, role: 'member', login: 'client', isStaff: false },
      async (base) => {
        const res = await fetch(`${base}/api/email-bindings`);
        expect(res.status).toBe(403);
      },
    );

    mocks.query.mockResolvedValueOnce({ rows: [{ id: 777 }], rowCount: 1 });
    mocks.recordVisibleTo.mockResolvedValueOnce(false);
    await withServer(
      { userId: ADMIN.userId, accountId: 1, role: 'admin', login: 'boss', isStaff: true },
      async (base) => {
        const res = await fetch(`${base}/api/email-bindings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ targetType: 'record', targetId: 777, address: 'secret@example.com' }),
        });
        expect(res.status).toBe(404);
      },
    );
    expect(mocks.recordVisibleTo).toHaveBeenCalledWith(777, ADMIN);
  });

  it('normalizeAddress извлекает чистый адрес из RFC 5322 display name и угловых скобок (#638)', () => {
    expect(normalizeAddress('VIP <vip@corp.ru>')).toBe('vip@corp.ru');
    expect(normalizeAddress('"Boss <1>" <Boss@Corp.RU>')).toBe('boss@corp.ru');
    expect(normalizeAddress('  <VIP@Corp.RU>  ')).toBe('vip@corp.ru');
    expect(normalizeAddress('Name <>')).toBe('');
    expect(normalizeAddress('  PLAIN@Example.COM  ')).toBe('plain@example.com');
  });

  it('isRecordBindingSenderAllowed проверяет белые списки активных привязок записи (#638)', async () => {
    // Без привязок — разрешено
    mocks.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(isRecordBindingSenderAllowed(500, 'anyone@example.com')).resolves.toBe(true);

    // Привязка без allowedSenders — разрешено
    mocks.query.mockResolvedValueOnce({ rows: [{ config: { createCommentsFromBody: true } }], rowCount: 1 });
    await expect(isRecordBindingSenderAllowed(500, 'anyone@example.com')).resolves.toBe(true);

    // Активные привязки с allowedSenders: разрешаем только из списка (в т.ч. RFC 5322)
    mocks.query.mockResolvedValueOnce({
      rows: [
        { config: { allowedSenders: ['vip@corp.ru'] } },
        { config: { allowedSenders: ['partner@corp.ru'] } },
      ],
      rowCount: 2,
    });
    await expect(isRecordBindingSenderAllowed(500, 'VIP <VIP@CORP.RU>')).resolves.toBe(true);

    mocks.query.mockResolvedValueOnce({
      rows: [{ config: { allowedSenders: ['vip@corp.ru'] } }],
      rowCount: 1,
    });
    await expect(isRecordBindingSenderAllowed(500, 'outsider@evil.ru')).resolves.toBe(false);

    mocks.query.mockResolvedValueOnce({
      rows: [{ config: { allowedSenders: ['vip@corp.ru'] } }],
      rowCount: 1,
    });
    await expect(isRecordBindingSenderAllowed(500, '')).resolves.toBe(false);
  });
});
