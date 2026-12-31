// DB-free unit tests for restoreRecord RBAC and record-level rights (#497).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OBSERVER_READ_ONLY, TASK_RESTORE_DENIED, TYPE_RESTORE_DENIED } from '../record-rights.js';
import type { Viewer } from './scope.js';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  txQuery: vi.fn(),
  tx: vi.fn(),
  accountId: vi.fn(async () => 4),
  can: vi.fn<(ot: string, role: string, action: string) => Promise<boolean>>(async () => true),
  canView: vi.fn(async () => true),
  recordActorFacts: vi.fn(),
  assertMeetingCrmEditor: vi.fn(async () => undefined),
  assertMayHandleTicket: vi.fn(async () => undefined),
  logTrashAction: vi.fn(async () => undefined),
  emit: vi.fn(async () => undefined),
}));

vi.mock('../db.js', () => {
  mocks.tx.mockImplementation(async (fn: (c: { query: typeof mocks.txQuery }) => Promise<unknown>) => fn({ query: mocks.txQuery }));
  return { pool: { query: mocks.poolQuery }, tx: mocks.tx };
});
vi.mock('../events.js', () => ({ emit: mocks.emit }));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../records-trash-log.js', () => ({ logTrashAction: mocks.logTrashAction }));
vi.mock('../permissions.js', () => ({
  can: mocks.can,
  fieldRuleCache: () => vi.fn(),
  applyFieldViewRules: vi.fn((_rules: unknown, data: unknown) => data),
}));
vi.mock('../dev/project-access.js', () => ({ readScopeOf: vi.fn(async () => ({})) }));
vi.mock('../crm/meetings.js', () => ({ assertMeetingCrmEditor: mocks.assertMeetingCrmEditor }));
vi.mock('../helpdesk/rights.js', () => ({ assertMayHandleTicket: mocks.assertMayHandleTicket }));
vi.mock('./assignees.js', () => ({ assigneesOfMany: vi.fn(async () => new Map()) }));
vi.mock('./scope.js', () => ({
  LIST_SELECT: '',
  canView: mocks.canView,
  recordReadScopeSql: vi.fn(() => ''),
  recordSelectForViewer: vi.fn((s: string) => s),
  recordVisibleTo: vi.fn(async () => true),
  withRecordActor: vi.fn(async (_actorId: number | null, fn: () => Promise<unknown>) => fn()),
}));
vi.mock('./rights.js', () => ({
  recordActorFacts: mocks.recordActorFacts,
  throwUnless: (verdict: { ok: true } | { ok: false; status: number; error: string }) => {
    if (!verdict.ok) throw Object.assign(new Error(verdict.error), { status: verdict.status });
  },
}));

const { restoreRecord } = await import('./trash.js');

const MEMBER: Viewer = { userId: 7, role: 'member', isStaff: true };
const ADMIN: Viewer = { userId: 2, role: 'admin', isStaff: true };

function trashedRow(otKey: string) {
  return {
    rows: [{
      id: 42,
      otKey,
      teamId: 1,
      authorId: 99,
      projectId: null,
      deletedAt: '2026-12-20T10:00:00.000Z',
    }],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tx.mockImplementation(async (fn: (c: { query: typeof mocks.txQuery }) => Promise<unknown>) => fn({ query: mocks.txQuery }));
  mocks.txQuery.mockResolvedValue({ rowCount: 1, rows: [] });
  mocks.can.mockResolvedValue(true);
  mocks.canView.mockResolvedValue(true);
  mocks.assertMeetingCrmEditor.mockResolvedValue(undefined);
  mocks.assertMayHandleTicket.mockResolvedValue(undefined);
  mocks.recordActorFacts.mockResolvedValue({
    typeKey: 'task',
    objectTypeId: 1,
    isDev: false,
    actor: { accountRole: 'member', actorId: 7, isAuthor: false, recordRoles: [] },
  });
});

