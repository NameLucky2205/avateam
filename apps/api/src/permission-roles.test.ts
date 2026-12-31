import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { ZodError } from 'zod';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  txQuery: vi.fn(),
  auditPermissionChange: vi.fn(),
}));

vi.mock('./db.js', () => ({
  pool: { query: mocks.poolQuery },
  tx: async <T>(fn: (client: { query: typeof mocks.txQuery }) => Promise<T>): Promise<T> => fn({ query: mocks.txQuery }),
}));
vi.mock('./metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('./permission-context.js', () => ({
  auditPermissionChange: mocks.auditPermissionChange,
  hasPermissionRole: () => false,
}));

import { permissionRolesRouter } from './permission-roles.js';

describe('permissionRolesRouter: повторное сохранение роли без ошибки 400 из-за roleId (#769)', () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { userId: 1, accountId: 1, role: 'owner', login: 'owner', isStaff: true } as never;
    next();
  });
  app.use('/api', permissionRolesRouter);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof ZodError) { res.status(400).json({ error: 'validation', details: err.issues }); return; }
    const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 500;
    res.status(status).json({ error: err instanceof Error ? err.message : 'err' });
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
  });

  function mockSaveTx(): void {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: 5, name: 'Поддержка', kind: 'custom', active: true }] })
      .mockResolvedValueOnce({ rows: [{ id: 10 }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: 1 });
  }

  it('GET /api/permission-roles не включает служебное поле roleId внутрь role.rules', async () => {
    mocks.poolQuery
      .mockResolvedValueOnce({ rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ id: 5, name: 'Поддержка', kind: 'custom', active: true }] })
      .mockResolvedValueOnce({
        rows: [{
          roleId: 5,
          objectTypeId: 10,
          canView: true,
          canCreate: false,
          canEdit: true,
          canDelete: false,
          rowScope: 'team',
        }],
      });

    const res = await fetch(`${base}/api/permission-roles`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ id: number; rules: Array<Record<string, unknown>> }>;
    const rules = body[0]?.rules ?? [];
    expect(rules).toEqual([{
      objectTypeId: 10,
      canView: true,
      canCreate: false,
      canEdit: true,
      canDelete: false,
      rowScope: 'team',
    }]);
    expect('roleId' in (rules[0] ?? {})).toBe(false);
  });

  it('PUT /api/permission-roles/:id позволяет сохранить роль дважды, даже если в rules присутствует roleId', async () => {
    const payload = {
      name: 'Поддержка',
      active: true,
      rules: [{
        roleId: 5,
        objectTypeId: 10,
        canView: true,
        canCreate: true,
        canEdit: false,
        canDelete: false,
        rowScope: 'own',
      }],
    };

    mockSaveTx();
    const first = await fetch(`${base}/api/permission-roles/5`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(first.status).toBe(200);
    await expect(first.json()).resolves.toEqual({ ok: true });

    mockSaveTx();
    const second = await fetch(`${base}/api/permission-roles/5`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...payload, name: 'Поддержка v2', active: false }),
    });
    expect(second.status).toBe(200);
    await expect(second.json()).resolves.toEqual({ ok: true });

    const auditedAfter = mocks.auditPermissionChange.mock.calls[1]?.[3] as { rules: Array<Record<string, unknown>> };
    expect('roleId' in (auditedAfter.rules[0] ?? {})).toBe(false);
  });

  it('PUT /api/permission-roles/:id по-прежнему отклоняет произвольные неизвестные поля в правилах с 400', async () => {
    const res = await fetch(`${base}/api/permission-roles/5`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Поддержка',
        active: true,
        rules: [{
          objectTypeId: 10,
          canView: true,
          canCreate: false,
          canEdit: false,
          canDelete: false,
          rowScope: 'own',
          unexpected: true,
        }],
      }),
    });
    expect(res.status).toBe(400);
  });
});
