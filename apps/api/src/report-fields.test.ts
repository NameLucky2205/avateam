import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReportConfig } from './reports.js';

const { query, hiddenFieldKeys } = vi.hoisted(() => ({ query: vi.fn(), hiddenFieldKeys: vi.fn() }));
vi.mock('./db.js', () => ({ pool: { query } }));
vi.mock('./metamodel.js', () => ({ accountId: async () => 17 }));
vi.mock('./permissions.js', () => ({ hiddenFieldKeys }));
vi.mock('./records.js', () => ({ recordReadScopeSql: vi.fn() }));
vi.mock('./email/model.js', () => ({ sendMessage: vi.fn() }));
vi.mock('./views.js', () => ({}));
vi.mock('./overview.js', () => ({}));
vi.mock('./auth/middleware.js', () => ({
  viewerOf: (req: { auth: unknown }) => req.auth, requireRole: () => vi.fn(),
}));

// Исполняем сами обработчики без HTTP-сервера и подключения к базе.
type Handler = (req: { auth: { userId?: number; role: string }; params?: { id: string }; body?: unknown }, res: { json: (body: unknown) => void }) => Promise<void>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
vi.mock('./routes/shared.js', () => ({
  wrap: (fn: Handler) => fn,
  createApiRouter: () => ({
    get: (path: string, handler: Handler) => handlers.set(path, handler),
    post: vi.fn(),
    put: (path: string, handler: Handler) => handlers.set('PUT ' + path, handler),
    patch: (path: string, handler: Handler) => handlers.set('PATCH ' + path, handler),
    delete: (path: string, handler: Handler) => handlers.set('DELETE ' + path, handler),
  }),
}));
import './routes/reports-routes.js';

import { createReport, deleteReport, listReports, renameReport } from './reports.js';
import { getReportMetric, listReportMetrics } from './report-metrics.js';
import { resolveReportConfig } from './reports-resolve.js';

const base: ReportConfig = {
  objectTypeKey: 'deal', dimension: { kind: 'status' }, metric: { kind: 'count' }, chartType: 'table',
};
const field = { kind: 'field' as const, fieldKey: 'interest' };
const aggregate = { kind: 'sum' as const, fieldKey: 'interest' };
const filter = { logic: 'AND', items: [{ logic: 'OR', items: [
  { field: 'data.interest', op: 'eq', value: 'Скрытый критерий' },
] }] };
const mixedFilter = { logic: 'AND', items: [{ field: 'data.interest', items: [], op: 'eq', value: 'Скрытый критерий' }] };
let deepFilter: unknown = { field: 'data.interest', op: 'eq', value: 'Скрытый критерий' };
for (let depth = 0; depth < 8; depth++) deepFilter = { logic: 'AND', items: [deepFilter] };
const reports = [
  base,
  { ...base, dimension: field },
  { ...base, dimension2: field },
  { ...base, metric: aggregate },
  { ...base, filter },
  { ...base, objectTypeKey: null, filter },
  { ...base, objectTypeKey: 'task', dimension: field },
  { ...base, metricId: 21 },
  { ...base, metricId: 22 },
  { ...base, metricId: 23 },
  { ...base, objectTypeKey: 'task', metricId: 21 },
  { ...base, objectTypeKey: null, metricId: 24 },
  { ...base, metric: { kind: 'count', fieldKey: 'interest' } },
  { ...base, dimension: { kind: 'status', fieldKey: 'interest' } },
  { ...base, filter: mixedFilter },
  { ...base, filter: deepFilter },
].map((config, index) => ({ id: index + 1, name: 'Отчёт ' + (index + 1), createdAt: '2026-10-12', config }));
const metrics = [
  { id: 21, objectTypeKey: 'deal', config: { metric: aggregate } },
  { id: 22, objectTypeKey: null, config: { metric: base.metric, filter } },
  { id: 23, objectTypeKey: 'deal', config: { metric: base.metric } },
  { id: 24, objectTypeKey: 'task', config: { metric: aggregate } },
].map((row) => ({ ...row, name: 'Метрика ' + row.id, createdAt: '2026-10-12' }));