describe('restoreRecord (#497): те же права уровня записи, что у deleteRecord', () => {
  it('невидимая запись даёт 404 до проверок 403 (не раскрывает существование)', async () => {
    mocks.poolQuery.mockResolvedValueOnce(trashedRow('task'));
    mocks.canView.mockResolvedValueOnce(false);

    await expect(restoreRecord(42, MEMBER)).rejects.toMatchObject({ status: 404 });
    expect(mocks.recordActorFacts).not.toHaveBeenCalled();
    expect(mocks.assertMeetingCrmEditor).not.toHaveBeenCalled();
    expect(mocks.assertMayHandleTicket).not.toHaveBeenCalled();
    expect(mocks.tx).not.toHaveBeenCalled();
  });

  it('наблюдатель (auditor) получает 403 даже для не-задачи и даже если он администратор', async () => {
    mocks.poolQuery.mockResolvedValueOnce(trashedRow('deal'));
    mocks.recordActorFacts.mockResolvedValueOnce({
      typeKey: 'deal',
      objectTypeId: 2,
      isDev: false,
      actor: { accountRole: 'admin', actorId: 2, isAuthor: true, recordRoles: ['auditor'] },
    });

    await expect(restoreRecord(42, ADMIN)).rejects.toMatchObject({ status: 403, message: OBSERVER_READ_ONLY });
    expect(mocks.tx).not.toHaveBeenCalled();
  });

  it('не-постановщик задачи (даже исполнитель с can_delete) получает 403 при восстановлении задачи', async () => {
    mocks.poolQuery.mockResolvedValueOnce(trashedRow('task'));
    mocks.recordActorFacts.mockResolvedValueOnce({
      typeKey: 'task',
      objectTypeId: 1,
      isDev: false,
      actor: { accountRole: 'member', actorId: 7, isAuthor: false, recordRoles: ['assignee'] },
    });

    await expect(restoreRecord(42, MEMBER)).rejects.toMatchObject({ status: 403, message: TASK_RESTORE_DENIED });
    expect(mocks.tx).not.toHaveBeenCalled();
  });

  it('без права can_delete на тип получает 403 TYPE_RESTORE_DENIED', async () => {
    mocks.poolQuery.mockResolvedValueOnce(trashedRow('deal'));
    mocks.can.mockImplementation(async (_ot: string, _role: string, action: string) => action !== 'delete');
    mocks.recordActorFacts.mockResolvedValueOnce({
      typeKey: 'deal',
      objectTypeId: 2,
      isDev: false,
      actor: { accountRole: 'member', actorId: 7, isAuthor: true, recordRoles: [] },
    });

    await expect(restoreRecord(42, MEMBER)).rejects.toMatchObject({ status: 403, message: TYPE_RESTORE_DENIED });
    expect(mocks.tx).not.toHaveBeenCalled();
  });

  it('не-организатор CRM-встречи получает 403 от assertMeetingCrmEditor', async () => {
    mocks.poolQuery.mockResolvedValueOnce(trashedRow('meeting'));
    mocks.assertMeetingCrmEditor.mockRejectedValueOnce(
      Object.assign(new Error('Параметры встречи меняет её организатор'), { status: 403 }),
    );

    await expect(restoreRecord(42, MEMBER)).rejects.toMatchObject({ status: 403 });
    expect(mocks.assertMeetingCrmEditor).toHaveBeenCalledWith(42, 7);
    expect(mocks.tx).not.toHaveBeenCalled();
  });

  it('чужой оператор обращения получает 403 от assertMayHandleTicket', async () => {
    mocks.poolQuery.mockResolvedValueOnce(trashedRow('ticket'));
    mocks.recordActorFacts.mockResolvedValueOnce({
      typeKey: 'ticket',
      objectTypeId: 3,
      isDev: false,
      actor: { accountRole: 'member', actorId: 7, isAuthor: false, recordRoles: [] },
    });
    mocks.assertMayHandleTicket.mockRejectedValueOnce(
      Object.assign(new Error('Обращение ведёт Оператор 5'), { status: 403 }),
    );

    await expect(restoreRecord(42, MEMBER)).rejects.toMatchObject({ status: 403 });
    expect(mocks.assertMayHandleTicket).toHaveBeenCalledWith(42, { userId: 7, role: 'member' });
    expect(mocks.tx).not.toHaveBeenCalled();
  });

  it('постановщик задачи с can_delete успешно восстанавливает запись в пределах своего account_id', async () => {
    mocks.poolQuery.mockResolvedValueOnce(trashedRow('task'));
    mocks.recordActorFacts.mockResolvedValueOnce({
      typeKey: 'task',
      objectTypeId: 1,
      isDev: false,
      actor: { accountRole: 'member', actorId: 7, isAuthor: true, recordRoles: [] },
    });

    await restoreRecord(42, MEMBER);

    expect(mocks.poolQuery.mock.calls[0]?.[0]).toContain('r.account_id=$2');
    expect(mocks.poolQuery.mock.calls[0]?.[1]).toEqual([42, 4]);
    expect(mocks.tx).toHaveBeenCalledTimes(1);
    expect(mocks.txQuery).toHaveBeenCalledWith(
      'UPDATE records SET deleted_at = NULL, delete_requested_at = NULL, delete_requested_by = NULL WHERE id=$1 AND account_id=$2 AND deleted_at IS NOT NULL RETURNING id',
      [42, 4],
    );
  });

  it('отклоняет повторное/конкурентное восстановление с 404, если UPDATE вернул 0 строк (deleted_at уже NULL)', async () => {
    mocks.poolQuery.mockResolvedValueOnce(trashedRow('task'));
    mocks.recordActorFacts.mockResolvedValueOnce({
      typeKey: 'task',
      objectTypeId: 1,
      isDev: false,
      actor: { accountRole: 'member', actorId: 7, isAuthor: true, recordRoles: [] },
    });
    mocks.txQuery.mockResolvedValueOnce({ rowCount: 0, rows: [] });

    await expect(restoreRecord(42, MEMBER)).rejects.toMatchObject({ status: 404 });
    expect(mocks.logTrashAction).not.toHaveBeenCalled();
    expect(mocks.emit).not.toHaveBeenCalled();
  });
});
