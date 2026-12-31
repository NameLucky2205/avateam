import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  txQuery: vi.fn(),
  assertMayDeleteMeeting: vi.fn(),
  meetingFieldPolicy: vi.fn(),
  recordReadScopeSql: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.poolQuery },
  tx: async (fn: (db: { query: typeof mocks.txQuery }) => unknown) => fn({ query: mocks.txQuery }),
}));
vi.mock('../metamodel.js', () => ({
  accountId: async () => 3,
  getObjectTypeByKey: async () => null,
}));
vi.mock('../records.js', () => ({
  recordReadScopeSql: mocks.recordReadScopeSql,
  recordVisibleTo: async () => true,
}));
vi.mock('../user-timezone.js', () => ({
  userTimezone: async () => 'Europe/Moscow',
}));
vi.mock('../crm/meetings.js', () => ({
  validateMeetingCrm: vi.fn(),
  syncMeetingCrm: vi.fn(),
  assertMayDeleteMeeting: mocks.assertMayDeleteMeeting,
  meetingFieldPolicy: mocks.meetingFieldPolicy,
}));

import { deleteMeeting, searchMeetings } from './model.js';

const viewer = { userId: 7, role: 'member' as const, isStaff: true };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.assertMayDeleteMeeting.mockResolvedValue(undefined);
  mocks.meetingFieldPolicy.mockResolvedValue({
    location: { canView: true, canEdit: true },
    allDay: { canView: true, canEdit: true },
  });
  mocks.recordReadScopeSql.mockReturnValue('AND r.visibility_check = true');
});

describe('deleteMeeting: логирование удаления связанной CRM-записи (#607)', () => {
  it('в одной транзакции переносит CRM-запись в Корзину, пишет record_actions (trash/deleted) и шлёт record.deleted', async () => {
    mocks.txQuery.mockImplementation(async (sql: string) => {
      if (/DELETE FROM calendar_events/.test(sql)) return { rowCount: 1, rows: [{ crm_record_id: 90 }] };
      if (/UPDATE records SET deleted_at=now\(\)/.test(sql)) return { rowCount: 1, rows: [] };
      if (/INSERT INTO domain_events/.test(sql)) return { rowCount: 1, rows: [{ id: 501 }] };
      return { rowCount: 1, rows: [] };
    });

    await expect(deleteMeeting(viewer, 20)).resolves.toEqual({ ok: true });
    expect(mocks.assertMayDeleteMeeting).toHaveBeenCalledWith(20, viewer);

    const calls = mocks.txQuery.mock.calls.map(([sql, params]) => ({ sql: String(sql), params }));
    expect(calls[0]!.sql).toContain('DELETE FROM calendar_events');
    expect(calls[0]!.params).toEqual([3, 7, 20]);

    expect(calls[1]!.sql).toContain('UPDATE records SET deleted_at=now()');
    expect(calls[1]!.sql).toContain('AND deleted_at IS NULL');
    expect(calls[1]!.params).toEqual([90, 3]);

    // logTrashAction (records-trash-log.ts): системная строка с kind='trash', action='deleted' и author_id=viewer.userId
    expect(calls[2]!.sql).toContain('INSERT INTO record_actions');
    expect(calls[2]!.params).toEqual([
      90,
      7,
      'удалил запись в Корзину',
      JSON.stringify({ kind: 'trash', action: 'deleted' }),
    ]);

    // emit (events.ts): доменное событие record.deleted + outbox в той же транзакции
    expect(calls[3]!.sql).toContain('INSERT INTO domain_events');
    expect(calls[3]!.params).toEqual([3, 'record', 90, 'record.deleted', JSON.stringify({ recordId: 90 }), 7]);
    expect(calls[4]!.sql).toContain('INSERT INTO outbox');
    expect(calls[4]!.params).toEqual([501]);
  });

  it('не трогает records, record_actions и domain_events для старой личной встречи без crm_record_id', async () => {
    mocks.txQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ crm_record_id: null }] });

    await expect(deleteMeeting(viewer, 21)).resolves.toEqual({ ok: true });
    expect(mocks.txQuery).toHaveBeenCalledTimes(1);
  });

  it('не дублирует запись в record_actions и событие, если CRM-запись уже была удалена', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ crm_record_id: 90 }] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] });

    await expect(deleteMeeting(viewer, 22)).resolves.toEqual({ ok: true });
    expect(mocks.txQuery).toHaveBeenCalledTimes(2);
  });

  it('возвращает 404, если встреча не найдена при удалении', async () => {
    mocks.txQuery.mockResolvedValueOnce({ rowCount: 0, rows: [] });

    await expect(deleteMeeting(viewer, 999)).rejects.toMatchObject({ status: 404 });
    expect(mocks.txQuery).toHaveBeenCalledTimes(1);
  });
});

describe('searchMeetings: поиск встреч, где пользователь — приглашённый участник (#485)', () => {
  it('включает условие crm_meeting_participants со скоупом account_id и RBAC-фильтрами CRM', async () => {
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [{
        id: 55,
        title: 'Демо команды',
        startAt: '2026-12-28T09:00:00.000Z',
        allDay: false,
        location: 'Переговорная 2',
      }],
    });

    const hits = await searchMeetings('Демо', viewer);
    expect(hits).toEqual([{
      id: 55,
      title: 'Демо команды',
      startAt: '2026-12-28T09:00:00.000Z',
      allDay: false,
      location: 'Переговорная 2',
    }]);

    const [sql, params] = mocks.poolQuery.mock.calls[0]!;
    expect(sql).toContain('WHERE account_id = $1');
    expect(sql).toContain('owner_user_id = $2 OR EXISTS');
    expect(sql).toContain('FROM crm_meeting_participants p');
    expect(sql).toContain('p.account_id = calendar_events.account_id');
    expect(sql).toContain('p.meeting_id = calendar_events.id');
    expect(sql).toContain('p.user_id = $2');
    expect(sql).toContain('AND calendar_account_id IS NULL');
    expect(sql).toContain('r.account_id=calendar_events.account_id AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL AND r.visibility_check = true');
    expect(params).toEqual([3, 7, '%Демо%', 10]);
  });

  it('для внешнего пользователя (isStaff=false) не включает crm_meeting_participants и фильтрует delete_requested_at', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rows: [] });
    const externalViewer = { userId: 7, role: 'member' as const, isStaff: false };

    await searchMeetings('Демо', externalViewer);
    const [sql] = mocks.poolQuery.mock.calls[0]!;
    expect(sql).toContain('AND owner_user_id = $2');
    expect(sql).not.toContain('crm_meeting_participants');
    expect(sql).toContain('r.delete_requested_at IS NULL');
  });

  it('соблюдает запрет на чтение allDay для CRM-встреч участника и пустой запрос не ходит в БД', async () => {
    expect(await searchMeetings('   ', viewer)).toEqual([]);
    expect(mocks.poolQuery).not.toHaveBeenCalled();

    mocks.meetingFieldPolicy.mockResolvedValueOnce({
      location: { canView: true, canEdit: true },
      allDay: { canView: false, canEdit: false },
    });
    mocks.poolQuery.mockResolvedValueOnce({ rows: [] });

    await searchMeetings('Демо', viewer);
    const [sql] = mocks.poolQuery.mock.calls[0]!;
    expect(sql).toContain('AND crm_record_id IS NULL');
    expect(sql).toContain('FROM crm_meeting_participants p');
  });
});
