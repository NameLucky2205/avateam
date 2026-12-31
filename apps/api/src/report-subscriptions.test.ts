import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zonedParts } from '@avateam/shared';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  bypassQuery: vi.fn(),
  accountId: vi.fn(async () => 1),
  accountTimezone: vi.fn(async () => 'UTC'),
  sendMessage: vi.fn(),
  runReport: vi.fn(),
  resolveReportConfig: vi.fn(),
  reportToHtml: vi.fn(() => '<p>report</p>'),
  reportToText: vi.fn(() => 'report'),
  can: vi.fn(async () => true),
  viewableObjectTypeIds: vi.fn(async () => [1]),
}));

vi.mock('./db.js', () => ({
  pool: { query: mocks.query },
  bypassQuery: mocks.bypassQuery,
  runWithAccount: async (_acc: number, fn: () => unknown) => fn(),
}));

vi.mock('./metamodel.js', () => ({
  accountId: mocks.accountId,
  accountTimezone: mocks.accountTimezone,
}));

vi.mock('./permission-context.js', () => ({
  runWithActorPermissions: async (_id: number, fn: () => unknown) => fn(),
  runWithPermissionRole: async (_id: number, fn: () => unknown) => fn(),
}));

vi.mock('./permissions.js', () => ({
  can: mocks.can,
  viewableObjectTypeIds: mocks.viewableObjectTypeIds,
}));

vi.mock('./reports.js', () => ({
  runReport: mocks.runReport,
  visibleReportDefinitions: vi.fn(async () => new Set()),
}));

vi.mock('./reports-resolve.js', () => ({
  resolveReportConfig: mocks.resolveReportConfig,
}));

vi.mock('./reports-export.js', () => ({
  reportToHtml: mocks.reportToHtml,
  reportToText: mocks.reportToText,
}));

vi.mock('./email/model.js', () => ({
  sendMessage: mocks.sendMessage,
}));

import {
  computeNextSubscriptionRun,
  createSubscription,
  deliverSubscription,
  setSubscriptionActive,
  subscriptionInputSchema,
  tickReportSubscriptions,
  type SubscriptionSchedule,
} from './report-subscriptions.js';

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  mocks.accountId.mockResolvedValue(1);
  mocks.accountTimezone.mockResolvedValue('UTC');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('report-subscriptions: часовой пояс и DST (#654)', () => {
  it('схема принимает startAt со смещением часового пояса (+09:00)', () => {
    const parsed = subscriptionInputSchema.parse({
      reportId: 5,
      recipients: ['boss@example.com'],
      schedule: { freq: 'monthly', interval: 1 },
      startAt: '2027-05-01T01:00:00+09:00',
    });
    expect(parsed.startAt).toBe('2027-05-01T01:00:00+09:00');
  });

  it('Asia/Yakutsk: ежемесячная рассылка 1-го в 01:00 не пропускает июнь и не дублируется в мае/июле', () => {
    const tz = 'Asia/Yakutsk';
    let cur = new Date('2027-05-01T01:00:00+09:00');
    let sched: SubscriptionSchedule = { freq: 'monthly', interval: 1 };

    const dates: Array<{ year: number; month: number; day: number; hour: number }> = [];
    for (let i = 0; i < 3; i += 1) {
      const res = computeNextSubscriptionRun(cur, sched, tz, new Date(cur.getTime() + 5_000));
      cur = res.nextRunAt;
      sched = res.schedule;
      const p = zonedParts(cur, tz);
      dates.push({ year: p.year, month: p.month, day: p.day, hour: p.hour });
    }

    expect(sched).toEqual({ freq: 'monthly', interval: 1, monthDay: 1 });
    expect(dates).toEqual([
      { year: 2027, month: 6, day: 1, hour: 1 },
      { year: 2027, month: 7, day: 1, hour: 1 },
      { year: 2027, month: 8, day: 1, hour: 1 },
    ]);
  });

  it('createSubscription без startAt сдвигает первый запуск в поясе аккаунта (DST Europe/Berlin)', async () => {
    mocks.accountTimezone.mockResolvedValue('Europe/Berlin');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-03-27T07:00:00+01:00'));

    let insertedNextRunAt = '';
    let insertedSchedule = '';
    mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT id FROM reports')) return { rows: [{ id: 5 }] };
      if (sql.includes('INSERT INTO report_subscriptions')) {
        insertedSchedule = String(params?.[3]);
        insertedNextRunAt = String(params?.[4]);
        return { rows: [{ id: 99 }] };
      }
      return {
        rows: [{
          id: 99,
          reportId: 5,
          reportName: 'Отчёт',
          recipients: ['boss@example.com'],
          schedule: JSON.parse(insertedSchedule),
          nextRunAt: insertedNextRunAt,
          lastRunAt: null,
          lastError: null,
          isActive: true,
        }],
      };
    });

    const sub = await createSubscription({
      reportId: 5,
      recipients: ['boss@example.com'],
      schedule: { freq: 'daily', interval: 1 },
    }, 7);

    expect(JSON.parse(insertedSchedule)).toEqual({ freq: 'daily', interval: 1 });
    expect(zonedParts(new Date(sub.nextRunAt), 'Europe/Berlin')).toMatchObject({
      year: 2027, month: 3, day: 28, hour: 7, minute: 0,
    });
    expect(sub.nextRunAt).toBe('2027-03-28T05:00:00.000Z');
  });
});

