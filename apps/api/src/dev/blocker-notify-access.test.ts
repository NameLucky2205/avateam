import { describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import { currentPermissionActor, runWithPermissionRole } from '../permission-context.js';
import { notifyBlockedRecordsOnBlockerClosed } from './blocker-notify.js';

const mocks = vi.hoisted(() => ({ notify: vi.fn(), poolQuery: vi.fn(), scope: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query: mocks.poolQuery }, currentAccountId: () => 1 }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../notifications.js', () => ({ notifyMany: mocks.notify }));
vi.mock('../records/scope.js', () => ({ recordReadScopeSql: mocks.scope }));
vi.mock('../logger.js', () => ({ logger: { warn: vi.fn() } }));

describe('Доступ к уведомлениям о закрытии блокера (#335)', () => {
  it('проверяет обе записи под ролью получателя и возвращается к инициатору в той же транзакции', async () => {
    const visible = new Map([[6, [10, 11, 12]], [7, [11]], [8, [10]], [9, [10, 11]]]);
    const actors: number[] = [];
    mocks.scope.mockImplementation(({ userId }: { userId: number }) => {
      actors.push(currentPermissionActor()!);
      return 'AND r.id IN (' + visible.get(userId)!.join(',') + ')';
    });
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('u.permission_role_id')) {
        // Сотрудник 4 деактивирован между загрузкой списка и проверкой прав.
        return { rows: [{ roleId: null, status: params[1] === 4 ? 'inactive' : 'active' }] };
      }
      if (sql.includes('WITH dependents AS')) return { rows: [{
        id: 11, title: 'Видимая', assigneeIds: [5, 4, 6, '6', 7, 8, 9], remainingBlockerIds: [12, 13],
      }] };
      if (sql.includes('FROM users')) {
        expect(sql).toContain("status = 'active'");
        expect(params).toEqual([1, [4, 6, 7, 8, 9]]);
        return { rows: [4, 6, 7, 8, 9].map(userId => ({ userId, role: 'member', isStaff: true })) };
      }
      if (sql.includes('pc.task_key')) return { rows: [] };
      if (sql.includes('FROM records r')) {
        const ids = visible.get(currentPermissionActor()!)!;
        expect(sql).toContain('AND r.id IN (' + ids.join(',') + ')');
        return { rows: ids.map(id => ({ id })) };
      }
      throw new Error('Неожиданный запрос ' + sql);
    });
    const client = { query } as unknown as pg.PoolClient;
    await runWithPermissionRole(5, async () => {
      const count = await notifyBlockedRecordsOnBlockerClosed(client, 1, { id: 10, title: 'Закрытая' }, 5);
      expect(currentPermissionActor()).toBe(5);
      expect(count).toBe(1);
    }, client);
    expect(currentPermissionActor()).toBeNull();
    expect(actors).toEqual([6, 7, 8, 9]);
    expect(mocks.poolQuery).not.toHaveBeenCalled();
    expect(mocks.notify).toHaveBeenCalledTimes(2);
    expect(mocks.notify).toHaveBeenCalledWith(
      1, [9], 'blocker_resolved', 'Блокер AVA-10 «Закрытая» закрыт. У задачи «Видимая» больше нет видимых блокеров.', 11, client,
    );
    expect(mocks.notify).toHaveBeenCalledWith(
      1, [6], 'blocker_resolved', expect.stringContaining('осталось блокеров: 1'), 11, client,
    );
    const sql = query.mock.calls.find(([text]) => text.includes('WITH dependents AS'))![0];
    expect(sql).toContain("ra.role = 'assignee'");
    expect(sql).toContain('SELECT DISTINCT dep_id');
  });
});
