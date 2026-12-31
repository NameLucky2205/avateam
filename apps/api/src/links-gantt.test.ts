// DB-free unit tests for ganttLinks visibility, account isolation, and soft-delete filtering (#514).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from './records/scope.js';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  accountId: vi.fn(async () => 4),
  readScopeOf: vi.fn(async () => ({ hiddenIds: [99], memberProjectIds: [12] })),
  withRecordActor: vi.fn(async (_actorId: number | null | undefined, fn: () => Promise<unknown>) => fn()),
  recordReadScopeSql: vi.fn((viewer: Viewer, params: unknown[], scope: { hiddenIds?: number[] }) => {
    const idx = params.push(viewer.userId);
    const hiddenIdx = scope?.hiddenIds?.length ? params.push(scope.hiddenIds) : 0;
    const staffClause = viewer.isStaff ? '' : " AND NOT EXISTS (SELECT 1 FROM object_types it WHERE it.id=r.object_type_id AND it.key='goal')";
    return ` AND r.author_id=$${idx}${hiddenIdx ? ` AND NOT (r.id = ANY($${hiddenIdx}::bigint[]))` : ''}${staffClause}`;
  }),
}));

vi.mock('./db.js', () => ({ pool: { query: mocks.poolQuery }, tx: vi.fn() }));
vi.mock('./metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('./dev/project-access.js', () => ({ readScopeOf: mocks.readScopeOf }));
vi.mock('./records/scope.js', () => ({
  recordReadScopeSql: mocks.recordReadScopeSql,
  withRecordActor: mocks.withRecordActor,
}));
vi.mock('./records.js', () => ({
  assertMayChangeTask: vi.fn(),
  isRecordAuditor: vi.fn(),
  recordVisibleTo: vi.fn(),
}));
vi.mock('./permissions.js', () => ({ can: vi.fn() }));
vi.mock('./helpdesk/rights.js', () => ({ assertMayHandleTicket: vi.fn() }));

const { ganttLinks } = await import('./links.js');

beforeEach(() => {
  vi.clearAllMocks();
  mocks.poolQuery.mockResolvedValue({ rows: [{ id: 1, fromId: 10, toId: 20, kind: 'blocks' }] });
});

describe('ganttLinks (#514)', () => {
  it('применяет withRecordActor, readScopeOf, recordReadScopeSql на обеих сторонах связи, deleted_at IS NULL и account_id', async () => {
    const member: Viewer = { userId: 7, role: 'member', isStaff: true };
    const rows = await ganttLinks('task', member);

    expect(rows).toEqual([{ id: 1, fromId: 10, toId: 20, kind: 'blocks' }]);
    expect(mocks.withRecordActor).toHaveBeenCalledWith(7, expect.any(Function));
    expect(mocks.readScopeOf).toHaveBeenCalledWith(member);
    expect(mocks.recordReadScopeSql).toHaveBeenCalledTimes(1);

    const [sql, params] = mocks.poolQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('rf.account_id = $1');
    expect(sql).toContain('rt.account_id = $1');
    expect(sql).toContain('otf.account_id = rf.account_id');
    expect(sql).toContain('rf.deleted_at IS NULL');
    expect(sql).toContain('rt.deleted_at IS NULL');
    expect(sql).toContain('EXISTS (SELECT 1 FROM records r WHERE r.id = rf.id AND r.account_id = $1 AND r.deleted_at IS NULL');
    expect(sql).toContain('EXISTS (SELECT 1 FROM records r WHERE r.id = rt.id AND r.account_id = $1 AND r.deleted_at IS NULL');
    expect(sql).not.toContain('denied_project_context');
    expect(params).toEqual([4, 'task', 7, [99]]);
  });

  it('передаёт внешний контекст (isStaff=false) в recordReadScopeSql для обеих сторон связи', async () => {
    const external: Viewer = { userId: 15, role: 'member', isStaff: false };
    await ganttLinks('ticket', external);

    const [sql, params] = mocks.poolQuery.mock.calls[0] as [string, unknown[]];
    expect(sql.match(/internal_type|it\.key='goal'/g)?.length).toBe(2);
    expect(params[0]).toBe(4);
    expect(params[1]).toBe('ticket');
    expect(params[2]).toBe(15);
  });
});