beforeEach(() => {
  vi.clearAllMocks();
  hiddenFieldKeys.mockImplementation(async (key: string | null) => new Set(key === 'task' ? [] : ['interest']));
  query.mockImplementation(async (sql: string, args: unknown[]) => {
    if (sql.includes('FROM report_metrics')) {
      if (sql.includes('WHERE id = $1')) return { rows: metrics.filter((m) => m.id === args[0]) };
      expect(args[0]).toBe(17);
      return { rows: metrics };
    }
    if (sql.includes('SELECT d.created_by')) return { rows: [{ createdBy: 10 }] };
    if (sql.includes('FROM dashboards')) return { rows: [{ id: 1, name: 'Панель', createdBy: 10, createdAt: '2026-10-12' }] };
    if (sql.includes('FROM dashboard_items') || sql.includes('FROM report_subscriptions')) {
      return { rows: reports.map((r) => ({
        id: r.id, dashboardId: 1, reportId: r.id, reportName: r.name, config: r.config,
        nextRunAt: '2026-10-12', lastRunAt: null, isActive: true, schedule: { freq: 'weekly', interval: 1 },
      })) };
    }
    if (sql.includes('FROM reports')) {
      expect(args[0]).toBe(17);
      const ids = args[1];
      return { rows: Array.isArray(ids) ? reports.filter((r) => ids.includes(r.id)) : reports };
    }
    throw new Error('Неожиданная запись в БД');
  });
});

