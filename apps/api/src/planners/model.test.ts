import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zonedParts } from '@avateam/shared';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  bypassQuery: vi.fn(),
  accountId: vi.fn(async () => 1),
  accountTimezone: vi.fn(async () => 'UTC'),
  createRecord: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  bypassQuery: mocks.bypassQuery,
  runWithAccount: async (_acc: number, fn: () => unknown) => fn(),
}));

vi.mock('../metamodel.js', () => ({
  accountId: mocks.accountId,
  accountTimezone: mocks.accountTimezone,
}));

vi.mock('../records.js', () => ({
  createRecord: mocks.createRecord,
}));

import { finishRecordCreation, type CreationRecord } from '../records/creation-hook.js';
import {
  computeNextPlannerRun,
  createPlanner,
  runDuePlanner,
  updatePlanner,
  withPlannerMonthlyAnchor,
  type Planner,
  type PlannerSchedule,
} from './model.js';

function makePlanner(overrides: Partial<Planner> = {}): Planner {
  return {
    id: 10,
    name: 'Ежедневный отчёт',
    objectTypeId: 2,
    objectTypeKey: 'task',
    objectTypeName: 'Задача',
    template: { title: 'Отчёт' },
    schedule: { freq: 'daily', interval: 1 },
    nextRunAt: '2027-05-01T00:00:00.000Z',
    lastRunAt: null,
    retryAt: null,
    lastFailedAt: null,
    failedAttempts: 0,
    isActive: true,
    createdBy: 7,
    createdAt: '2027-04-01T00:00:00.000Z',
    updatedAt: '2027-04-01T00:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  mocks.accountId.mockResolvedValue(1);
  mocks.accountTimezone.mockResolvedValue('UTC');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('planners: часовой пояс и DST (#654)', () => {
  it('Asia/Yakutsk: ежемесячный запуск 1-го в 01:00 идёт 1 мая → 1 июн → 1 июл → 1 авг без пропусков', () => {
    const tz = 'Asia/Yakutsk';
    let cur = new Date('2027-05-01T01:00:00+09:00');
    let sched: PlannerSchedule = { freq: 'monthly', interval: 1 };

    const months: Array<{ year: number; month: number; day: number; hour: number }> = [];
    for (let i = 0; i < 3; i += 1) {
      const res = computeNextPlannerRun(cur, sched, tz, new Date(cur.getTime() + 5_000));
      cur = res.nextRunAt;
      sched = res.schedule;
      const p = zonedParts(cur, tz);
      months.push({ year: p.year, month: p.month, day: p.day, hour: p.hour });
    }

    expect(sched).toEqual({ freq: 'monthly', interval: 1, monthDay: 1 });
    expect(months).toEqual([
      { year: 2027, month: 6, day: 1, hour: 1 },
      { year: 2027, month: 7, day: 1, hour: 1 },
      { year: 2027, month: 8, day: 1, hour: 1 },
    ]);
  });

  it('Europe/Berlin и America/New_York: ежедневный запуск сохраняет местный час при переходе DST', () => {
    const berlin = computeNextPlannerRun(
      new Date('2027-03-27T07:00:00+01:00'),
      { freq: 'daily', interval: 1 },
      'Europe/Berlin',
      new Date('2027-03-27T07:00:10+01:00'),
    );
    expect(zonedParts(berlin.nextRunAt, 'Europe/Berlin')).toMatchObject({
      year: 2027, month: 3, day: 28, hour: 7, minute: 0,
    });
    expect(berlin.nextRunAt.toISOString()).toBe('2027-03-28T05:00:00.000Z');

    const ny = computeNextPlannerRun(
      new Date('2027-03-13T09:00:00-05:00'),
      { freq: 'daily', interval: 1 },
      'America/New_York',
      new Date('2027-03-13T09:00:10-05:00'),
    );
    expect(zonedParts(ny.nextRunAt, 'America/New_York')).toMatchObject({
      year: 2027, month: 3, day: 14, hour: 9, minute: 0,
    });
    expect(ny.nextRunAt.toISOString()).toBe('2027-03-14T13:00:00.000Z');
  });
});

describe('planners: anchorDay для monthly (#653)', () => {
  it('createPlanner сохраняет monthDay в часовом поясе аккаунта только для monthly', async () => {
    mocks.accountTimezone.mockResolvedValue('Asia/Yakutsk');
    let insertedSchedule: string | undefined;
    mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT id FROM object_types')) return { rows: [{ id: 2 }] };
      if (sql.includes('INSERT INTO planners')) {
        insertedSchedule = String(params?.[4]);
        return { rows: [{ id: 42 }] };
      }
      if (sql.includes('FROM planners p')) {
        return {
          rows: [makePlanner({
            id: 42,
            schedule: JSON.parse(insertedSchedule ?? '{}') as PlannerSchedule,
            nextRunAt: '2027-01-30T16:00:00.000Z',
          })],
        };
      }
      return { rows: [] };
    });

    // 2027-01-31 01:00 по Якутску = 2027-01-30 16:00 UTC → monthDay обязан быть 31, а не 30.
    const monthly = await createPlanner({
      name: 'Конец месяца',
      objectTypeKey: 'task',
      schedule: { freq: 'monthly', interval: 1 },
      nextRunAt: '2027-01-31T01:00:00+09:00',
    });
    expect(JSON.parse(insertedSchedule!)).toEqual({ freq: 'monthly', interval: 1, monthDay: 31 });
    expect(monthly.schedule).toEqual({ freq: 'monthly', interval: 1, monthDay: 31 });

    // Для daily поле monthDay не добавляется.
    await createPlanner({
      name: 'Ежедневно',
      objectTypeKey: 'task',
      schedule: { freq: 'daily', interval: 1 },
      nextRunAt: '2027-01-31T01:00:00+09:00',
    });
    expect(JSON.parse(insertedSchedule!)).toEqual({ freq: 'daily', interval: 1 });
  });

  it('31 января → 28 февраля → 31 марта → 30 апреля даже если в БД старый ряд без monthDay', async () => {
    mocks.accountTimezone.mockResolvedValue('Asia/Yakutsk');
    vi.useFakeTimers();

    const updates: Array<{ nextRunAt: string; schedule: PlannerSchedule }> = [];
    mocks.createRecord.mockImplementation(async (input: CreationRecord) => {
      const fakeClient = {
        query: vi.fn(async (_sql: string, params: unknown[]) => {
          updates.push({
            nextRunAt: String(params[4]),
            schedule: JSON.parse(String(params[5])) as PlannerSchedule,
          });
          return { rowCount: 1 };
        }),
      };
      await input[finishRecordCreation]?.(fakeClient as never, 100);
      return { id: 100 };
    });

    // Шаг 1: старая строка без monthDay на 31 января 01:00 Yakutsk
    let nextAt = new Date('2027-01-31T01:00:00+09:00');
    let sched: PlannerSchedule = { freq: 'monthly', interval: 1 };

    for (let step = 0; step < 3; step += 1) {
      vi.setSystemTime(new Date(nextAt.getTime() + 10_000));
      const ok = await runDuePlanner({
        id: 10,
        account_id: 1,
        object_type_key: 'task',
        template: { title: 'Месячный' },
        schedule: sched,
        next_run_at: nextAt,
        expected_at: nextAt.toISOString(),
        revision: '2027-01-01 00:00:00+00',
        created_by: 7,
      });
      expect(ok).toBe(true);
      const last = updates[updates.length - 1]!;
      nextAt = new Date(last.nextRunAt);
      sched = last.schedule;
    }

    expect(updates.map((u) => zonedParts(new Date(u.nextRunAt), 'Asia/Yakutsk'))).toEqual([
      { year: 2027, month: 2, day: 28, hour: 1, minute: 0, second: 0 },
      { year: 2027, month: 3, day: 31, hour: 1, minute: 0, second: 0 },
      { year: 2027, month: 4, day: 30, hour: 1, minute: 0, second: 0 },
    ]);
    expect(updates.every((u) => u.schedule.monthDay === 31)).toBe(true);
  });

  it('updatePlanner сохраняет monthDay при смене интервала и обновляет при явной смене nextRunAt', async () => {
    mocks.accountTimezone.mockResolvedValue('Asia/Yakutsk');
    let lastUpdateParams: unknown[] | undefined;
    const current = makePlanner({
      schedule: { freq: 'monthly', interval: 1, monthDay: 31 },
      nextRunAt: '2027-02-27T16:00:00.000Z', // 28 фев 01:00 по Якутску
    });

    mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('UPDATE planners SET')) {
        lastUpdateParams = params;
        return { rowCount: 1 };
      }
      return { rows: [current] };
    });

    // Смена интервала без новой даты не теряет anchorDay=31 (даже стоя на 28 февраля).
    await updatePlanner(10, { schedule: { freq: 'monthly', interval: 2 } });
    expect(JSON.parse(String(lastUpdateParams?.[0]))).toEqual({ freq: 'monthly', interval: 2, monthDay: 31 });

    // Явная смена nextRunAt переносит anchorDay на новую местную дату (15-е число).
    await updatePlanner(10, { nextRunAt: '2027-03-15T01:00:00+09:00' });
    expect(JSON.parse(String(lastUpdateParams?.[0]))).toEqual({ freq: 'monthly', interval: 1, monthDay: 15 });
  });

  it('withPlannerMonthlyAnchor отбрасывает monthDay для daily/weekly', () => {
    expect(withPlannerMonthlyAnchor(
      { freq: 'daily', interval: 1, monthDay: 31 },
      new Date('2027-01-31T00:00:00Z'),
      'UTC',
    )).toEqual({ freq: 'daily', interval: 1 });
  });
});

