import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query: mocks.query }, currentAccountId: () => 1, tx: vi.fn() }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
import { canAccessProject } from './project-access.js';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('u.permission_role_id')) return { rows: [{ roleId: null, active: null, status: 'active' }] };
    return { rows: [] };
  });
});

it('применяет базовый can_view администратора к прямому доступу проекта, сохраняя исключение владельца', async () => {
  await canAccessProject(90, { userId: 7, role: 'admin', isStaff: true });
  const adminSql = String(mocks.query.mock.calls.find(([sql]) => String(sql).includes("ot.key = 'project'"))![0]);
  expect(adminSql).toContain("project_permission.role = 'admin'");
  expect(adminSql).toContain('NOT project_permission.can_view');
  mocks.query.mockClear();
  await canAccessProject(90, { userId: 8, role: 'owner', isStaff: true });
  const ownerSql = String(mocks.query.mock.calls.find(([sql]) => String(sql).includes("ot.key = 'project'"))![0]);
  expect(ownerSql).not.toContain('project_permission.can_view');
});