describe('report-subscriptions: anchorDay для monthly (#653)', () => {
  it('createSubscription без startAt 31 января ставит первый запуск на 28 фев и якорит monthDay=31', async () => {
    mocks.accountTimezone.mockResolvedValue('Asia/Yakutsk');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-31T01:00:00+09:00'));

    let insertedNextRunAt = '';
    let insertedSchedule = '';
    mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT id FROM reports')) return { rows: [{ id: 5 }] };
      if (sql.includes('INSERT INTO report_subscriptions')) {
        insertedSchedule = String(params?.[3]);
        insertedNextRunAt = String(params?.[4]);
        return { rows: [{ id: 101 }] };
      }
      return {
        rows: [{
          id: 101,
          reportId: 5,
          reportName: 'Месячный',
          recipients: ['boss@example.com'],
          schedule: JSON.parse(insertedSchedule),
          nextRunAt: insertedNextRunAt,
          lastRunAt: null,
          lastError: null,
          isActive: true,
        }],
      };
    });

    const created = await createSubscription({
      reportId: 5,
      recipients: ['boss@example.com'],
      schedule: { freq: 'monthly', interval: 1 },
    }, 7);

    expect(created.schedule).toEqual({ freq: 'monthly', interval: 1, monthDay: 31 });
    expect(zonedParts(new Date(created.nextRunAt), 'Asia/Yakutsk')).toMatchObject({
      year: 2027, month: 2, day: 28, hour: 1, minute: 0,
    });

    // Следующий шаг после 28 февраля возвращается на 31 марта!
    const mar = computeNextSubscriptionRun(
      new Date(created.nextRunAt),
      created.schedule,
      'Asia/Yakutsk',
      new Date('2027-02-28T01:00:10+09:00'),
    );
    expect(zonedParts(mar.nextRunAt, 'Asia/Yakutsk')).toMatchObject({
      year: 2027, month: 3, day: 31, hour: 1, minute: 0,
    });
  });

  it('tickReportSubscriptions сохраняет monthDay и возвращает 31 марта после 28 февраля', async () => {
    mocks.accountTimezone.mockResolvedValue('Asia/Yakutsk');
    vi.useFakeTimers();

    const claimedUpdates: Array<{ nextRunAt: string; schedule: SubscriptionSchedule }> = [];
    let currentNext = '2027-01-31T01:00:00+09:00';
    let currentSched: SubscriptionSchedule = { freq: 'monthly', interval: 1 };

    mocks.resolveReportConfig.mockResolvedValue({ objectTypeKey: 'task' });
    mocks.runReport.mockResolvedValue({ rows: [] });
    mocks.sendMessage.mockResolvedValue(undefined);

    for (let i = 0; i < 3; i += 1) {
      vi.setSystemTime(new Date(new Date(currentNext).getTime() + 10_000));
      mocks.bypassQuery.mockResolvedValueOnce({
        rows: [{
          id: 50,
          account_id: 1,
          report_id: 5,
          report_name: 'Сводка',
          config: { objectTypeKey: 'task' },
          recipients: ['boss@example.com'],
          schedule: currentSched,
          next_run_at: currentNext,
          created_by: 7,
        }],
      });
      mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
        if (sql.includes('SET next_run_at = $1, schedule = $2')) {
          claimedUpdates.push({
            nextRunAt: String(params?.[0]),
            schedule: JSON.parse(String(params?.[1])) as SubscriptionSchedule,
          });
          return { rowCount: 1, rows: [] };
        }
        if (sql.includes('FROM report_subscriptions s JOIN reports r')) {
          return {
            rows: [{
              id: 50,
              account_id: 1,
              report_id: 5,
              report_name: 'Сводка',
              config: { objectTypeKey: 'task' },
              recipients: ['boss@example.com'],
              schedule: currentSched,
              next_run_at: currentNext,
              created_by: 7,
            }],
          };
        }
        if (sql.includes('FROM users')) {
          return { rows: [{ role: 'admin', isStaff: true }] };
        }
        return { rowCount: 1, rows: [] };
      });

      await tickReportSubscriptions();
      const last = claimedUpdates[claimedUpdates.length - 1]!;
      currentNext = last.nextRunAt;
      currentSched = last.schedule;
    }

    expect(claimedUpdates.map((u) => zonedParts(new Date(u.nextRunAt), 'Asia/Yakutsk'))).toEqual([
      { year: 2027, month: 2, day: 28, hour: 1, minute: 0, second: 0 },
      { year: 2027, month: 3, day: 31, hour: 1, minute: 0, second: 0 },
      { year: 2027, month: 4, day: 30, hour: 1, minute: 0, second: 0 },
    ]);
    expect(claimedUpdates.every((u) => u.schedule.monthDay === 31)).toBe(true);
  });
});

