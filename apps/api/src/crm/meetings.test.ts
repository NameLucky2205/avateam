import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ query: vi.fn(), getRecord: vi.fn(), notifyMany: vi.fn(), can: vi.fn(), editFields: vi.fn(), fieldRules: new Map() }));
vi.mock('../db.js', () => ({ pool: { query: mocks.query }, tx: async (fn: (db: { query: typeof mocks.query }) => unknown) => fn({ query: mocks.query }) }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1, getObjectTypeByKey: async () => ({ id: 1 }) }));
vi.mock('../records.js', () => ({ getRecord: mocks.getRecord, recordReadScopeSql: () => '' }));
vi.mock('../permissions.js', () => ({ can: mocks.can, fieldRuleCache: () => async () => mocks.fieldRules, assertCanEditFields: mocks.editFields }));
vi.mock('../notifications.js', () => ({ notifyMany: mocks.notifyMany }));
import { meetingParticipants, respondToMeeting, syncMeetingCrm, validateMeetingCrm } from './meetings.js';
const viewer = { userId: 7, role: 'member' as const, isStaff: true };
beforeEach(() => { vi.clearAllMocks(); mocks.fieldRules = new Map(); mocks.editFields.mockResolvedValue(undefined); mocks.getRecord.mockResolvedValue({ id: 900, rights: { edit: true, delete: true } }); mocks.can.mockResolvedValue(true); mocks.notifyMany.mockResolvedValue(undefined); });
describe('встреча CRM и ответы участников (#60751)', () => {
  it('внешнему пользователю с правом создания доступны только основные поля личной встречи', async () => {
    const client = { ...viewer, isStaff: false };
    const basic = { title: 'Встреча', startAt: '2027-01-02T00:00:00Z', location: 'Зал' };
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT e.crm_record_id')) return { rows: [{ crm_record_id: null }] };
      if (sql.startsWith('SELECT id FROM object_types')) return { rows: [{ id: 8 }] };
      if (sql.startsWith('INSERT INTO records')) return { rows: [{ id: 900 }] };
      return { rows: [], rowCount: 1 };
    });
    await expect(validateMeetingCrm(client, basic)).resolves.toBeUndefined();
    await expect(syncMeetingCrm({ query: mocks.query }, client, 20, basic, null)).resolves.toBe(900);
    expect(mocks.can).toHaveBeenCalledWith('meeting', 'member', 'create');
    mocks.query.mockReset().mockImplementation(async (sql: string) => ({ rows: sql.startsWith('SELECT e.crm_record_id') ? [{ crm_record_id: 900 }] : [] }));
    await expect(syncMeetingCrm({ query: mocks.query }, client, 20, { ...basic, title: 'Перенос' }, 45)).resolves.toBe(900);
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('record_links') || sql.includes('crm_meeting_participants'))).toBe(false);
  });

  it.each([
    { participantIds: [9] }, { participantIds: [] }, { contacts: [] }, { agenda: 'Список' },
    { agenda: null }, { reminderMinutes: 30 }, { reminderMinutes: null }, { recordId: null }, { recordId: 45 },
    { outcome: { dealId: 45, text: 'Итог', nextContactDate: '2027-02-01' } },
  ])('не принимает внутренние сведения от внешнего пользователя, включая очистку %j', async fields => {
    const client = { ...viewer, isStaff: false };
    const input = { title: 'План', startAt: '2027-01-02T00:00:00Z', ...fields };
    await expect(validateMeetingCrm(client, input)).rejects.toMatchObject({ status: 403 });
    await expect(syncMeetingCrm({ query: mocks.query }, client, 20, input, 45)).rejects.toMatchObject({ status: 403 });
    expect(mocks.getRecord).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.notifyMany).not.toHaveBeenCalled();
  });

  it('разрешает выбрать видимый проект', async () => {
    mocks.getRecord.mockResolvedValueOnce({ objectTypeKey: 'project' });
    await expect(validateMeetingCrm(viewer, { title: 'План', startAt: '2027-01-02T00:00:00Z', recordId: 30 })).resolves.toBeUndefined();
  });
  it('не привязывает встречу к недоступной записи', async () => {
    mocks.getRecord.mockResolvedValue(null);
    await expect(validateMeetingCrm(viewer, { title: 'Встреча', startAt: '2026-10-29T12:00:00Z', recordId: 90 })).rejects.toMatchObject({ status: 400 });
  });
  it('создаёт одну CRM-запись и не сбрасывает ответы при повторном сохранении участников', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT e.crm_record_id')) return { rows: [{ crm_record_id: 900 }], rowCount: 1 };
      if (sql.startsWith('SELECT user_id')) return { rows: [{ user_id: 8 }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });
    await syncMeetingCrm({ query: mocks.query }, viewer, 20, { title: 'Встреча', startAt: '2026-10-29T12:00:00Z', participantIds: [8, 8, 7] }, 90);
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).startsWith('INSERT INTO records'))).toBe(false);
    const insert = mocks.query.mock.calls.find(([sql]) => String(sql).startsWith('INSERT INTO crm_meeting_participants'))!;
    expect(insert[0]).toContain('ON CONFLICT DO NOTHING');
    expect(insert[1]).toEqual([1, 20, 8]);
    expect(mocks.notifyMany).not.toHaveBeenCalled();
  });
  it('во внутренних участниках допустимы только сотрудники, снаружи список недоступен', async () => {
    mocks.query.mockResolvedValue({ rows: [{ count: 0 }] });
    await expect(validateMeetingCrm(viewer, { title: 'План', startAt: '2027-01-02T00:00:00Z', participantIds: [17] })).rejects.toMatchObject({ status: 400 });
    expect(mocks.query.mock.calls[0]![0]).toContain("kind='staff'");
    const client = { ...viewer, isStaff: false };
    await expect(meetingParticipants(20, client)).rejects.toMatchObject({ status: 404 });
    await expect(respondToMeeting(20, client, 'accepted')).rejects.toMatchObject({ status: 404 });
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });
  it('после отзыва видимости не выдаёт участникам ни повестку, ни контакты и не принимает ответ', async () => {
    mocks.fieldRules.set('all_day', { canView: false, canEdit: false });
    mocks.query.mockResolvedValue({ rows: [{ id: 20, owner_user_id: 7, crm_record_id: 900 }], rowCount: 1 });
    await expect(meetingParticipants(20, viewer)).rejects.toMatchObject({ status: 404 });
    await expect(respondToMeeting(20, viewer, 'declined')).rejects.toMatchObject({ status: 404 });
    expect(mocks.query.mock.calls.every(([sql]) => sql.includes('SELECT e.id'))).toBe(true);
    expect(mocks.getRecord).not.toHaveBeenCalled();
  });
  it('не раскрывает участников постороннему человеку', async () => {
    mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });
    await expect(meetingParticipants(20, viewer)).rejects.toMatchObject({ status: 404 });
  });
  it('сохраняет выбранную матрицу назначений и для приглашения на встречу', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT e.crm_record_id')) return { rows: [{ crm_record_id: 900 }], rowCount: 1 };
      if (sql.startsWith('SELECT user_id')) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 1 };
    });
    await syncMeetingCrm({ query: mocks.query }, viewer, 20,
      { title: 'Встреча', startAt: '2026-10-29T12:00:00Z', participantIds: [8] }, null);
    expect(mocks.notifyMany).toHaveBeenCalledWith(1, [8], 'assigned', expect.any(String), 900, expect.anything());
  });
  it('записывает ответ только за текущего участника', async () => {
    mocks.getRecord.mockResolvedValue({ id: 900 });
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT e.id')) return { rows: [{ id: 20, owner_user_id: 2, crm_record_id: 900 }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });
    await respondToMeeting(20, viewer, 'declined');
    const update = mocks.query.mock.calls.find(([sql]) => String(sql).startsWith('UPDATE crm_meeting_participants'))!;
    expect(update[1]).toEqual([1, 20, 7, 'declined']);
  });
  it('проверяет права изменённых CRM-полей до записи календаря в CRM', async () => {
    mocks.query.mockResolvedValue({ rows: [{ crm_record_id: 900, crm_data: { location: 'Секретное место', all_day: false } }] });
    mocks.editFields.mockRejectedValue(Object.assign(new Error('Поле защищено'), { status: 403 }));
    await expect(syncMeetingCrm({ query: mocks.query }, viewer, 20,
      { title: 'Встреча', startAt: '2030-01-01T12:00:00Z', location: 'Другое место' }, null)).rejects.toMatchObject({ status: 403 });
    expect(mocks.editFields).toHaveBeenCalledWith('meeting', 'member', ['location']);
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).startsWith('UPDATE records'))).toBe(false);
  });
  it('сохраняет скрытое место при правке других параметров без передачи поля', async () => {
    mocks.query.mockImplementation(async (sql: string) => ({ rows: sql.startsWith('SELECT e.crm_record_id')
      ? [{ crm_record_id: 900, crm_data: { location: 'Секретное место', all_day: false } }] : [], rowCount: 1 }));
    await syncMeetingCrm({ query: mocks.query }, viewer, 20, { title: 'Новое название', startAt: '2030-01-01T12:00:00Z' }, null);
    expect(mocks.editFields).toHaveBeenCalledWith('meeting', 'member', []);
    const update = mocks.query.mock.calls.find(([sql]) => String(sql).startsWith('UPDATE records'))!;
    expect(JSON.parse(update[1][5])).toEqual({ location: 'Секретное место', all_day: false });
  });
  it.each(['Секретное место', 'Неверная догадка'])('не создаёт оракул равенства скрытого поля: %s', async location => {
    mocks.fieldRules = new Map([['location', { canView: false, canEdit: false }]]);
    mocks.query.mockResolvedValue({ rows: [{ crm_record_id: 900, crm_data: { location: 'Секретное место' } }] });
    await expect(syncMeetingCrm({ query: mocks.query }, viewer, 20,
      { title: 'Встреча', startAt: '2030-01-01T12:00:00Z', location }, null)).rejects.toMatchObject({ status: 403 });
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it('внутреннее сохранение полного кандидата отличает защищённое значение от введённого пользователем', async () => {
    mocks.fieldRules = new Map([['location', { canView: false, canEdit: false }]]);
    mocks.query.mockImplementation(async (sql: string) => ({ rows: sql.startsWith('SELECT e.crm_record_id')
      ? [{ crm_record_id: 900, crm_data: { location: 'Секретное место', all_day: false } }] : [], rowCount: 1 }));
    await syncMeetingCrm({ query: mocks.query }, viewer, 20,
      { title: 'Встреча', startAt: '2030-01-01T12:00:00Z', location: 'Секретное место' }, null, new Set(['title', 'startAt']));
    expect(mocks.editFields).toHaveBeenCalledWith('meeting', 'member', []);
  });
});
