import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  runReport: vi.fn(),
  createReport: vi.fn(),
  updateReport: vi.fn(),
  resolveReportConfig: vi.fn(),
  datesTimeZone: vi.fn(async () => 'UTC'),
  makeLimiter: vi.fn((windowMs: number, max: number) => ({ __limiter: true, windowMs, max })),
}));

type RouteHandler = (
  req: { auth: { userId: number; role: string }; params?: Record<string, string>; body?: unknown },
  res: {
    setHeader: ReturnType<typeof vi.fn>;
    send: ReturnType<typeof vi.fn>;
    status: ReturnType<typeof vi.fn>;
    json: ReturnType<typeof vi.fn>;
  },
) => Promise<void>;

const handlers = vi.hoisted(() => new Map<string, RouteHandler>());
const middlewares = vi.hoisted(() => new Map<string, unknown[]>());

vi.mock('../routes/shared.js', () => ({
  wrap: (fn: RouteHandler) => fn,
  createApiRouter: () => ({
    get: vi.fn(),
    post: (path: string, ...args: unknown[]) => {
      middlewares.set(`POST ${path}`, args.slice(0, -1));
      handlers.set(`POST ${path}`, args[args.length - 1] as RouteHandler);
    },
    put: (path: string, ...args: unknown[]) => {
      middlewares.set(`PUT ${path}`, args.slice(0, -1));
      handlers.set(`PUT ${path}`, args[args.length - 1] as RouteHandler);
    },
    patch: vi.fn(),
    delete: vi.fn(),
  }),
}));
vi.mock('../security/rate-limit.js', () => ({
  makeLimiter: mocks.makeLimiter,
}));
vi.mock('../auth/middleware.js', () => ({
  viewerOf: (req: { auth: unknown }) => req.auth,
  requireRole: () => vi.fn(),
}));
vi.mock('../db.js', () => ({ pool: { query: vi.fn() } }));
vi.mock('../records.js', () => ({ recordReadScopeSql: vi.fn() }));
vi.mock('../metamodel.js', () => ({
  accountId: async () => 1,
  accountTimezone: async () => 'UTC',
  getObjectTypeByKey: async () => null,
}));
vi.mock('../user-timezone.js', () => ({ datesTimeZone: mocks.datesTimeZone }));
vi.mock('../views.js', () => ({}));
vi.mock('../reports-drill.js', () => ({}));
vi.mock('../dashboards.js', () => ({}));
vi.mock('../report-subscriptions.js', () => ({}));
vi.mock('../report-metrics.js', () => ({}));
vi.mock('../overview.js', () => ({}));
vi.mock('../reports-resolve.js', () => ({
  resolveReportConfig: mocks.resolveReportConfig,
}));
vi.mock('../reports.js', async (orig) => {
  const actual = await orig<typeof import('../reports.js')>();
  return {
    ...actual,
    runReport: mocks.runReport,
    createReport: mocks.createReport,
    updateReport: mocks.updateReport,
  };
});

import '../routes/reports-routes.js';
import {
  EXPORT_MAX_FLAT_ROWS,
  EXPORT_MAX_PIVOT_COLUMNS,
  EXPORT_MAX_PIVOT_ROWS,
} from '../reports.js';

function makeRes() {
  const res = {
    setHeader: vi.fn(),
    send: vi.fn(),
    json: vi.fn(),
    status: vi.fn(),
  };
  res.status.mockReturnValue(res);
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveReportConfig.mockImplementation(async (cfg: unknown) => cfg);
  mocks.datesTimeZone.mockResolvedValue('UTC');
});

