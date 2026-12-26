import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn(), getRecord: vi.fn(), can: vi.fn(), smtp: vi.fn(), send: vi.fn(), fields: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../records.js', () => ({ getRecord: mocks.getRecord }));
vi.mock('../permissions.js', () => ({ can: mocks.can }));
vi.mock('../permission-context.js', () => ({ runWithActorPermissions: async (_id: number, fn: () => unknown) => fn() }));
vi.mock('../crm/meetings.js', () => ({ meetingFieldPolicy: mocks.fields }));
vi.mock('../user-timezone.js', () => ({ userTimezone: async () => 'UTC' }));
vi.mock('../email/external-accounts.js', () => ({ defaultExternalSmtp: mocks.smtp }));
vi.mock('../email/provider.js', () => ({ smtpProviderFromConfig: () => ({ send: mocks.send }) }));
vi.mock('../email/graph-send.js', () => ({ microsoftAnchorFor: async () => null, sendViaGraph: vi.fn() }));

import { icsForMeeting, inviteCandidates, sendInvites } from './invite.js';

const viewer = { userId: 7, role: 'member' as const, isStaff: true };
const meeting = { id: 20, title: 'Встреча', startAt: '2030-01-01T12:00:00Z', endAt: null,
  allDay: false, location: 'Переговорная', ownerName: 'Организатор', ownerEmail: 'owner@example.test',
  ownerUserId: 7, crmRecordId: null as number | null };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.query.mockImplementation(async (sql: string) => ({ rows: sql.includes('FROM calendar_events e') ? [{ ...meeting }] : [] }));
  mocks.getRecord.mockResolvedValue({ rights: { edit: true } });
  mocks.can.mockResolvedValue(true);
  mocks.fields.mockResolvedValue({ location: { canView: true, canEdit: true }, allDay: { canView: true, canEdit: true } });
  mocks.smtp.mockResolvedValue({ from: 'owner@example.test', config: {} });
  mocks.send.mockResolvedValue(undefined);
});

describe('доступ к файлам и приглашениям встречи CRM (#60751)', () => {
  it('сохраняет скачивание и отправку организатором старой встречи без CRM-записи', async () => {
    expect((await icsForMeeting(viewer, 20)).content).toContain('SUMMARY:Встреча');
    expect(await sendInvites(viewer, 20, { emails: ['guest@example.test'] })).toEqual({ sent: ['guest@example.test'], failed: [] });
    expect(mocks.getRecord).not.toHaveBeenCalled();
    expect(mocks.send).toHaveBeenCalledOnce();
  });

  it('внутренний список для приглашений доступен сотрудникам и не предлагает клиентов либо агентов', async () => {
    mocks.query.mockResolvedValue({ rows: [] });
    expect(await inviteCandidates({ ...viewer, isStaff: false })).toEqual([]);
    expect(mocks.query).not.toHaveBeenCalled();
    await inviteCandidates(viewer);
    expect(mocks.query.mock.calls[0]![0]).toContain("u.kind = 'staff'");
  });

  it('ограничивает чтение организатором и участником, не раскрывая чужую встречу', async () => {
    mocks.query.mockResolvedValue({ rows: [] });
    await expect(icsForMeeting(viewer, 20)).rejects.toMatchObject({ status: 404 });
    const [sql, params] = mocks.query.mock.calls[0]!;
    expect(sql).toContain('e.owner_user_id=$3 OR EXISTS');
    expect(sql).toContain('p.meeting_id=e.id AND p.user_id=$3');
    expect(params).toEqual([1, 20, viewer.userId]);
    expect(mocks.smtp).not.toHaveBeenCalled();
  });

  it('проверяет текущую видимость CRM-записи и удаление перед скачиванием и отправкой', async () => {
    mocks.query.mockResolvedValue({ rows: [{ ...meeting, crmRecordId: 90 }] });
    mocks.getRecord.mockResolvedValue(null);
    await expect(icsForMeeting(viewer, 20)).rejects.toMatchObject({ status: 404 });
    await expect(sendInvites(viewer, 20, { emails: ['guest@example.test'] })).rejects.toMatchObject({ status: 404 });
    expect(mocks.getRecord).toHaveBeenCalledWith(90, viewer);
    expect(mocks.smtp).not.toHaveBeenCalled();
  });

  it('даёт участнику файл доступной встречи, но не отправку от имени организатора', async () => {
    mocks.query.mockResolvedValue({ rows: [{ ...meeting, crmRecordId: 90, ownerUserId: 8 }] });
    expect((await icsForMeeting(viewer, 20)).content).toContain('SUMMARY:Встреча');
    await expect(sendInvites(viewer, 20, { emails: ['guest@example.test'] })).rejects.toMatchObject({ status: 403 });
    expect(mocks.smtp).not.toHaveBeenCalled();
  });

  it.each(['type', 'record'])('не отправляет приглашение после запрета редактирования: %s', async (denial) => {
    mocks.query.mockResolvedValue({ rows: [{ ...meeting, crmRecordId: 90 }] });
    if (denial === 'type') mocks.can.mockResolvedValue(false);
    else mocks.getRecord.mockResolvedValue({ rights: { edit: false } });
    await expect(sendInvites(viewer, 20, { emails: ['guest@example.test'] })).rejects.toMatchObject({ status: 403 });
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it('не раскрывает скрытое CRM-поле места в ICS и тексте приглашения', async () => {
    mocks.query.mockImplementation(async (sql: string) => ({ rows: sql.includes('FROM calendar_events e') ? [{ ...meeting, crmRecordId: 90 }] : [] }));
    mocks.fields.mockResolvedValue({ location: { canView: false, canEdit: false }, allDay: { canView: true, canEdit: true } });
    expect((await icsForMeeting(viewer, 20)).content).not.toContain('Переговорная');
    await sendInvites(viewer, 20, { emails: ['guest@example.test'] });
    expect(JSON.stringify(mocks.send.mock.calls)).not.toContain('Переговорная');
  });
  it('не формирует ICS по скрытому флагу календарного представления', async () => {
    mocks.query.mockResolvedValue({ rows: [{ ...meeting, crmRecordId: 90 }] });
    mocks.fields.mockResolvedValue({ location: { canView: true, canEdit: true }, allDay: { canView: false, canEdit: false } });
    await expect(icsForMeeting(viewer, 20)).rejects.toMatchObject({ status: 404 });
  });
});
