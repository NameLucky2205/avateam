import { req } from '../http';
import { taskScopeParams } from '../tasks/task-view-scope';
import { localeHeader, t } from '@/i18n';

// --- конструктор отчётов (произвольная аналитика) ---
export type ReportDimensionKind = 'status' | 'assignee' | 'object_type' | 'field' | 'date';
export type ReportMetricKind = 'count' | 'sum' | 'avg' | 'min' | 'max';
export type ReportChartType = 'bar' | 'pie' | 'line' | 'table';
export type ReportDateGranularity = 'day' | 'week' | 'month';

// --- Filter DSL (применяется ДО агрегации, как whitelist-поиск) ---
export type ReportFilterOp =
  | 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte'
  | 'contains' | 'startswith' | 'in' | 'between' | 'is_null' | 'not_null';
export type ReportFilterLogic = 'AND' | 'OR';
export interface ReportFilterItem {
  field: string;                        // top-level whitelist или 'data.<key>'
  op: ReportFilterOp;
  value?: unknown;                      // нет для is_null/not_null
}
export interface ReportFilter {
  logic: ReportFilterLogic;
  items: ReportFilterItem[];
}

export interface ReportDimension {
  kind: ReportDimensionKind;
  fieldKey?: string | null;             // для kind='field'
  dateGranularity?: ReportDateGranularity; // для kind='date'
}
export interface ReportMetric {
  kind: ReportMetricKind;
  fieldKey?: string | null;             // для sum/avg/min/max — числовое поле
}
// key — ключ группы для провала в записи: у date-оси ISO начала периода,
// у остальных — само значение группировки (совпадает с меткой).
export interface ReportPivotColumn { key: string; label: string; color: string | null; total: number; }
export interface ReportPivotRow {
  key: string;
  label: string;
  color: string | null;
  values: (number | null)[];
  total: number;
}

/** Запись под ячейкой сводной (провал в данные). */
export interface ReportDrillRecord {
  id: number;
  title: string;
  objectTypeKey: string;
  objectTypeName: string;
  statusName: string | null;
  statusColor: string | null;
  dueAt: string | null;
  createdAt: string;
}
export interface ReportDrillResult { rows: ReportDrillRecord[]; total: number; }
export interface ReportPivot {
  columns: ReportPivotColumn[];
  rows: ReportPivotRow[];
  grandTotal: number;
  /** Сколько строк/колонок не поместилось в потолок — показываем это явно. */
  truncatedRows: number;
  truncatedColumns: number;
}

/**
 * Сохранённая метрика: определение агрегата, на которое ссылаются отчёты.
 * Правка метрики доходит до всех отчётов сразу — в этом смысл ссылки.
 */
export interface ReportMetricDef {
  id: number;
  name: string;
  objectTypeKey: string | null;   // null — применима к любому типу
  metric: ReportMetric;
  filter?: ReportFilter;          // применяется ДОПОЛНИТЕЛЬНО к фильтру отчёта
  createdAt: string;
}

/** Карточка дашборда: ссылка на отчёт плюс его конфигурация для показа. */
export interface DashboardItem {
  id: number;
  reportId: number;
  reportName: string;
  config: ReportConfig;
  position: number;
  width: 1 | 2;
}
export interface Dashboard {
  id: number;
  canDelete?: boolean;
  name: string;
  items: DashboardItem[];
  createdAt: string;
}

/** Рассылка сохранённого отчёта по расписанию. */
export type SubscriptionFreq = 'daily' | 'weekly' | 'monthly';
export interface ReportSubscription {
  id: number;
  reportId: number;
  reportName: string;
  recipients: string[];
  schedule: { freq: SubscriptionFreq; interval: number };
  nextRunAt: string;
  lastRunAt: string | null;
  /** Текст последней ошибки отправки: без него подписка молча не работает. */
  lastError: string | null;
  isActive: boolean;
}

/** Вычисляемая колонка сводной: считается в браузере, на сервере только хранится. */
export interface ReportFormulaColumn { name: string; expr: string; }

export interface ReportConfig {
  period?: import('@avateam/shared').ReportPeriod;
  objectTypeKey: string | null;         // null = по всем типам (для dimension=object_type)
  dimension: ReportDimension;
  dimension2?: ReportDimension | null;  // второе измерение → колонки сводной
  metric: ReportMetric;
  metricId?: number | null;             // ссылка на сохранённую метрику
  chartType: ReportChartType;
  formulas?: ReportFormulaColumn[];     // вычисляемые колонки (считает клиент)
  filter?: ReportFilter;                // опциональный фильтр (применяется до агрегации)
}
export interface ReportRow {
  /** Число сделок за денежной точкой «Обзора», включая сделки без суммы. */
  recordCount?: number;
  label: string;
  /** null — в группе нет значений: это не то же самое, что настоящий ноль. */
  value: number | null;
  color: string | null;
  /** Ключ группы для провала в записи (как у строки сводной); у старых ответов нет. */
  key?: string;
}
export interface ReportResult {
  rows: ReportRow[];                    // при сводной — итоги по строкам
  /** Итог метрики по ВСЕЙ выборке, а не сумма показанных строк. */
  total: number;
  metricLabel: string;
  /** Фактический вид агрегата после разрешения metricId на сервере. */
  metricKind?: ReportMetricKind;
  /** Сколько всего групп в разрезе (строк до обрезки потолком). */
  groupCount?: number;
  /** Строк больше потолка: показаны не все. */
  truncated?: boolean;
  pivot?: ReportPivot;                  // заполнено только при dimension2
}
export interface SavedReport { id: number; name: string; config: ReportConfig; createdAt: string; }

