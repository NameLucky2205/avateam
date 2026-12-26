import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ query: vi.fn(), fields: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query: mocks.query }, tx: vi.fn() }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1, getObjectTypeByKey: vi.fn() }));
vi.mock('../records.js', () => ({ recordReadScopeSql: () => '' }));
vi.mock('../user-timezone.js', () => ({ userTimezone: async () => 'UTC' }));
vi.mock('../crm/meetings.js', () => ({ validateMeetingCrm: vi.fn(), syncMeetingCrm: vi.fn(), assertMayDeleteMeeting: vi.fn(), meetingFieldPolicy: mocks.fields }));
import { getMeeting, searchMeetings } from './model.js';

const viewer = { userId: 7, role: 'member' as const, isStaff: true };
const row = { id: 20, title: 'Встреча', startAt: '2030-01-01T12:00:00Z', endAt: null,
  allDay: false, location: 'Секретное место', recordId: null, crmRecordId: 90, ownerUserId: 7 };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.fields.mockResolvedValue({ location: { canView: false, canEdit: false }, allDay: { canView: true, canEdit: false } });
  mocks.query.mockResolvedValue({ rows: [{ ...row }] });
});

describe('права на CRM-поля календарной проекции (#60751)', () => {
  it('скрывает место встречи и передаёт полям запрет редактирования', async () => {
    expect(await getMeeting(viewer, 20)).toMatchObject({ location: null, allDay: false, readOnlyFields: ['location', 'allDay'] });
  });
  it('поиск не использует скрытое место ни в выдаче, ни в совпадении', async () => {
    mocks.query.mockResolvedValue({ rows: [] });
    expect(await searchMeetings('секрет', viewer)).toEqual([]);
    const sql = String(mocks.query.mock.calls[0]![0]);
    expect(sql).toContain('CASE WHEN crm_record_id IS NULL THEN location ELSE NULL END AS location');
    expect(sql).toContain("COALESCE(CASE WHEN crm_record_id IS NULL THEN location ELSE NULL END, '') ILIKE $3");
  });
  it('скрывает календарное представление, когда нельзя прочитать его флаг «Весь день»', async () => {
    mocks.fields.mockResolvedValue({ location: { canView: true, canEdit: true }, allDay: { canView: false, canEdit: false } });
    expect(await getMeeting(viewer, 20)).toBeNull();
  });
  it('сохраняет старую личную встречу без CRM-привязки', async () => {
    mocks.query.mockResolvedValue({ rows: [{ ...row, crmRecordId: null }] });
    expect(await getMeeting(viewer, 20)).toMatchObject({ location: 'Секретное место', readOnlyFields: [] });
  });
});