describe('POST /reports/export (#742, #543)', () => {
  it('передаёт расширенные лимиты экспорта в runReport и включает config.formulas в CSV', async () => {
    mocks.runReport.mockResolvedValueOnce({
      rows: [{ label: 'В работе', value: 1, color: null }],
      total: 1,
      metricLabel: 'Количество',
      pivot: {
        columns: [{ key: '2026-10', label: 'октябрь 2026', color: null, total: 1 }],
        rows: [{ key: 'work', label: 'В работе', color: null, values: [1], total: 1 }],
        grandTotal: 1,
        truncatedRows: 0,
        truncatedColumns: 0,
      },
    });

    const res = makeRes();
    const handler = handlers.get('POST /reports/export')!;
    await handler({
      auth: { userId: 1, role: 'owner' },
      body: {
        config: {
          objectTypeKey: 'task',
          dimension: { kind: 'status' },
          dimension2: { kind: 'date', dateGranularity: 'month' },
          metric: { kind: 'count' },
          chartType: 'table',
          formulas: [{ name: 'QA_CALC_X2', expr: 'total * 2' }],
        },
        rowsTitle: 'Статус',
        columnsTitle: 'Месяц',
      },
    }, res);

    expect(mocks.runReport).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        maxFlatRows: EXPORT_MAX_FLAT_ROWS,
        maxPivotRows: EXPORT_MAX_PIVOT_ROWS,
        maxPivotColumns: EXPORT_MAX_PIVOT_COLUMNS,
      }),
    );
    const body = String(res.send.mock.calls[0]![0]);
    expect(body.startsWith('\ufeff')).toBe(true);
    expect(body.slice(1).split('\r\n')).toEqual([
      'Статус;октябрь 2026;QA_CALC_X2;Итого',
      'В работе;1;2;1',
      'Итого;1;;1',
    ]);
  });

  it('#611: POST /reports и PUT /reports/:id проверяют совместимость metricId с типом объекта', async () => {
    mocks.resolveReportConfig.mockRejectedValueOnce(
      Object.assign(new Error('Сохранённая метрика относится к другому типу объекта'), { status: 400 }),
    );
    const res = makeRes();
    const postHandler = handlers.get('POST /reports')!;
    await expect(postHandler({
      auth: { userId: 1, role: 'owner' },
      body: {
        name: 'Отчёт',
        config: {
          objectTypeKey: 'task',
          dimension: { kind: 'status' },
          metric: { kind: 'count' },
          metricId: 21,
          chartType: 'bar',
        },
      },
    }, res)).rejects.toMatchObject({ status: 400 });
    expect(mocks.createReport).not.toHaveBeenCalled();

    mocks.resolveReportConfig.mockRejectedValueOnce(
      Object.assign(new Error('Сохранённая метрика относится к другому типу объекта'), { status: 400 }),
    );
    const putHandler = handlers.get('PUT /reports/:id')!;
    await expect(putHandler({
      auth: { userId: 1, role: 'owner' },
      params: { id: '5' },
      body: {
        name: 'Отчёт',
        config: {
          objectTypeKey: 'task',
          dimension: { kind: 'status' },
          metric: { kind: 'count' },
          metricId: 21,
          chartType: 'bar',
        },
      },
    }, res)).rejects.toMatchObject({ status: 400 });
    expect(mocks.updateReport).not.toHaveBeenCalled();
  });

  it('M4 + TZ: POST /reports/run, /drill и /export защищены makeLimiter, а /export передаёт timeZone в формулы', async () => {
    expect(middlewares.get('POST /reports/export')).toContainEqual({ __limiter: true, windowMs: 60_000, max: 15 });
    expect(middlewares.get('POST /reports/run')).toContainEqual({ __limiter: true, windowMs: 60_000, max: 60 });
    expect(middlewares.get('POST /reports/drill')).toContainEqual({ __limiter: true, windowMs: 60_000, max: 60 });

    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-26T16:00:00.000Z')); // 2026-12-27 01:00 Asia/Yakutsk
      mocks.datesTimeZone.mockResolvedValueOnce('Asia/Yakutsk');
      mocks.runReport.mockResolvedValueOnce({
        rows: [{ label: 'В работе', value: 1, color: null }],
        total: 1,
        metricLabel: 'Количество',
        pivot: {
          columns: [{ key: '2026-12', label: 'декабрь 2026', color: null, total: 1 }],
          rows: [{ key: 'work', label: 'В работе', color: null, values: [1], total: 1 }],
          grandTotal: 1,
          truncatedRows: 0,
          truncatedColumns: 0,
        },
      });

      const res = makeRes();
      await handlers.get('POST /reports/export')!({
        auth: { userId: 7, role: 'owner' },
        body: {
          config: {
            objectTypeKey: 'task',
            dimension: { kind: 'status' },
            dimension2: { kind: 'date', dateGranularity: 'month' },
            metric: { kind: 'count' },
            chartType: 'table',
            formulas: [{ name: 'День', expr: 'DAY(TODAY())' }],
          },
          rowsTitle: 'Статус',
        },
      }, res);

      expect(mocks.datesTimeZone).toHaveBeenCalledWith(7);
      expect(mocks.runReport).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ timeZone: 'Asia/Yakutsk' }),
      );
      const body = String(res.send.mock.calls[0]![0]);
      expect(body.slice(1).split('\r\n')[1]).toBe('В работе;1;27;1');
    } finally {
      vi.useRealTimers();
    }
  });
});
