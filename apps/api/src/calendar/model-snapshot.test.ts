import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ query: vi.fn(), fields: vi.fn(), read: vi.fn(), normalize: vi.fn(), provider: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query: mocks.query }, tx: vi.fn() }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1, getObjectTypeByKey: async () => null }));
vi.mock('../records.js', () => ({ recordReadScopeSql: () => '' }));
vi.mock('../user-timezone.js', () => ({ userTimezone: async () => 'UTC' }));
vi.mock('../crm/meetings.js', () => ({ validateMeetingCrm: vi.fn(), syncMeetingCrm: vi.fn(), assertMayDeleteMeeting: vi.fn(), meetingFieldPolicy: mocks.fields }));
vi.mock('./snapshot-store.js', () => ({ readExternalSnapshot: mocks.read, normalizeSnapshotWindow: mocks.normalize }));
vi.mock('./provider.js', () => ({ getCalendarProvider: mocks.provider, isCalendarConfigured: () => true }));
import { getEventsSnapshot, upcomingMeetings } from './model.js';

const viewer = { userId: 7, role: 'member' as const, isStaff: true };
const from = new Date('2030-01-01T00:00:00Z');
const to = new Date('2030-02-01T00:00:00Z');
const state = { accountId: 12, provider: 'ics', color: '#fff', status: 'pending', events: null,
  refreshing: true, lastSuccessAt: null, error: null, retryAt: null };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.normalize.mockImplementation(() => ({ from, to }));
  mocks.fields.mockResolvedValue({ location: { canView: true, canEdit: true }, allDay: { canView: true, canEdit: true } });
  mocks.query.mockResolvedValue({ rows: [{ id: 20, title: 'Местная встреча', startAt: '2030-01-10T12:00:00Z', endAt: null,
    allDay: false, location: null, recordId: null, crmRecordId: null, ownerUserId: 7 }] });
  mocks.read.mockResolvedValue({ accounts: [state], pollAfterMs: 2000 });
});

describe('снимок календаря без ожидания внешнего сервера', () => {
  it('сразу отдаёт местные встречи и явное ожидание первого снимка', async () => {
    const result = await getEventsSnapshot(viewer, from, to);
    expect(result.events.map(event => event.title)).toEqual(['Местная встреча']);
    expect(result.externalSync).toEqual({ accounts: [expect.objectContaining({ status: 'pending', refreshing: true })], pollAfterMs: 2000 });
    expect(result.externalSync.accounts[0]).not.toHaveProperty('events');
    expect(mocks.read).toHaveBeenCalledWith(viewer.userId, from, to);
    expect(mocks.provider).not.toHaveBeenCalled();
  });

  it('сохраняет предыдущие внешние события при ошибке и сортирует вместе с местными', async () => {
    mocks.read.mockResolvedValue({ accounts: [{ ...state, status: 'stale', refreshing: false, error: 'сервер недоступен',
      events: [{ id: -1, title: 'Внешняя встреча', startAt: '2030-01-09T12:00:00Z', endAt: null, allDay: false, location: null, externalId: 'ext' }] }], pollAfterMs: null });
    const result = await getEventsSnapshot(viewer, from, to, 'all', 99, { taskScope: 'user', taskUserId: 42 });
    expect(result.events.map(event => event.title)).toEqual(['Внешняя встреча', 'Местная встреча']);
    expect(result.events[0]).toMatchObject({ id: 'ext:12:-1', calendarAccountId: 12 });
    expect(result.externalSync.accounts[0]).toMatchObject({ status: 'stale', error: 'сервер недоступен' });
    expect(mocks.read).toHaveBeenCalledWith(7, from, to);
    expect(mocks.provider).not.toHaveBeenCalled();
  });

  it('ближайшие встречи: прошедшие не нужны, идущие остаются, не больше предела (#388)', async () => {
    const event = (n: number, startAt: string, endAt: string | null) =>
      ({ id: -n, title: `Внешняя ${n}`, startAt, endAt, allDay: false, location: null, externalId: `e${n}` });
    mocks.read.mockResolvedValue({ accounts: [{ ...state, events: [
      event(1, '2030-01-10T08:00:00Z', '2030-01-10T09:00:00Z'), event(2, '2030-01-10T10:00:00Z', '2030-01-10T11:30:00Z'),
      event(3, '2030-01-11T08:00:00Z', null), event(4, '2030-01-12T08:00:00Z', null),
    ] }], pollAfterMs: null });
    const items = await upcomingMeetings(viewer, new Date('2030-01-10T11:00:00Z'), 7, 3);
    expect(items.map((e) => e.title)).toEqual(['Внешняя 2', 'Местная встреча', 'Внешняя 3']);
    // Окно — с начала суток: повторный вход в тот же день не заводит снимку новый период.
    expect(mocks.read).toHaveBeenCalledWith(7, new Date('2030-01-10T00:00:00Z'), new Date('2030-01-17T00:00:00Z'));
    expect(mocks.provider).not.toHaveBeenCalled();
  });

  it('отличает успешный пустой снимок от первого ожидания', async () => {
    mocks.read.mockResolvedValue({ accounts: [{ ...state, events: [], status: 'fresh', refreshing: false }], pollAfterMs: null });
    const result = await getEventsSnapshot(viewer, from, to);
    expect(result.externalSync.accounts[0]!.status).toBe('fresh');
    expect(result.externalSync.pollAfterMs).toBeNull();
  });

  it('отклоняет слишком большое окно до любых запросов данных', async () => {
    mocks.normalize.mockImplementation(() => { throw Object.assign(new Error('Некорректный диапазон'), { status: 400 }); });
    await expect(getEventsSnapshot(viewer, from, new Date('2040-01-01T00:00:00Z'))).rejects.toMatchObject({ status: 400 });
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
  });
});
