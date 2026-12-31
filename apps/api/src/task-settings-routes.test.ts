import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { ZodError } from 'zod';
import { jsonBody } from './security/json-body.js';

const mocks = vi.hoisted(() => ({
  getObjectTypeByKey: vi.fn(),
  getRecord: vi.fn(),
  saveCompletionPolicy: vi.fn(),
  loadCompletionPolicies: vi.fn(),
}));

vi.mock('./db.js', () => ({
  pool: { query: vi.fn() },
  runWithAccount: async (_acc: number, fn: () => unknown) => fn(),
}));
vi.mock('./permission-context.js', () => ({
  hasPermissionRole: () => false,
  runWithActorPermissions: async (_userId: number, fn: () => unknown) => fn(),
}));
vi.mock('./metamodel.js', () => ({
  accountId: async () => 1,
  getObjectTypeByKey: mocks.getObjectTypeByKey,
}));
vi.mock('./records.js', () => ({ getRecord: mocks.getRecord }));
vi.mock('./task-completion-policy.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./task-completion-policy.js')>();
  return {
    ...actual,
    loadCompletionPolicies: mocks.loadCompletionPolicies,
    saveCompletionPolicy: mocks.saveCompletionPolicy,
  };
});
vi.mock('./task-templates.js', () => ({
  applyTaskTemplate: vi.fn(),
  deleteTaskTemplate: vi.fn(),
  listTaskTemplates: vi.fn(),
  saveTaskTemplate: vi.fn(),
}));
vi.mock('./dev/cumulative-flow.js', () => ({ cumulativeFlow: vi.fn() }));
vi.mock('./dev/boards.js', () => ({ assertBoardManage: vi.fn() }));
vi.mock('./dev/status-reconcile.js', () => ({
  applyStatusReconciliation: vi.fn(),
  previewStatusReconciliation: vi.fn(),
  rollbackStatusReconciliation: vi.fn(),
}));
vi.mock('./routes/board-stale-routes.js', async () => ({
  boardStaleRouter: (await import('express')).Router(),
}));

import { taskSettingsRouter } from './task-settings-routes.js';

describe('taskSettingsRouter: сброс правила завершения к наследуемому (#768)', () => {
  const app = express();
  app.use(jsonBody({ limit: 5 * 1024 * 1024 }));
  app.use((req, _res, next) => {
    req.auth = { userId: 1, accountId: 1, role: 'admin', login: 'admin', isStaff: true } as never;
    next();
  });
  app.use('/api', taskSettingsRouter);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof ZodError) { res.status(400).json({ error: 'validation' }); return; }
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
    mocks.getObjectTypeByKey.mockResolvedValue({ id: 1, key: 'task' });
    mocks.getRecord.mockResolvedValue({ id: 42, objectTypeKey: 'project' });
    mocks.saveCompletionPolicy.mockResolvedValue({ types: {}, projects: {} });
  });

  it('DELETE с пустым телом и Content-Type: application/json сбрасывает правило типа к наследуемому (200)', async () => {
    const res = await fetch(`${base}/api/tasks/completion-policies/types/task`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ types: {}, projects: {} });
    expect(mocks.saveCompletionPolicy).toHaveBeenCalledWith(1, 'types', 'task', null);
  });

  it('DELETE без тела сбрасывает правило проекта к наследуемому (200)', async () => {
    const res = await fetch(`${base}/api/tasks/completion-policies/projects/42`, {
      method: 'DELETE',
    });
    expect(res.status).toBe(200);
    expect(mocks.saveCompletionPolicy).toHaveBeenCalledWith(1, 'projects', '42', null);
  });

  it('PUT с пустым телом (без тела) сбрасывает правило к наследуемому без HTTP 400', async () => {
    const res = await fetch(`${base}/api/tasks/completion-policies/types/task`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(res.status).toBe(200);
    expect(mocks.saveCompletionPolicy).toHaveBeenCalledWith(1, 'types', 'task', null);
  });

  it('PUT с { policy: null } сбрасывает правило к наследуемому без HTTP 400', async () => {
    const res = await fetch(`${base}/api/tasks/completion-policies/projects/42`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ policy: null }),
    });
    expect(res.status).toBe(200);
    expect(mocks.saveCompletionPolicy).toHaveBeenCalledWith(1, 'projects', '42', null);
  });

  it('PUT сохраняет валидное правило и отклоняет некорректный payload с 400', async () => {
    const ok = await fetch(`${base}/api/tasks/completion-policies/types/task`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ children: 'block', checklist: 'block' }),
    });
    expect(ok.status).toBe(200);
    expect(mocks.saveCompletionPolicy).toHaveBeenCalledWith(1, 'types', 'task', { children: 'block', checklist: 'block' });

    const bad = await fetch(`${base}/api/tasks/completion-policies/types/task`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ children: 'invalid', checklist: 'allow' }),
    });
    expect(bad.status).toBe(400);
  });
});
