import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ query: vi.fn(), can: vi.fn(), revoked: false }));
vi.mock('../db.js', () => ({ pool: { query: mocks.query }, tx: async (fn: (db: { query: typeof mocks.query }) => unknown) => fn({ query: mocks.query }) }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../permissions.js', () => ({ can: mocks.can }));
vi.mock('../records.js', () => ({ assertMayChangeTask: vi.fn(), recordReadScopeSql: () => '' }));
vi.mock('./boards.js', () => ({ assertBoardManage: vi.fn() }));
vi.mock('./project-access.js', () => ({ hiddenProjectRecordIds: async () => [] }));
import { rollbackStatusReconciliation } from './status-reconcile.js';
const viewer = { userId: 2, role: 'member' as const, isStaff: true };
beforeEach(() => {
  vi.clearAllMocks(); mocks.revoked = false;
  mocks.can.mockImplementation(async () => !mocks.revoked);
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM board_status_reconciliations')) return { rows: [{ id: 10, recordId: 20, fromColumnId: 1, toColumnId: 2, typeKey: 'task' }] };
    if (sql.includes('FROM boards') && sql.includes('FOR UPDATE')) { mocks.revoked = true; return { rows: [{ id: 3 }], rowCount: 1 }; }
    if (sql.includes('FOR UPDATE OF r')) return { rows: [{ typeKey: 'task' }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  });
});
describe('права при откате согласования доски', () => {
  it('запрет правки типа до начала транзакции блокирует откат', async () => {
    mocks.can.mockResolvedValue(false);
    await expect(rollbackStatusReconciliation(3, viewer, '00000000-0000-4000-8000-000000000001')).rejects.toMatchObject({ status: 403 });
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('UPDATE record_locations'))).toBe(false);
  });
  it('отозванное после проверки право повторно проверяется под блокировкой до изменения', async () => {
    await expect(rollbackStatusReconciliation(3, viewer, '00000000-0000-4000-8000-000000000001')).rejects.toMatchObject({ status: 403 });
    expect(mocks.can).toHaveBeenCalledTimes(2);
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('UPDATE record_locations'))).toBe(false);
  });
});
