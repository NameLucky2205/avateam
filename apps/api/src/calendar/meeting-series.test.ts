import type { PoolClient } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pool } from '../db.js';
import { createMeeting } from './model.js';
import { additionalMeetings, meetingRepeatSchema } from './meeting-series.js';

const mocks = vi.hoisted(() => ({ validate: vi.fn(), sync: vi.fn(), zone: vi.fn() }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1, getObjectTypeByKey: vi.fn() }));
vi.mock('../records.js', () => ({ recordReadScopeSql: () => '' }));
vi.mock('../user-timezone.js', () => ({ userTimezone: mocks.zone }));
vi.mock('../crm/meetings.js', () => ({
  validateMeetingCrm: mocks.validate, syncMeetingCrm: mocks.sync, assertMayDeleteMeeting: vi.fn(),
  meetingFieldPolicy: async () => ({ location: { canView: false, canEdit: false }, allDay: { canView: true, canEdit: true } }),
}));

const daily = { frequency: 'daily', count: 3 } as const;

describe('повтор в личном поясе календаря', () => {
  it('проверяет общее число встреч и допустимые виды повтора', () => {
    for (const count of [1, 2.5, 13, '3']) expect(meetingRepeatSchema.safeParse({ ...daily, count }).success).toBe(false);
    expect(meetingRepeatSchema.safeParse({ ...daily, count: 12 }).success).toBe(true);
    expect(meetingRepeatSchema.safeParse({ ...daily, frequency: 'hourly' }).success).toBe(false);
  });

  it('при переходе на летнее время сохраняет часы и минуты начала и окончания', () => {
    const first = { startAt: '2026-03-28T08:30:00Z', endAt: '2026-03-28T09:30:00Z' };
    expect(additionalMeetings(first, false, 'Europe/Berlin', daily)).toEqual([
      { startAt: '2026-03-29T07:30:00.000Z', endAt: '2026-03-29T08:30:00.000Z' },
      { startAt: '2026-03-30T07:30:00.000Z', endAt: '2026-03-30T08:30:00.000Z' },
    ]);
  });

  it('после последнего дня февраля возвращается к 31 числу, сохраняя число занятых дней', () => {
    const first = { startAt: '2028-01-31T00:00:00Z', endAt: '2028-02-02T00:00:00Z' };
    expect(additionalMeetings(first, true, 'Asia/Yakutsk', { frequency: 'monthly', count: 3 })).toEqual([
      { startAt: '2028-02-29T00:00:00.000Z', endAt: '2028-03-02T00:00:00.000Z' },
      { startAt: '2028-03-31T00:00:00.000Z', endAt: '2028-04-02T00:00:00.000Z' },
    ]);
  });
});

describe('серия встреч и связанные записи CRM', () => {
  const viewer = { userId: 7, role: 'member' as const, isStaff: true };
  const input = {
    title: 'Планёрка', startAt: '2026-10-19T15:00:00Z', endAt: null, allDay: true,
    recordId: 21, participantIds: [17],
  };
  const client = { query: vi.fn(), release: vi.fn() };
  const statements = () => client.query.mock.calls.map(([sql]) => sql.trim().split(' ')[0]);

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.zone.mockResolvedValue('Asia/Yakutsk');
    mocks.sync.mockResolvedValue(81);
    // Настоящая обёртка tx, но вместо соединения с PostgreSQL — журнал команд.
    vi.spyOn(pool, 'connect').mockResolvedValue(client as unknown as PoolClient);
    vi.spyOn(pool, 'query').mockRejectedValue(new Error('Запрос вне транзакции'));
    let id = 0;
    client.query.mockImplementation(async (sql: string, args?: unknown[]) => {
      if (!sql.includes('INSERT INTO calendar_events')) return { rows: [] };
      const [, ownerUserId, title, startAt, endAt, allDay, , recordId] = args!;
      return { rows: [{ id: ++id, ownerUserId, title, startAt, endAt, allDay, location: 'скрыто', recordId }] };
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('возвращает первую встречу, связывает каждую с CRM и передаёт всех участников в одну транзакцию', async () => {
    const event = await createMeeting(viewer, input, { repeat: { frequency: 'weekly', count: 3 } });
    expect(event).toMatchObject({ id: 'meeting:1', startAt: '2026-10-19T15:00:00.000Z', endAt: null, location: null });
    expect(mocks.validate).toHaveBeenCalledWith(viewer, input);
    expect(statements()).toEqual(['BEGIN', 'INSERT', 'INSERT', 'INSERT', 'COMMIT']);
    expect(mocks.sync.mock.calls.map((call) => call[3].startAt)).toEqual([
      '2026-10-20T00:00:00.000Z', '2026-10-27T00:00:00.000Z', '2026-11-03T00:00:00.000Z',
    ]);
    for (const id of [1, 2, 3]) {
      expect(mocks.sync).toHaveBeenCalledWith(client, viewer, id, expect.objectContaining({ participantIds: [17], endAt: null }), 21);
    }
  });

  it('откатывает всю серию, если CRM запрещает вторую запись', async () => {
    mocks.sync.mockResolvedValueOnce(81).mockRejectedValueOnce(new Error('Поле недоступно'));
    await expect(createMeeting(viewer, input, { repeat: daily })).rejects.toThrow('Поле недоступно');
    expect(statements()).toEqual(['BEGIN', 'INSERT', 'INSERT', 'ROLLBACK']);
    expect(client.release).toHaveBeenCalledOnce();
  });

  it('не начинает запись при недоступной связи или несуществующем времени', async () => {
    mocks.validate.mockRejectedValueOnce(new Error('Недоступная запись'));
    await expect(createMeeting(viewer, input, { repeat: daily })).rejects.toThrow('Недоступная запись');
    mocks.zone.mockResolvedValue('Europe/Berlin');
    const badTime = { ...input, startAt: '2026-03-28T01:30:00Z', allDay: false };
    await expect(createMeeting(viewer, badTime, { repeat: daily })).rejects.toThrow('перевода часов');
    expect(pool.connect).not.toHaveBeenCalled();
  });

  it('без повтора сохраняет ровно одну встречу', async () => {
    await createMeeting(viewer, input);
    expect(statements()).toEqual(['BEGIN', 'INSERT', 'COMMIT']);
  });
});