describe('Доступ к сохранённым отчётам и метрикам (#79)', () => {
  it('проверяет обе оси, агрегат, вложенный фильтр, ссылку и общий отчёт по всем типам', async () => {
    const visible = await listReports('member');
    expect(visible).toEqual([reports[0], reports[6], reports[9]]);
    expect(JSON.stringify(visible)).not.toContain('Скрытый критерий');
    expect(hiddenFieldKeys).toHaveBeenCalledWith(null, 'member');
    expect(hiddenFieldKeys).toHaveBeenCalledTimes(3);
    expect(query.mock.calls.filter(([sql]) => sql.includes('FROM report_metrics'))).toHaveLength(1);
  });

  it('защищает справочник и получение сохранённой метрики по id даже для другого типа отчёта', async () => {
    expect((await listReportMetrics('member')).map((m) => m.id)).toEqual([23, 24]);
    expect(await getReportMetric(21, 'member')).toBeNull();
    await expect(resolveReportConfig({ ...base, objectTypeKey: 'task', metricId: 21 }, 'member'))
      .rejects.toMatchObject({ status: 400 });
    expect((await resolveReportConfig({ ...base, metricId: 23 }, 'member')).metric).toEqual(base.metric);
  });

  it.each(['owner', 'admin'] as const)('оставляет все определения для роли %s', async (role) => {
    expect(await listReports(role)).toEqual(reports);
    expect(await listReportMetrics(role)).toHaveLength(metrics.length);
    expect((await getReportMetric(22, role))?.filter).toEqual(filter);
    expect(hiddenFieldKeys).not.toHaveBeenCalled();
  });

  it('не сохраняет, не переименовывает и не удаляет скрытый отчёт по известному id', async () => {
    for (const config of [{ ...base, filter }, { ...base, metricId: 22 }]) {
      await expect(createReport('Мой отчёт', config, 2, 'member')).rejects.toMatchObject({ status: 403 });
    }
    await expect(renameReport(5, 'Чужой отчёт', 'member')).rejects.toMatchObject({ status: 404 });
    await deleteReport(8, 'member');
    expect(query.mock.calls.every(([sql]) => sql.trim().startsWith('SELECT'))).toBe(true);
  });

  it('проверяет поле смешанного узла и не сохраняет слишком глубокий фильтр', async () => {
    for (const unsafe of [mixedFilter, deepFilter]) {
      await expect(createReport('Мой отчёт', { ...base, filter: unsafe }, 2, 'member')).rejects.toMatchObject({ status: 403 });
    }
  });

  it('запрещает удалять неполную панель или менять её скрытые карточки', async () => {
    const auth = { role: 'member' };
    const json = vi.fn();
    await handlers.get('/dashboards')!({ auth }, { json });
    expect(json.mock.calls[0]![0][0].canDelete).toBe(false);
    for (const [path, id] of [
      ['DELETE /dashboards/:id', '1'], ['PATCH /dashboards/:id', '1'],
      ['DELETE /dashboard-items/:id', '2'], ['PATCH /dashboard-items/:id', '2'],
    ] as const) {
      await expect(handlers.get(path)!({ auth, params: { id }, body: { width: 1, name: 'Панель' } }, { json }))
        .rejects.toMatchObject({ status: 404 });
    }
    expect(query.mock.calls.every(([sql]) => sql.trim().startsWith('SELECT'))).toBe(true);
  });

  it('разрешает менять ширину доступной карточки на смешанной панели', async () => {
    await handlers.get('PATCH /dashboard-items/:id')!({
      auth: { userId: 10, role: 'member' }, params: { id: '1' }, body: { width: 2 },
    }, { json: vi.fn() });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('UPDATE dashboard_items'), [1, 2, 17]);
  });

  it.each(['/reports', '/report-metrics', '/dashboards', '/report-subscriptions'])(
    'скрывает названия и значения из ответа GET %s целиком', async (path) => {
      const json = vi.fn();
      await handlers.get(path)!({ auth: { role: 'member' } }, { json });
      const result = json.mock.calls[0]![0];
      const rows = path === '/dashboards' ? result[0].items : result;
      expect(rows.map((r: { id: number }) => r.id)).toEqual(path === '/report-metrics' ? [23, 24] : [1, 7, 10]);
      expect(JSON.stringify(result)).not.toContain('Скрытый критерий');
      if (path === '/report-subscriptions') expect(rows[0]).not.toHaveProperty('config');
    },
  );

  it('сохраняет порядок выдачи и роли владельца и администратора на дашбордах и в подписках', async () => {
    for (const role of ['owner', 'admin']) {
      for (const path of ['/dashboards', '/report-subscriptions']) {
        const json = vi.fn();
        await handlers.get(path)!({ auth: { role } }, { json });
        const result = json.mock.calls[0]![0];
        const rows = path === '/dashboards' ? result[0].items : result;
        expect(rows.map((r: { reportName: string }) => r.reportName)).toEqual(reports.map((r) => r.name));
      }
    }
    expect(hiddenFieldKeys).not.toHaveBeenCalled();
  });

  it('не подменяет ошибку чтения прав пустым набором ограничений', async () => {
    hiddenFieldKeys.mockRejectedValueOnce(new Error('Ошибка проверки прав'));
    await expect(listReports('member')).rejects.toThrow('Ошибка проверки прав');
  });

  it('#611: resolveReportConfig отклоняет сохранённую метрику другого типа объекта даже для owner/admin', async () => {
    // metric 21 принадлежит 'deal', metric 24 — 'task', metric 22 — null (универсальная)
    for (const role of ['owner', 'admin', 'member'] as const) {
      await expect(resolveReportConfig({ ...base, objectTypeKey: 'task', metricId: 21 }, role))
        .rejects.toMatchObject({ status: 400 });
      await expect(resolveReportConfig({ ...base, objectTypeKey: null, metricId: 24 }, role))
        .rejects.toMatchObject({ status: 400 });
    }
    // Универсальная метрика (objectTypeKey: null) применима к любому типу объекта.
    const universal = await resolveReportConfig({ ...base, objectTypeKey: 'task', metricId: 22 }, 'admin');
    expect(universal.metric).toEqual(base.metric);
    expect(universal.filter).toEqual(filter);
    // Совпадающий тип объекта проходит.
    const matched = await resolveReportConfig({ ...base, objectTypeKey: 'deal', metricId: 23 }, 'admin');
    expect(matched.metric).toEqual(base.metric);
  });
});