describe('planners: снятие с паузы и восстановление после простоя воркера (#505)', () => {
  it('повторное включение приостановленного планировщика переносит устаревший next_run_at за now', async () => {
    mocks.accountTimezone.mockResolvedValue('Asia/Yakutsk');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-05-11T10:30:00+09:00'));

    const paused = makePlanner({
      isActive: false,
      schedule: { freq: 'daily', interval: 1 },
      nextRunAt: '2027-05-01T09:00:00+09:00',
    });

    let updateSql = '';
    let updateParams: unknown[] = [];
    mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('UPDATE planners SET')) {
        updateSql = sql;
        updateParams = params ?? [];
        return { rowCount: 1 };
      }
      if (updateSql) {
        return {
          rows: [{ ...paused, isActive: true, nextRunAt: String(updateParams[0]) }],
        };
      }
      return { rows: [paused] };
    });

    const updated = await updatePlanner(10, { isActive: true });

    expect(updateSql).toContain('next_run_at=');
    expect(updateSql).toContain('is_active=');
    expect(zonedParts(new Date(updated.nextRunAt), 'Asia/Yakutsk')).toEqual({
      year: 2027, month: 5, day: 12, hour: 9, minute: 0, second: 0,
    });
    expect(new Date(updated.nextRunAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('повторное включение с будущим next_run_at или с явным nextRunAt сохраняет заданный срок', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-05-11T10:30:00Z'));

    const futurePaused = makePlanner({
      isActive: false,
      nextRunAt: '2027-05-20T09:00:00.000Z',
    });
    let updateSql = '';
    let updateParams: unknown[] = [];
    mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('UPDATE planners SET')) {
        updateSql = sql;
        updateParams = params ?? [];
        return { rowCount: 1 };
      }
      return { rows: [futurePaused] };
    });

    await updatePlanner(10, { isActive: true });
    expect(updateSql).not.toContain('next_run_at=');

    // Если передан явный nextRunAt, уважаем его.
    const explicit = '2027-05-11T10:00:00.000Z';
    await updatePlanner(10, { isActive: true, nextRunAt: explicit });
    expect(updateSql).toContain('next_run_at=');
    expect(updateParams[0]).toBe(explicit);
  });

  it('runDuePlanner после 10-дневного простоя воркера создаёт 1 запись и ставит next_run_at строго > now', async () => {
    mocks.accountTimezone.mockResolvedValue('Asia/Yakutsk');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-05-11T10:30:00+09:00'));

    let writtenNextRunAt = '';
    mocks.createRecord.mockImplementation(async (input: CreationRecord) => {
      const fakeClient = {
        query: vi.fn(async (_sql: string, params: unknown[]) => {
          writtenNextRunAt = String(params[4]);
          return { rowCount: 1 };
        }),
      };
      await input[finishRecordCreation]?.(fakeClient as never, 777);
      return { id: 777 };
    });

    const ok = await runDuePlanner({
      id: 10,
      account_id: 1,
      object_type_key: 'task',
      template: { title: 'После простоя', dueOffsetDays: 2 },
      schedule: { freq: 'daily', interval: 1 },
      next_run_at: new Date('2027-05-01T09:00:00+09:00'),
      expected_at: '2027-05-01 00:00:00+00',
      revision: '2027-05-01 00:00:00+00',
      created_by: 7,
    });

    expect(ok).toBe(true);
    expect(mocks.createRecord).toHaveBeenCalledTimes(1);
    expect(zonedParts(new Date(writtenNextRunAt), 'Asia/Yakutsk')).toEqual({
      year: 2027, month: 5, day: 12, hour: 9, minute: 0, second: 0,
    });
    expect(new Date(writtenNextRunAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('при ошибке createRecord runDuePlanner не сдвигает next_run_at и ставит retry_at', async () => {
    mocks.accountTimezone.mockResolvedValue('Asia/Yakutsk');
    mocks.createRecord.mockRejectedValueOnce(new Error('FK violation'));
    mocks.query.mockResolvedValueOnce({ rowCount: 1 });

    const ok = await runDuePlanner({
      id: 10,
      account_id: 1,
      object_type_key: 'task',
      template: { title: 'Сбой' },
      schedule: { freq: 'daily', interval: 1 },
      next_run_at: new Date('2027-05-01T09:00:00+09:00'),
      expected_at: '2027-05-01 00:00:00+00',
      revision: '2027-05-01 00:00:00+00',
      created_by: 7,
    });

    expect(ok).toBe(false);
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(String(mocks.query.mock.calls[0]?.[0])).toContain("retry_at=now()+interval '60 seconds'");
  });

  it('отклоняет некорректный monthDay (0 или 32) с кодом 400', async () => {
    mocks.query.mockResolvedValue({ rows: [{ id: 2 }] });
    await expect(createPlanner({
      name: 'Кривой день',
      objectTypeKey: 'task',
      schedule: { freq: 'monthly', interval: 1, monthDay: 32 },
    })).rejects.toMatchObject({ status: 400 });
  });
});
