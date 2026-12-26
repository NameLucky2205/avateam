import { beforeEach, describe, expect, it, vi } from 'vitest';
const { query, account } = vi.hoisted(() => ({ query: vi.fn(), account: vi.fn(() => 1) }));
vi.mock('./db.js', () => ({ pool: { query }, currentAccountId: account }));
vi.mock('./metamodel.js', () => ({ accountId: async () => account() }));
import { customPermissionReadSql, hasPermissionRole, permissionRoleAllows, permissionRoleScope, runWithPermissionRole } from './permission-context.js';

beforeEach(() => {
  account.mockReturnValue(1);
  query.mockImplementation(async (sql: string, params: number[]) => {
    if (sql.includes('FROM users')) return { rows: params[1] === 99 ? [] : [{ roleId: params[1] === 3 ? null : params[1], active: params[1] !== 2, status: 'active' }] };
    return { rows: [{ objectTypeId: 10, canView: true, canCreate: false, canEdit: false, canDelete: false, rowScope: 'own' }] };
  });
});

describe('ограничивающая роль пользователя', () => {
  it('не разрешает действие или тип, отсутствующий в назначенной матрице', async () => {
    await runWithPermissionRole(1, () => {
      expect(hasPermissionRole()).toBe(true);
      expect(permissionRoleAllows(10, 'view')).toBe(true);
      expect(permissionRoleAllows(10, 'edit')).toBe(false);
      expect(permissionRoleAllows(11, 'view')).toBe(false);
      expect(permissionRoleScope(10)).toBe('own');
      const params: unknown[] = [1];
      expect(customPermissionReadSql({ userId: 1 }, params)).toContain('r.author_id=$3');
      expect(params).toEqual([1, [10], 1]);
    });
    expect(hasPermissionRole()).toBe(false);
  });
  it('выключенная роль и смена аккаунта не возвращают базовые разрешения', async () => {
    await runWithPermissionRole(2, () => { expect(permissionRoleAllows(10, 'view')).toBe(false); });
    await runWithPermissionRole(1, () => {
      account.mockReturnValue(2);
      expect(permissionRoleAllows(10, 'view')).toBe(false);
      expect(customPermissionReadSql({ userId: 1 }, [])).toBe(' AND FALSE');
    });
  });
  it('не меняет прежнее поведение неназначенной роли и отвергает неизвестного пользователя', async () => {
    await runWithPermissionRole(3, () => { expect(hasPermissionRole()).toBe(false); expect(permissionRoleAllows(10, 'edit')).toBe(true); });
    await expect(runWithPermissionRole(99, () => undefined)).rejects.toMatchObject({ status: 403 });
  });
});
