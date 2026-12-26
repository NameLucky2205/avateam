import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('./db.js', () => ({ pool: { query: mocks.query }, currentAccountId: () => 1, tx: (fn: (db: unknown) => unknown) => fn({ query: mocks.query }) }));
vi.mock('./metamodel.js', () => ({ accountId: async () => 1, accountTimezone: async () => 'UTC' }));
import { getRecord, recordReadScopeSql } from './records.js';
import { runWithPermissionRole } from './permission-context.js';

const admin = { userId: 7, role: 'admin' as const, isStaff: true };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.startsWith('SELECT project_acl.project_id')) return { rows: [{ project_id: 1000 }] };
    if (sql.startsWith('WITH RECURSIVE denied_project_context')) return { rows: [{ id: 1000 }, { id: 1001 }] };
    if (sql.includes('u.permission_role_id')) return { rows: [{ roleId: 4, active: true, status: 'active' }] };
    if (sql.includes('FROM permission_role_rules')) return { rows: [{ objectTypeId: 42, canView: true, rowScope: 'all' }] };
    // Ссылки карточки: сама запись и связи, видимость которых проверяет getRecord.
    if (sql.includes('AS ids') && sql.includes('FROM records r WHERE r.id=$1')) return { rows: [{ ids: [99, 5, 6, 7, 8] }] };
    return { rows: [] };
  });
});

describe('общие права чтения записи и подписей связей', () => {
  it('пересекает разрешение дополнительной роли с базовым can_view администратора', async () => {
    await runWithPermissionRole(admin.userId, () => {
      const params: unknown[] = [99];
      const sql = recordReadScopeSql(admin, params, { hiddenIds: [] });
      expect(sql).toContain("read_perm.role='admin' AND NOT read_perm.can_view");
      expect(sql).toContain('r.object_type_id=ANY($2::bigint[])');
      expect(params).toEqual([99, [42]]);
    });
  });

  it('не применяет запрет администратора к владельцу и не добавляет неиспользуемые параметры', () => {
    const params: unknown[] = [99];
    expect(recordReadScopeSql({ ...admin, role: 'owner' }, params, { hiddenIds: [] })).toBe('');
    expect(params).toEqual([99]);
  });

  it('проверяет каждый связанный дескриптор тем же скоупом, сохраняя исходные идентификаторы', async () => {
    await getRecord(99, admin);
    const [sql, params] = mocks.query.mock.calls.find(([query]) => String(query).includes('cp.title AS "counterpartyName"'))!;
    for (const [alias, column] of [['cp', 'counterparty_id'], ['pr', 'project_id'], ['pa', 'parent_id'], ['ct', 'contact_id']]) {
      expect(sql).toContain(`LEFT JOIN records ${alias} ON ${alias}.id = r.${column} AND EXISTS (SELECT 1 FROM records r WHERE r.id=${alias}.id`);
    }
    expect(String(sql).match(/read_perm.role='admin' AND NOT read_perm.can_view/g)).toHaveLength(4);
    expect(String(sql).match(/r.object_type_id=ANY\(/g)).toHaveLength(4);
    // Приватность остаётся во всех четырёх связях, но обход выполняется один раз.
    expect(String(sql).match(/NOT \(r.id = ANY\(/g)).toHaveLength(4);
    expect(params.filter((value: unknown) => Array.isArray(value) && value[0] === 1000)).toHaveLength(4);
    expect(mocks.query.mock.calls.filter(([query]) => String(query).startsWith('WITH RECURSIVE denied_project_context'))).toHaveLength(1);
    expect(sql).toContain('r.project_id AS "projectId", r.counterparty_id AS "counterpartyId", r.parent_id AS "parentId"');
    expect(sql).toContain('r.contact_id AS "contactId"');
    const highestPlaceholder = Math.max(...[...String(sql).matchAll(/\$(\d+)/g)].map(match => Number(match[1])));
    expect(params).toHaveLength(highestPlaceholder);
  });
});