export type OverviewPeriod = 'today' | 'week' | 'month' | 'quarter';
export type OverviewScope = 'mine' | 'team' | 'all';

export interface ReportRange {
  dateFrom?: string | null;
  dateTo?: string | null;
  teamId?: number | null;
  overviewScope?: OverviewScope;
}

export const reportsApi = {
  // --- конструктор отчётов (аналитика по любому типу/измерению/метрике) ---
  runReport: (config: ReportConfig, range?: ReportRange) =>
    req<ReportResult>('/api/reports/run', { method: 'POST', body: JSON.stringify({ config, ...(config.objectTypeKey == null || config.objectTypeKey === 'task' ? taskScopeParams() : {}), ...range }) }),
  // Записи под ячейкой сводной. rowKey/colKey — ключи групп из ответа runReport;
  // null означает «эту ось не сужаем» (итог строки/колонки/общий итог).
  drillReport: (
    config: ReportConfig,
    keys: { rowKey?: string | null; colKey?: string | null; page?: number; limit?: number },
    range?: ReportRange,
  ) =>
    req<ReportDrillResult>('/api/reports/drill', {
      method: 'POST',
      body: JSON.stringify({ config, ...(config.objectTypeKey == null || config.objectTypeKey === 'task' ? taskScopeParams() : {}), ...keys, ...range }),
    }),
  /** CSV отчёта текстом: считает сервер тем же runReport, что и экран. */
  reportCsv: async (
    config: ReportConfig,
    titles: { rowsTitle: string; columnsTitle?: string },
    range?: { dateFrom?: string | null; dateTo?: string | null; teamId?: number | null },
  ): Promise<string> => {
    const r = await fetch('/api/reports/export', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${localStorage.getItem('avateam.token') ?? ''}`,
        ...localeHeader(),
      },
      body: JSON.stringify({ config, ...(config.objectTypeKey == null || config.objectTypeKey === 'task' ? taskScopeParams() : {}), ...titles, ...range }),
    });
    if (!r.ok) throw new Error(t('Не удалось выгрузить отчёт'));
    return r.text();
  },
  dashboards: () => req<Dashboard[]>('/api/dashboards'),
  createDashboard: (name: string) =>
    req<Dashboard>('/api/dashboards', { method: 'POST', body: JSON.stringify({ name }) }),
  renameDashboard: (id: number, name: string) =>
    req<{ ok: true }>(`/api/dashboards/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  deleteDashboard: (id: number) =>
    req<{ ok: true }>(`/api/dashboards/${id}`, { method: 'DELETE' }),
  addDashboardItem: (dashboardId: number, reportId: number, width: 1 | 2 = 1) =>
    req<{ ok: true }>(`/api/dashboards/${dashboardId}/items`, {
      method: 'POST', body: JSON.stringify({ reportId, width }),
    }),
  setDashboardItemWidth: (itemId: number, width: 1 | 2) =>
    req<{ ok: true }>(`/api/dashboard-items/${itemId}`, {
      method: 'PATCH', body: JSON.stringify({ width }),
    }),
  removeDashboardItem: (itemId: number) =>
    req<{ ok: true }>(`/api/dashboard-items/${itemId}`, { method: 'DELETE' }),
  reportSubscriptions: () => req<ReportSubscription[]>('/api/report-subscriptions'),
  createReportSubscription: (input: {
    reportId: number; recipients: string[];
    schedule: { freq: SubscriptionFreq; interval: number };
  }) => req<ReportSubscription>('/api/report-subscriptions', {
    method: 'POST', body: JSON.stringify(input),
  }),
  setReportSubscriptionActive: (id: number, isActive: boolean) =>
    req<{ ok: true }>(`/api/report-subscriptions/${id}`, {
      method: 'PATCH', body: JSON.stringify({ isActive }),
    }),
  deleteReportSubscription: (id: number) =>
    req<{ ok: true }>(`/api/report-subscriptions/${id}`, { method: 'DELETE' }),
  reportMetrics: () => req<ReportMetricDef[]>('/api/report-metrics'),
  saveReportMetric: (input: {
    name: string; objectTypeKey?: string | null; metric: ReportMetric; filter?: ReportFilter;
  }) => req<ReportMetricDef>('/api/report-metrics', { method: 'POST', body: JSON.stringify(input) }),
  deleteReportMetric: (id: number) =>
    req<{ ok: true }>(`/api/report-metrics/${id}`, { method: 'DELETE' }),
  reportPreferences: () => req<{ organizationTimeZone: string; timeZone?: string }>('/api/reports/preferences'),
  reports: () => req<SavedReport[]>('/api/reports'),
  saveReport: (name: string, config: ReportConfig) =>
    req<SavedReport>('/api/reports', { method: 'POST', body: JSON.stringify({ name, config }) }),
  renameReport: (id: number, name: string) =>
    req<SavedReport>(`/api/reports/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  deleteReport: (id: number) => req<{ ok: true }>(`/api/reports/${id}`, { method: 'DELETE' }),
};
