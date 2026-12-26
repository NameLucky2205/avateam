import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';

const mocks = vi.hoisted(() => ({ query: vi.fn(), getRecord: vi.fn(), addComment: vi.fn(), createRecord: vi.fn(), setStatus: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query: mocks.query }, currentAccountId: () => 1, tx: vi.fn() }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../records.js', () => ({ getRecord: mocks.getRecord, addComment: mocks.addComment, createRecord: mocks.createRecord, setStatus: mocks.setStatus }));
vi.mock('../ai/agents.js', () => ({ runAiAgent: vi.fn() }));
import { runWithPermissionRole } from '../permission-context.js';
import { createWorkflow, deleteWorkflow, getWorkflow, listRuns, listWorkflows, updateWorkflow, type Workflow } from './model.js';
import { executeWorkflow } from './engine.js';
import { workflowsRouter } from './routes.js';

const viewer = { userId: 1, role: 'admin' as const, isStaff: true };
const workflow: Workflow = { id: 5, name: 'Проверка', trigger: { type: 'manual' },
  steps: [{ id: 'comment', type: 'add_comment', config: { text: '{{title}}' } }],
  active: true, createdAt: '2026-10-29T00:00:00Z', createdBy: 2 };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getRecord.mockResolvedValue(null);
  mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('u.permission_role_id')) return { rows: [{ roleId: params[1] === 1 ? 4 : null, active: true, status: 'active' }] };
    if (sql.includes('FROM permission_role_rules')) return { rows: [] };
    if (sql.includes('SELECT role,is_staff')) return { rows: [{ role: 'admin', isStaff: true }] };
    if (sql.includes('SELECT r.id, r.title, r.data')) return { rows: [{ id: 9, title: 'Системная запись', data: {}, statusKey: 'new' }] };
    if (sql.includes('SELECT author_id')) return { rows: [{ authorId: 2 }] };
    if (sql.includes('UPDATE workflow_runs')) return { rows: [], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
});

describe('автоматизации и дополнительная роль', () => {
  it('запрещает чтение и изменение конфигурации ограниченному администратору при прямом вызове модели', async () => {
    for (const operation of [() => listWorkflows(viewer), () => getWorkflow(viewer, 5),
      () => listRuns(viewer, 5), () => createWorkflow(viewer, { name: 'x', trigger: { type: 'manual' } }),
      () => updateWorkflow(viewer, 5, { name: 'x' }), () => deleteWorkflow(viewer, 5)]) {
      await expect(operation()).rejects.toMatchObject({ status: 403 });
    }
    expect(mocks.query.mock.calls.some(([sql]) => /(?:FROM|INTO|UPDATE|DELETE FROM) workflows\b/.test(String(sql)))).toBe(false);
  });

  it('защищает свой HTTP-префикс и пропускает остальные маршруты', async () => {
    const dispatch = (path: string): Promise<number> => new Promise((resolve, reject) => {
      const req = { method: 'GET', url: path, originalUrl: '/api' + path, headers: {}, auth: viewer } as unknown as Request;
      let status = 200;
      const res = { status: (value: number) => { status = value; return res; }, json: () => resolve(status) } as unknown as Response;
      workflowsRouter(req, res, error => error ? reject(error) : resolve(200));
    });
    await runWithPermissionRole(1, async () => {
      expect(await dispatch('/workflows')).toBe(403);
      expect(await dispatch('/ping')).toBe(200);
    });
  });

  it('не читает сырой снимок и не исполняет шаги для недоступной записи ручного запуска', async () => {
    const result = await executeWorkflow(workflow, { accountId: 1, actorId: 2, recordId: 9, triggerEvent: {} }, 44);
    expect(result).toMatchObject({ status: 'failed', error: 'Запись не найдена', steps: [] });
    expect(mocks.getRecord).toHaveBeenCalledWith(9, { userId: 2, role: 'admin', isStaff: true });
    expect(mocks.addComment).not.toHaveBeenCalled();
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes('SELECT r.id, r.title, r.data'))).toBe(false);
  });

  it('сохраняет внутренний системный запуск без пользовательского актора', async () => {
    const result = await executeWorkflow(workflow, { accountId: 1, actorId: null, recordId: 9, triggerEvent: {} }, 44);
    expect(result.status).toBe('success');
    expect(mocks.getRecord).not.toHaveBeenCalled();
    expect(mocks.addComment).toHaveBeenCalledWith(9, 'Системная запись', 2);
  });
});
