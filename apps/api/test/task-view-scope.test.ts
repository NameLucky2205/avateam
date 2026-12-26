import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../src/records.js';

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../src/db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../src/metamodel.js', () => ({ accountId: async () => 7 }));

import { resolveTaskViewScope, taskViewScopeSql } from '../src/task-view-scope.js';
import { recordCountsSchema, recordSearchSchema } from '@avateam/shared';

const owner: Viewer = { userId: 81, role: 'owner', isStaff: true };
const admin: Viewer = { ...owner, role: 'admin' };
const member: Viewer = { ...owner, role: 'member' };

beforeEach(() => mocks.query.mockReset());

describe('личный срез задач', () => {
  it('постановщик и наблюдатель фильтруются по текущему пользователю без расширения прав', async () => {
    const authored = await resolveTaskViewScope(member, { taskScope: 'created' });
    expect(authored).toEqual({ mode: 'created', userId: 81 });
    expect(taskViewScopeSql(authored, [7], true)).toBe('AND r.author_id = $2');
    const watching = await resolveTaskViewScope(member, { taskScope: 'watching' });
    expect(taskViewScopeSql(watching, [7], true)).toContain("task_executor.role = 'auditor'");
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('клиент не получает срезы постановщика и наблюдателя', async () => {
    for (const taskScope of ['created', 'watching'] as const) {
      await expect(resolveTaskViewScope({ ...member, isStaff: false }, { taskScope }))
        .rejects.toMatchObject({ status: 403 });
    }
  });
  for (const viewer of [owner, admin, member]) {
    it(`${viewer.role}: при открытии выбран текущий исполнитель без расширения прав`, async () => {
      const scope = await resolveTaskViewScope(viewer);
      expect(scope).toEqual({ mode: 'mine', userId: 81 });
      const params: unknown[] = [7];
      const sql = taskViewScopeSql(scope, params, true);
      expect(params).toEqual([7, 81]);
      expect(sql).toContain("task_executor.role = 'assignee'");
      expect(sql).toContain('task_executor.record_id = r.id');
      expect(sql).toContain('task_executor.user_id = $2');
      expect(sql).not.toMatch(/author_id|team_members|project_id/);
      expect(mocks.query).not.toHaveBeenCalled();
    });
  }

  for (const viewer of [owner, admin]) {
    it(`${viewer.role}: явные все задачи снимают только фильтр исполнения`, async () => {
      const scope = await resolveTaskViewScope(viewer, { taskScope: 'all' });
      const params: unknown[] = [7, 81];
      expect(taskViewScopeSql(scope, params)).toBe('');
      expect(params).toEqual([7, 81]);
    });
  }

  it('member: срез конкретного сотрудника отклоняется до чтения сотрудника', async () => {
    await expect(resolveTaskViewScope(member, { taskScope: 'user', taskUserId: 82 }))
      .rejects.toMatchObject({ status: 403 });
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('member: «все задачи» снимают только фильтр исполнения — права на записи остаются (жучки №76, №78)', async () => {
    const scope = await resolveTaskViewScope(member, { taskScope: 'all' });
    expect(scope).toEqual({ mode: 'all', userId: null });
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('клиенту «все задачи» не положены', async () => {
    await expect(resolveTaskViewScope({ ...member, isStaff: false }, { taskScope: 'all' }))
      .rejects.toMatchObject({ status: 403 });
  });

  it('выбранный исполнитель проверяется в том же аккаунте и среди сотрудников', async () => {
    mocks.query.mockResolvedValue({ rows: [{ id: 82 }] });
    const scope = await resolveTaskViewScope(owner, { taskScope: 'user', taskUserId: 82 });
    const [sql, params] = mocks.query.mock.calls[0]!;
    expect(sql).toContain('account_id = $1');
    expect(sql).toContain('is_staff = true');
    expect(params).toEqual([7, 82]);
    const bindings: unknown[] = [7];
    expect(taskViewScopeSql(scope, bindings, true)).toContain('task_executor.user_id = $2');
    expect(bindings).toEqual([7, 82]);
  });

  it('несуществующий, удалённый или чужой сотрудник не расширяет выдачу', async () => {
    mocks.query.mockResolvedValue({ rows: [] });
    await expect(resolveTaskViewScope(owner, { taskScope: 'user', taskUserId: 999 }))
      .rejects.toMatchObject({ status: 404 });
  });

  for (const taskUserId of [undefined, 0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
    it(`некорректный выбранный исполнитель ${String(taskUserId)} отклоняется`, async () => {
      await expect(resolveTaskViewScope(owner, { taskScope: 'user', taskUserId }))
        .rejects.toMatchObject({ status: 400 });
      expect(mocks.query).not.toHaveBeenCalled();
    });
  }

  it('id без режима сотрудника не переключает личный срез', async () => {
    await expect(resolveTaskViewScope(owner, { taskUserId: 82 })).rejects.toMatchObject({ status: 400 });
    await expect(resolveTaskViewScope(owner, { taskScope: 'all', taskUserId: 82 })).rejects.toMatchObject({ status: 400 });
  });

  it('смешанная коллекция оставляет сделки и договоры доступными по прежним правам', () => {
    const sql = taskViewScopeSql({ mode: 'mine', userId: 81 }, [], false);
    expect(sql).toContain("task_type.key = 'task'");
    expect(sql).toContain('task_type.account_id = r.account_id');
    expect(sql).toMatch(/NOT EXISTS[\s\S]+OR EXISTS/);
  });

  it('контракт поиска и счётчиков сохраняет одинаковый персональный срез', () => {
    const scope = { taskScope: 'user', taskUserId: 82 };
    expect(recordSearchSchema.parse(scope)).toEqual(scope);
    expect(recordCountsSchema.parse({ ...scope, buckets: {} })).toEqual({ ...scope, buckets: {} });
    expect(recordSearchSchema.safeParse({ taskScope: 'team' }).success).toBe(false);
    expect(recordCountsSchema.safeParse({ taskScope: 'user', taskUserId: '82', buckets: {} }).success).toBe(false);
  });
});