describe('report-subscriptions: защита от лавины после паузы/простоя (#505)', () => {
  it('setSubscriptionActive(id, true) переносит устаревший next_run_at за now', async () => {
    mocks.accountTimezone.mockResolvedValue('Asia/Yakutsk');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-05-11T10:30:00+09:00'));

    let updatedNext = '';
    mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT is_active AS "isActive"')) {
        return {
          rows: [{
            isActive: false,
            schedule: { freq: 'daily', interval: 1 },
            nextRunAt: '2027-05-01T09:00:00+09:00',
          }],
        };
      }
      if (sql.includes('SET is_active = TRUE, next_run_at = $1')) {
        updatedNext = String(params?.[0]);
        return { rowCount: 1 };
      }
      return { rowCount: 0 };
    });

    expect(await setSubscriptionActive(50, true)).toBe(true);
    expect(zonedParts(new Date(updatedNext), 'Asia/Yakutsk')).toEqual({
      year: 2027, month: 5, day: 12, hour: 9, minute: 0, second: 0,
    });
    expect(new Date(updatedNext).getTime()).toBeGreaterThan(Date.now());
  });

  it('tickReportSubscriptions после 10-дневного простоя переносит next_run_at строго за now за один тик', async () => {
    mocks.accountTimezone.mockResolvedValue('Asia/Yakutsk');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-05-11T10:30:00+09:00'));

    mocks.resolveReportConfig.mockResolvedValue({ objectTypeKey: 'task' });
    mocks.runReport.mockResolvedValue({ rows: [] });
    mocks.sendMessage.mockResolvedValue(undefined);
    mocks.bypassQuery.mockResolvedValueOnce({
      rows: [{
        id: 51,
        account_id: 1,
        report_id: 5,
        report_name: 'Сводка',
        config: { objectTypeKey: 'task' },
        recipients: ['boss@example.com'],
        schedule: { freq: 'daily', interval: 1 },
        next_run_at: '2027-05-01T09:00:00+09:00',
        created_by: 7,
      }],
    });

    let claimedNext = '';
    mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('SET next_run_at = $1, schedule = $2')) {
        claimedNext = String(params?.[0]);
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('FROM report_subscriptions s JOIN reports r')) {
        return {
          rows: [{
            id: 51,
            account_id: 1,
            report_id: 5,
            report_name: 'Сводка',
            config: { objectTypeKey: 'task' },
            recipients: ['boss@example.com'],
            schedule: { freq: 'daily', interval: 1 },
            next_run_at: claimedNext,
            created_by: 7,
          }],
        };
      }
      if (sql.includes('FROM users')) return { rows: [{ role: 'admin', isStaff: true }] };
      return { rowCount: 1, rows: [] };
    });

    await tickReportSubscriptions();

    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    expect(zonedParts(new Date(claimedNext), 'Asia/Yakutsk')).toEqual({
      year: 2027, month: 5, day: 12, hour: 9, minute: 0, second: 0,
    });
    expect(new Date(claimedNext).getTime()).toBeGreaterThan(Date.now());
  });

  it('#502: после 5-дневной паузы повторное включение переносит next_run_at в будущее и следующий тик не шлёт дублей', async () => {
    mocks.accountTimezone.mockResolvedValue('Europe/Moscow');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-05-06T12:00:00+03:00'));

    let storedNext = '2027-05-01T09:00:00+03:00';
    let storedActive = false;
    mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT is_active AS "isActive"')) {
        return {
          rows: [{
            isActive: storedActive,
            schedule: { freq: 'daily', interval: 1 },
            nextRunAt: storedNext,
          }],
        };
      }
      if (sql.includes('SET is_active = TRUE, next_run_at = $1')) {
        storedNext = String(params?.[0]);
        storedActive = true;
        return { rowCount: 1 };
      }
      return { rowCount: 0 };
    });

    expect(await setSubscriptionActive(77, true)).toBe(true);
    expect(storedActive).toBe(true);
    expect(new Date(storedNext).getTime()).toBeGreaterThan(Date.now());
    expect(zonedParts(new Date(storedNext), 'Europe/Moscow')).toEqual({
      year: 2027, month: 5, day: 7, hour: 9, minute: 0, second: 0,
    });

    // Сразу после повторного включения свип не видит подписку просроченной и не шлёт писем.
    mocks.bypassQuery.mockResolvedValueOnce({ rows: [] });
    await tickReportSubscriptions();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('#742: deliverSubscription передаёт вычисляемые колонки effective.formulas и resolved timeZone в reportToHtml и reportToText', async () => {
    mocks.accountTimezone.mockResolvedValue('Asia/Yakutsk');
    const formulas = [{ name: 'QA_CALC_X2', expr: 'total * 2' }];
    const cfg = {
      objectTypeKey: 'task',
      dimension: { kind: 'status' as const },
      dimension2: { kind: 'date' as const, dateGranularity: 'month' as const },
      metric: { kind: 'count' as const },
      chartType: 'table' as const,
      formulas,
    };
    mocks.resolveReportConfig.mockResolvedValueOnce(cfg);
    mocks.runReport.mockResolvedValueOnce({ rows: [], total: 1, metricLabel: 'Количество' });
    mocks.sendMessage.mockResolvedValueOnce(undefined);
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM report_subscriptions s JOIN reports r')) {
        return {
          rows: [{
            id: 88,
            account_id: 1,
            report_id: 5,
            report_name: 'Сводка',
            config: cfg,
            recipients: ['boss@example.com'],
            schedule: { freq: 'daily', interval: 1 },
            next_run_at: '2027-05-01T09:00:00Z',
            created_by: 7,
          }],
        };
      }
      if (sql.includes('FROM users')) return { rows: [{ role: 'admin', isStaff: true }] };
      return { rows: [] };
    });

    await deliverSubscription({
      id: 88,
      account_id: 1,
      report_id: 5,
      report_name: 'Сводка',
      config: cfg,
      recipients: ['boss@example.com'],
      schedule: { freq: 'daily', interval: 1 },
      next_run_at: '2027-05-01T09:00:00Z',
      created_by: 7,
    });

    expect(mocks.runReport).toHaveBeenCalledWith(cfg, expect.anything(), { timeZone: 'Asia/Yakutsk' });
    expect(mocks.reportToText).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'Сводка', formulas, 'Asia/Yakutsk');
    expect(mocks.reportToHtml).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'Сводка', formulas, 'Asia/Yakutsk');
  });
});
