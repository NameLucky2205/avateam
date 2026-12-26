import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Закрытие подзадач по согласию closeChildren (жучок №226) оставляет в их
 * ленте «закрыта вместе с родительской #…» (GitLab #116): сервер передаёт
 * cascadeFrom — номер того, вместе с кем закрывают. Без базы: SQL подменён.
 */
const mocks = vi.hoisted(() => ({
  setStatusInTransaction: vi.fn(async () => undefined),
  query: vi.fn(),
}));

vi.mock('../db.js', () => {
  const client = { query: mocks.query };
  return { pool: client, tx: async (fn: (c: unknown) => Promise<unknown>) => fn(client) };
});
vi.mock('../records.js', () => ({
  assertMayChangeTask: vi.fn(async () => undefined),
  recordReadScopeSql: () => '',
  setStatusInTransaction: mocks.setStatusInTransaction,
}));
vi.mock('../permissions.js', () => ({ can: vi.fn(async () => true) }));
vi.mock('../helpdesk/rights.js', () => ({ assertMayHandleTicket: vi.fn(async () => undefined) }));

import { setStatusClosingChildren } from '../records-open-children.js';

const VIEWER = { userId: 5, role: 'owner' as const, isStaff: true };
/** Дерево: 10 → 11 → 12. Все задачи, открыты. */
const CHILDREN: Record<number, number[]> = { 10: [11], 11: [12], 12: [] };

beforeEach(() => {
  mocks.setStatusInTransaction.mockClear();
  mocks.query.mockReset();
  mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('"targetActive"')) {
      return { rows: [{ typeKey: 'task', currentActive: true, targetActive: false }] };
    }
    if (sql.includes('WHERE r.parent_id = $1')) {
      const kids = CHILDREN[Number(params[0])] ?? [];
      return { rows: kids.map((id) => ({ id, title: `#${id}`, typeKey: 'task', statusSetId: 1, visible: true })) };
    }
    return { rows: [] };
  });
});

describe('closeChildren оставляет след каскада в ленте подзадач (GitLab #116)', () => {
  it('каждая подзадача закрывается с cascadeFrom своего родителя, сама запись — без него', async () => {
    await setStatusClosingChildren(10, 'done', VIEWER, { closeChildren: true });
    const calls = mocks.setStatusInTransaction.mock.calls as unknown as Array<[unknown, number, string, number, { cascadeFrom?: number }]>;
    const byId = new Map(calls.map(([, id, , , opts]) => [id, opts.cascadeFrom]));
    expect(byId.get(12)).toBe(11);
    expect(byId.get(11)).toBe(10);
    expect(byId.get(10)).toBeUndefined();
    // Сначала подзадачи подзадач, затем подзадачи, затем сама запись.
    expect(calls.map(([, id]) => id)).toEqual([12, 11, 10]);
  });

  it('тихий режим пакета сохраняется у родителя и всех потомков', async () => {
    await setStatusClosingChildren(10, 'done', VIEWER, { closeChildren: true, silent: true });
    const calls = mocks.setStatusInTransaction.mock.calls as unknown as Array<[unknown, number, string, number, { silent?: boolean }]>;
    expect(calls.map(([, id, , , opts]) => [id, opts.silent])).toEqual([[12, true], [11, true], [10, true]]);
  });

  it('строка пакета, закрытая вместе со своим родителем, сохраняет его cascadeFrom', async () => {
    await setStatusClosingChildren(11, 'done', VIEWER, { closeChildren: true, cascadeFrom: 10 });
    const calls = mocks.setStatusInTransaction.mock.calls as unknown as Array<[unknown, number, string, number, { cascadeFrom?: number }]>;
    expect(calls.map(([, id, , , opts]) => [id, opts.cascadeFrom])).toEqual([[12, 11], [11, 10]]);
  });
});
