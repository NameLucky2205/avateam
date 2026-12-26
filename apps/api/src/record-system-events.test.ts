import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddCommentOpts } from './records.js';

const mocks = vi.hoisted(() => ({ query: vi.fn(), clientQuery: vi.fn(), present: true }));
vi.mock('./db.js', async (original) => {
  const actual = await original<typeof import('./db.js')>();
  return { ...actual, currentAccountId: () => 1, pool: { ...actual.pool, query: mocks.query },
    tx: async (fn: (db: { query: typeof mocks.clientQuery }) => unknown) => fn({ query: mocks.clientQuery }) };
});
vi.mock('./metamodel.js', async (original) => ({ ...(await original<object>()), accountId: async () => 1 }));
import { addComment, setStatus } from './records.js';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.present = true;
  // The attributed integration actor has no human authentication grant.
  mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });
  mocks.clientQuery.mockImplementation(async (sql: string) => {
    if (sql.startsWith('SELECT title FROM records')) return { rows: mocks.present ? [{ title: 'Task' }] : [], rowCount: mocks.present ? 1 : 0 };
    if (sql.includes('FROM records r') && sql.includes('JOIN object_types ot')) return { rows: [{
      status_id: 10, status_key: 'new', title: 'Task', data: {}, object_type_id: 3,
      team_id: null, due_at: null, status_set_id: 4, type_key: 'task',
    }], rowCount: 1 };
    if (sql.includes('FROM statuses WHERE status_set_id')) return { rows: [{ id: 11, key: 'in_progress', name: 'In progress', active: true, timeLimit: null }], rowCount: 1 };
    if (sql.includes('INSERT INTO domain_events')) return { rows: [{ id: 70 }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
});

describe('trusted service events retain attribution without human grants', () => {
  it('ordinary comments and transitions still reject an unavailable human before writes', async () => {
    await expect(addComment(41, 'Comment', 7)).rejects.toMatchObject({ status: 403 });
    await expect(setStatus(41, 'in_progress', 7)).rejects.toMatchObject({ status: 403 });
    expect(mocks.clientQuery).not.toHaveBeenCalled();
    expect(mocks.query.mock.calls.every(([sql]) => String(sql).includes('u.permission_role_id'))).toBe(true);
  });

  it('service comments keep tenant lookup, author and transactional event', async () => {
    await addComment(41, 'CI finished', 7, { system: true, idempotencyKey: 'deployment:1' });
    expect(mocks.clientQuery.mock.calls.find(([sql]) => String(sql).startsWith('SELECT title FROM records'))?.[1]).toEqual([41, 1]);
    const action = mocks.clientQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO record_actions'))!;
    expect(action[1]).toEqual([41, 7, 'CI finished', expect.any(String), null, false]);
    const event = mocks.clientQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO domain_events'))!;
    expect(event[1]).toEqual([1, 'record', 41, 'record.comment_added', expect.any(String), 7]);
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes('u.permission_role_id'))).toBe(false);
  });

  it('a service comment cannot write a record missing from its tenant lookup', async () => {
    mocks.present = false;
    await expect(addComment(41, 'CI finished', 7, { system: true })).rejects.toMatchObject({ status: 404 });
    expect(mocks.clientQuery.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO'))).toBe(false);
  });

  it('service status transitions keep the attributed author and event', async () => {
    await setStatus(41, 'in_progress', 7, { system: true, silent: true });
    expect(mocks.clientQuery.mock.calls.some(([sql]) => String(sql).includes('SET status_id=$1'))).toBe(true);
    const action = mocks.clientQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO record_actions'))!;
    expect(action[1]).toEqual([41, 7, expect.any(String)]);
    const event = mocks.clientQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO domain_events'))!;
    expect(event[1]).toEqual([1, 'record', 41, 'record.status_changed', expect.any(String), 7]);
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes('u.permission_role_id'))).toBe(false);
  });

  it.each<Partial<AddCommentOpts>>([
    { attachmentIds: [8] }, { parentActionId: 20 }, { isHidden: true },
    { viewer: { userId: 7, role: 'member', isStaff: true } },
  ])('rejects user-only options on service comments before any lookup: %j', async options => {
    await expect(addComment(41, 'CI finished', 7, { system: true, ...options })).rejects.toMatchObject({ status: 400 });
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.clientQuery).not.toHaveBeenCalled();
  });
});
