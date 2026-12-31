import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  searchRecordsByFilter: vi.fn(),
  dayTimeZone: vi.fn(),
  overdueBefore: vi.fn(),
  userTimezone: vi.fn(),
}));

vi.mock('../records.js', () => ({ searchRecordsByFilter: mocks.searchRecordsByFilter }));
vi.mock('../overdue.js', () => ({
  dayTimeZone: mocks.dayTimeZone,
  overdueBefore: mocks.overdueBefore,
}));
vi.mock('../user-timezone.js', () => ({ userTimezone: mocks.userTimezone }));

const { listMyTasks } = await import('../my-tasks.js');

const viewer = { userId: 5, role: 'member' as const, isStaff: true };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.searchRecordsByFilter.mockResolvedValue({ data: [], meta: { total: 0 } });
  mocks.userTimezone.mockResolvedValue('Europe/Berlin');
  mocks.dayTimeZone.mockResolvedValue('Europe/Berlin');
});

describe('listMyTasks: границы today и week в дни перехода DST (#589)', () => {
  it('передаёт явный timeZone в myTasksFilter на 23-часовые и 25-часовые сутки', async () => {
    await listMyTasks(viewer, {
      due: 'today',
      limit: 10,
      now: new Date('2026-03-29T10:00:00.000Z'),
      timeZone: 'Europe/Berlin',
    });
    expect(mocks.searchRecordsByFilter).toHaveBeenLastCalledWith(
      viewer,
      expect.objectContaining({
        filter: {
          logic: 'AND',
          items: [
            { field: 'lifeState', op: 'eq', value: 'open' },
            { field: 'dueAt', op: 'gte', value: '2026-03-28T23:00:00.000Z' },
            { field: 'dueAt', op: 'lt', value: '2026-03-29T22:00:00.000Z' },
          ],
        },
      }),
    );

    await listMyTasks(viewer, {
      due: 'today',
      limit: 10,
      now: new Date('2026-10-25T10:00:00.000Z'),
      timeZone: 'Europe/Berlin',
    });
    expect(mocks.searchRecordsByFilter).toHaveBeenLastCalledWith(
      viewer,
      expect.objectContaining({
        filter: {
          logic: 'AND',
          items: [
            { field: 'lifeState', op: 'eq', value: 'open' },
            { field: 'dueAt', op: 'gte', value: '2026-10-24T22:00:00.000Z' },
            { field: 'dueAt', op: 'lt', value: '2026-10-25T23:00:00.000Z' },
          ],
        },
      }),
    );
  });

  it('без явного timeZone использует dayTimeZone() вместе с overdueBefore()', async () => {
    mocks.overdueBefore.mockResolvedValue(new Date('2026-10-24T22:00:00.000Z'));
    await listMyTasks(viewer, {
      due: 'week',
      limit: 10,
      now: new Date('2026-10-25T10:00:00.000Z'),
    });
    expect(mocks.dayTimeZone).toHaveBeenCalledTimes(1);
    expect(mocks.searchRecordsByFilter).toHaveBeenLastCalledWith(
      viewer,
      expect.objectContaining({
        filter: {
          logic: 'AND',
          items: [
            { field: 'lifeState', op: 'eq', value: 'open' },
            { field: 'dueAt', op: 'gte', value: '2026-10-24T22:00:00.000Z' },
            { field: 'dueAt', op: 'lt', value: '2026-10-31T23:00:00.000Z' },
          ],
        },
      }),
    );
  });

  it('при некорректном opts.timeZone не падает в zonedParts и откатывается на пояс пользователя/аккаунта', async () => {
    mocks.overdueBefore.mockResolvedValue(new Date('2026-10-24T22:00:00.000Z'));
    await expect(listMyTasks(viewer, {
      due: 'today',
      limit: 10,
      now: new Date('2026-10-25T10:00:00.000Z'),
      timeZone: 'Invalid/Timezone',
    })).resolves.toMatchObject({ total: 0, data: [] });

    expect(mocks.userTimezone).toHaveBeenCalledWith(viewer.userId);
    expect(mocks.overdueBefore).toHaveBeenCalledWith(new Date('2026-10-25T10:00:00.000Z'));
  });
});
