import { beforeEach, describe, expect, it, vi } from 'vitest';
import { planningTools } from '../mcp/planning.js';

const { query, add, remove } = vi.hoisted(() => ({ query: vi.fn(), add: vi.fn(), remove: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query } }));
vi.mock('../dev/boards.js', () => ({}));
vi.mock('../metamodel.js', () => ({ accountId: async () => 7 }));
vi.mock('../permissions.js', () => ({ can: async () => true }));
vi.mock('../records.js', () => ({
  recordVisibleTo: async () => true, getRecord: async () => ({ objectTypeKey: 'task' }),
  assertMayChangeTask: vi.fn(), assertMayRemoveMembers: vi.fn(), addAssignee: add, removeAssignee: remove,
}));

const viewer = { userId: 5, role: 'member' as const, isStaff: true };
const tool = (name: string) => planningTools.find((t) => t.name === name)!;

beforeEach(() => {
  vi.clearAllMocks();
  query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM record_assignees')) return { rows: [{ userId: 3 }] };
    return { rows: [{ id: 8, status: 'active', canBeAssignee: false }] };
  });
});

describe('Исполнители MCP (#22)', () => {
  it('фильтрует до LIMIT, почта в возвращаемые столбцы не попадает', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    await tool('list_users').handler({ query: 'agent' }, viewer);
    const sql = query.mock.calls[0]![0] as string;
    expect(sql.split('FROM users')[0]).not.toContain('email');
    expect(sql.split('LIMIT')[0]).toContain("login = 'agent'");
    expect(sql.split('LIMIT')[0]).toContain("lower(btrim(COALESCE(email, ''))) = 'agent@avateam.local'");
  });

  it('не меняет исполнителей при прямом указании запрещённого id', async () => {
    await expect(tool('set_assignees').handler({ recordId: 20, userIds: [8] }, viewer))
      .rejects.toMatchObject({ status: 400 });
    expect(add).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('по-прежнему проверяет блокировку прежних исполнителей до записи', async () => {
    query.mockResolvedValueOnce({ rows: [{ userId: 3 }] })
      .mockResolvedValueOnce({ rows: [{ id: 3, status: 'blocked' }, { id: 12, status: 'active' }] });
    await expect(tool('set_assignees').handler({ recordId: 20, userIds: [3, 12] }, viewer))
      .rejects.toMatchObject({ status: 400, message: expect.stringContaining('заблокирован') });
    expect(add).not.toHaveBeenCalled();
  });

  it('не переустанавливает прежнее назначение при добавлении исполнителя', async () => {
    query.mockResolvedValueOnce({ rows: [{ userId: 8 }] })
      .mockResolvedValueOnce({ rows: [
        { id: 8, status: 'active', canBeAssignee: false },
        { id: 12, status: 'active', canBeAssignee: true },
      ] });
    await tool('set_assignees').handler({ recordId: 20, userIds: [8, 12] }, viewer);
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining('FROM users'), [7, [8, 12]]);
    expect(add).toHaveBeenCalledWith(20, 12, 'assignee', 5);
    expect(remove).not.toHaveBeenCalled();
  });
});
