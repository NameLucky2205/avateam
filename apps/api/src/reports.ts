import { z } from 'zod';
import { getLocale, i18n, intlLocale, isValidTimezone, reportWindows, t, zonedParts, type ReportPeriod } from '@avateam/shared';
import { pool } from './db.js';
import { runWithActorPermissions } from './permission-context.js';
import { accountId, getObjectTypeByKey } from './metamodel.js';
import { datesTimeZone } from './user-timezone.js';
import { recordReadScopeSql, type Viewer } from './records.js';
import { compileFilter, filterDataKeys } from './filter.js';
import { assertFieldsViewable, hiddenFieldKeys } from './permissions.js';
import type { Role } from './auth/sessions.js';
import { resolveTaskViewScope, taskViewScopeSql, type TaskViewOptions } from './task-view-scope.js';
import { overviewScopeSql } from './overview-deal-scope.js';
import type { OverviewScope } from './overview.js';
import { displayNameSql } from './user-name.js';
import { numericTextSql } from './amount-sql.js';
import { reportFormulasSchema } from './security/bounded-array.js';

// Опциональное окно по created_at записей и скоуп по команде. Все значения
// уходят в SQL ТОЛЬКО как $-параметры (как и прочий ввод конструктора).
export interface ReportRunOptions extends TaskViewOptions {
  overviewScope?: OverviewScope;
  /** ISO-строка: нижняя граница включительно (r.created_at >= dateFrom). */
  dateFrom?: string;
  /** ISO-строка: верхняя граница исключительно (r.created_at < dateTo). */
  dateTo?: string;
  /** Скоуп по команде (как teamId в listRecords/getFunnel). */
  teamId?: number;
  /** Часовой пояс для календарных периодов и date-бакетов; по умолчанию — пояс пользователя/организации/браузера. */
  timeZone?: string;
  /** Переопределение потолка строк плоского отчёта (например, для CSV-выгрузки); зажимается безопасным пределом. */
  maxFlatRows?: number;
  /** Переопределение потолка строк сводной (например, для CSV-выгрузки); зажимается безопасным пределом. */
  maxPivotRows?: number;
  /** Переопределение потолка колонок сводной (например, для CSV-выгрузки); зажимается безопасным пределом. */
  maxPivotColumns?: number;
}

// Конструктор отчётов: динамическая, но БЕЗОПАСНАЯ агрегация по записям.
// Все пользовательские значения уходят в SQL ТОЛЬКО как $-параметры; вид
// измерения/метрики и гранулярность даты выбираются строго по whitelist'у
// (никакой интерполяции ключей полей или периодов в текст запроса).

// ─── Контракт (совпадает с фронтом) ──────────────────────────────────────────

export type ReportDimensionKind = 'status' | 'assignee' | 'object_type' | 'field' | 'date';
export type ReportMetricKind = 'count' | 'sum' | 'avg' | 'min' | 'max';
export type ReportDateGranularity = 'day' | 'week' | 'month';
export type ReportChartType = 'bar' | 'pie' | 'line' | 'table';

export interface ReportDimension {
  kind: ReportDimensionKind;
  fieldKey?: string | null;
  dateGranularity?: ReportDateGranularity;
}

export interface ReportMetric {
  kind: ReportMetricKind;
  fieldKey?: string | null;
}

/**
 * Вычисляемая колонка сводной: заголовок и выражение.
 *
 * Бэкенд их НЕ считает — только хранит и валидирует форму, как chartType.
 * Считает клиент поверх уже агрегированных строк тем же движком, что и
 * вычисляемые поля записи: в SQL пользовательские выражения не уходят вообще.
 */
export interface ReportFormulaColumn {
  name: string;
  expr: string;
}

export interface ReportConfig {
  period?: ReportPeriod;
  objectTypeKey: string | null;
  dimension: ReportDimension;
  // Второе измерение (колонки сводной таблицы). null/undefined — обычный
  // одномерный отчёт, контракт которого не менялся.
  dimension2?: ReportDimension | null;
  metric: ReportMetric;
  /**
   * Ссылка на сохранённую метрику (report_metrics). Если задана, агрегат и
   * фильтр берутся ИЗ НЕЁ — поле metric выше остаётся для показа в интерфейсе.
   * Разрешается на границе HTTP (reports-resolve.ts), чтобы модуль агрегации
   * не знал про справочник метрик.
   */
  metricId?: number | null;
  chartType: ReportChartType; // бэкенд игнорирует — это для UI
  formulas?: ReportFormulaColumn[]; // вычисляемые колонки сводной (UI + CSV/email в reports-export.ts)
  // Опциональный Filter DSL ({logic, items}) — применяется к записям ДО агрегации.
  // Компилируется compileFilter (тот же whitelist полей/операторов, что в поиске).
  filter?: unknown;
}

export interface ReportRow {
  /** Число сделок за денежной точкой «Обзора», включая сделки без суммы. */
  recordCount?: number;
  label: string;
  /** null — в группе нет значений: это не то же самое, что настоящий ноль. */
  value: number | null;
  color: string | null;
  /**
   * Ключ группы для провала в записи — как у строки сводной: у date-оси ISO
   * начала периода, иначе метка. Без него клик по столбцу или сектору графика
   * открыть было нечего (GitLab #95).
   */
  key?: string;
}

/** Колонка сводной (значение второго измерения) с собственным итогом. */
export interface ReportPivotColumn {
  /** Ключ группы для drill-down: у date-оси — ISO начала периода, иначе метка. */
  key: string;
  label: string;
  color: string | null;
  total: number;
}

/** Строка сводной: ячейки по колонкам (null = сочетания нет) и итог строки. */
export interface ReportPivotRow {
  /** Ключ группы для drill-down: у date-оси — ISO начала периода, иначе метка. */
  key: string;
  label: string;
  color: string | null;
  values: (number | null)[];
  total: number;
}

export interface ReportPivot {
  columns: ReportPivotColumn[];
  rows: ReportPivotRow[];
  grandTotal: number;
  /** Сколько строк/колонок не поместилось в потолок — UI показывает это явно. */
  truncatedRows: number;
  truncatedColumns: number;
}

export interface ReportResult {
  rows: ReportRow[];
  /**
   * Итог метрики по ВСЕЙ выборке, а не сумма показанных строк. Для среднего,
   * минимума и максимума сумма по группам не имеет смысла, а при обрезке
   * потолком строк она ещё и занижала бы даже количество.
   */
  total: number;
  metricLabel: string;
  /** Фактический вид агрегата после разрешения сохранённой метрики (`metricId`). */
  metricKind?: ReportMetricKind;
  /** Сколько всего групп в разрезе (строк до обрезки потолком). */
  groupCount?: number;
  /** Строк больше потолка: показаны не все. */
  truncated?: boolean;
  /** Заполнено только когда задано dimension2. */
  pivot?: ReportPivot;
}

export interface SavedReport {
  id: number;
  name: string;
  config: ReportConfig;
  createdBy?: number | null;
  shared?: boolean;
  createdAt: string;
}

// ─── Валидация ввода (вторая линия защиты поверх параметризации) ──────────────

// Ключ поля JSONB: только буквы/цифры/подчёркивание — даже несмотря на то, что
// он уходит в запрос параметром, это защита от мусора/опечаток на входе.
const FIELD_KEY_RE = /^[a-zA-Z0-9_]+$/;
const fieldKeySchema = z.string().regex(FIELD_KEY_RE, 'Недопустимый ключ поля');

const dimensionSchema = z.object({
  kind: z.enum(['status', 'assignee', 'object_type', 'field', 'date']),
  fieldKey: z.string().nullable().optional(),
  dateGranularity: z.enum(['day', 'week', 'month']).optional(),
});

export const metricSchema = z.object({
  kind: z.enum(['count', 'sum', 'avg', 'min', 'max']),
  fieldKey: z.string().nullable().optional(),
});

const reportPeriodSchema = z.object({
  preset: z.enum(['all', 'today', 'week', 'month', 'quarter', 'custom']),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  compare: z.boolean().optional(),
}).superRefine((period, ctx) => {
  try { reportWindows(period, 'UTC'); } catch (error) {
    ctx.addIssue({ code: 'custom', message: error instanceof Error ? error.message : 'Некорректный период' });
  }
});

export const reportConfigSchema = z.object({
  period: reportPeriodSchema.optional(),
  objectTypeKey: z.string().min(1).nullable(),
  dimension: dimensionSchema,
  dimension2: dimensionSchema.nullable().optional(),
  metric: metricSchema,
  metricId: z.number().int().positive().nullable().optional(),
  chartType: z.enum(['bar', 'pie', 'line', 'table']),
  // Форму проверяем, смысл — нет: выражение разбирает и считает клиент.
  // Потолки те же, что у движка формул (MAX_FORMULA_LENGTH = 2000) и у клиента (4 колонки).
  formulas: reportFormulasSchema.optional(),
  filter: z.unknown().optional(),
});

/**
 * Убрать незаполненные условия отчёта.
 *
 * Нажатие «+ Условие» добавляло строку «Название = (пусто)», и она применялась
 * сразу: итог падал со 119 до 2 ещё до того, как человек что-то ввёл. Условие
 * без значения — это ещё не условие; операторы «пусто»/«не пусто» значения и
 * не требуют, их оставляем.
 */
const VALUELESS_OPS = new Set(['is_null', 'not_null']);

function isBlankFilterValue(v: unknown): boolean {
  return v == null || (typeof v === 'string' && v.trim() === '');
}

export function dropIncompleteConditions(filter: unknown): unknown {
  if (!filter || typeof filter !== 'object') return filter;
  const group = filter as { logic?: unknown; items?: unknown };
  if (!Array.isArray(group.items)) return filter;
  const items: unknown[] = [];
  for (const raw of group.items) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as { op?: unknown; value?: unknown; items?: unknown };
    if (Array.isArray(item.items)) {
      const cleaned = dropIncompleteConditions(raw);
      if (cleaned !== undefined) items.push(cleaned);
      continue;
    }
    if (typeof item.op === 'string' && VALUELESS_OPS.has(item.op)) {
      items.push(raw);
      continue;
    }
    const v = item.value;
    if (item.op === 'between') {
      if (isBlankFilterValue(v)) continue;
      if (Array.isArray(v) && (v.length < 2 || isBlankFilterValue(v[0]) || isBlankFilterValue(v[1]))) {
        continue;
      }
      items.push(raw);
      continue;
    }
    if (isBlankFilterValue(v)) continue;
    if (Array.isArray(v) && (v.length === 0 || v.every(isBlankFilterValue))) continue;
    items.push(raw);
  }
  return items.length ? { ...group, items } : undefined;
}

// ─── Хелперы whitelist'а ─────────────────────────────────────────────────────

// Гранулярность даты → ЛИТЕРАЛ для date_trunc. Маппинг по whitelist'у: значение
// никогда не приходит из ввода напрямую в SQL. Дефолт — 'month'.
const GRANULARITY: Record<ReportDateGranularity, string> = {
  day: 'day',
  week: 'week',
  month: 'month',
};

function granularityOf(dim: ReportDimension): ReportDateGranularity {
  const g = dim.dateGranularity;
  return g === 'day' || g === 'week' || g === 'month' ? g : 'month';
}

const MONTHS_RU = [
  'январь', 'февраль', 'март', 'апрель', 'май', 'июнь',
  'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь',
];

const SENTINEL_AXIS_LABELS = new Set<string>([
  i18n('Без статуса'),
  i18n('Не назначен'),
  i18n('Не задано'),
]);

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Метка периода по гранулярности (день/неделя/месяц) в поясе отчёта и локали запроса. */
export function formatDateLabel(value: Date, gran: ReportDateGranularity, timeZone = 'UTC'): string {
  const p = zonedParts(value, timeZone);
  const d = pad2(p.day);
  const m = pad2(p.month);
  const y = p.year;
  if (getLocale() === 'en') {
    if (gran === 'day') {
      return new Intl.DateTimeFormat(intlLocale(), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone }).format(value);
    }
    if (gran === 'week') return t('нед. {day}.{month}', { day: d, month: m });
    return new Intl.DateTimeFormat(intlLocale(), { month: 'long', year: 'numeric', timeZone }).format(value);
  }
  if (gran === 'day') return `${d}.${m}.${y}`;
  if (gran === 'week') return `нед. ${d}.${m}`;
  return `${MONTHS_RU[p.month - 1]} ${y}`;
}

/** Валидный ключ поля для метрики sum/avg, либо ошибка 400. */
function requireFieldKey(fieldKey: string | null | undefined, what: string): string {
  const key = (fieldKey ?? '').trim();
  if (!key || !FIELD_KEY_RE.test(key)) {
    throw Object.assign(
      new Error(t('Для метрики «{v0}» нужно валидное поле (буквы, цифры, _)', { v0: what })),
      { status: 400 }
    );
  }
  return key;
}

// ─── Построение SELECT-фрагментов ────────────────────────────────────────────

export interface DimensionSql {
  joins: string;
  // выражения для SELECT (источники label/color)
  labelExpr: string;
  colorExpr: string;
  // элементы GROUP BY (только реальные колонки; литералы вроде NULL сюда НЕ
  // попадают — Postgres трактует bare NULL в GROUP BY как позиционную константу).
  groupByExprs: string[];
  // у date-измерения сортируем по периоду ASC, поэтому несём отдельный ключ сортировки
  sortKey: string | null;
}

interface MetricSql {
  expr: string;
  label: string;
}

/**
 * Фрагмент SQL для измерения (group by). Жёсткий whitelist по kind; fieldKey и
 * часовой пояс подаются ТОЛЬКО как $-параметры (их индексы — fieldParamIdx и tzParamIdx).
 */
export function buildDimension(
  dim: ReportDimension,
  fieldParamIdx: number,
  tzParamIdx = 0
): DimensionSql {
  switch (dim.kind) {
    case 'status':
      // statuses подключается в базовом FROM (нужен и фильтру по s.key) — здесь не дублируем.
      return {
        joins: '',
        labelExpr: `COALESCE(s.name, 'Без статуса')`,
        colorExpr: 's.color',
        groupByExprs: ['s.name', 's.color'],
        sortKey: null,
      };
    case 'assignee': {
      // В JOIN есть строка на каждого исполнителя. Для количества считаем уникальные записи.
      const labelExpr = `COALESCE(CASE WHEN u.id IS NOT NULL THEN ${displayNameSql('u')} END, 'Не назначен')`;
      return {
        joins: `LEFT JOIN record_assignees ra ON ra.record_id = r.id AND ra.role = 'assignee' LEFT JOIN users u ON u.id = ra.user_id`,
        labelExpr,
        colorExpr: 'NULL',
        groupByExprs: [labelExpr],
        sortKey: null,
      };
    }
    case 'object_type':
      // Кросс-тип разрез (используется при objectTypeKey=null).
      return {
        joins: '',
        labelExpr: 'ot.name',
        colorExpr: 'NULL',
        groupByExprs: ['ot.name'],
        sortKey: null,
      };
    case 'field': {
      // Нормализуем NULL и '' в одно выражение и в SELECT, и в GROUP BY (включая
      // GROUPING SETS сводной): иначе две группы «Не задано» перезаписывают друг друга.
      const labelExpr = `COALESCE(NULLIF(r.data->>$${fieldParamIdx}, ''), 'Не задано')`;
      return {
        joins: '',
        labelExpr,
        colorExpr: 'NULL',
        groupByExprs: [labelExpr],
        sortKey: null,
      };
    }
    case 'date': {
      const gran = GRANULARITY[granularityOf(dim)];
      // gran — литерал из whitelist'а, tz — проверенный IANA-пояс $-параметром.
      // Без AT TIME ZONE Postgres режет по UTC, и сделки 00:00–08:59 по Якутску
      // попадали во вчера (GitLab #128). Обратный AT TIME ZONE возвращает
      // timestamptz начала локального периода — ключ не сдвигается при сериализации.
      const bucket = tzParamIdx > 0
        ? `(date_trunc('${gran}', r.created_at AT TIME ZONE $${tzParamIdx}) AT TIME ZONE $${tzParamIdx})`
        : `date_trunc('${gran}', r.created_at)`;
      return {
        joins: '',
        labelExpr: bucket,
        colorExpr: 'NULL',
        groupByExprs: [bucket],
        sortKey: bucket,
      };
    }
  }
}

function buildDedupMetricExpr(kind: ReportMetricKind, valueExpr: string): string {
  switch (kind) {
    case 'count': return 'count(DISTINCT r.id)::float';
    case 'sum': return `SUM(${valueExpr})::float`;
    case 'avg': return `AVG(${valueExpr})::float`;
    case 'min': return `MIN(${valueExpr})::float`;
    case 'max': return `MAX(${valueExpr})::float`;
  }
}

/**
 * Фрагмент SQL для метрики. Жёсткий whitelist по kind; fieldKey уходит ТОЛЬКО
 * параметром (metricParamIdx). sum/avg без валидного поля → ошибка 400.
 * Число из поля разбирается тем же правилом, что в воронке и «Обзоре»
 * (amount-sql.ts): раньше «1 500 000» роняло отчёт ошибкой приведения, а
 * суммы конструктора и «Пайплайна» расходились (жучок №141).
 *
 * fieldName — человеческое имя поля из метамодели: в подписи стоял сырой ключ
 * («Сумма: amount»), он же уезжал в заголовок CSV и в имя сохранённого отчёта,
 * хотя в выпадающем списке человек выбирал «Сумма сделки».
 */
function buildMetric(metric: ReportMetric, metricParamIdx: number, fieldName?: string): MetricSql {
  switch (metric.kind) {
    case 'count':
      return { expr: 'count(*)::float', label: t('Количество') };
    case 'sum': {
      const key = requireFieldKey(metric.fieldKey, t('Сумма'));
      return {
        expr: `SUM(${numericTextSql(`r.data->>$${metricParamIdx}`)})::float`,
        label: t('Сумма: {field}', { field: fieldName || key }),
      };
    }
    case 'avg': {
      const key = requireFieldKey(metric.fieldKey, t('Среднее'));
      return {
        expr: `AVG(${numericTextSql(`r.data->>$${metricParamIdx}`)})::float`,
        label: t('Среднее: {field}', { field: fieldName || key }),
      };
    }
    case 'min': {
      const key = requireFieldKey(metric.fieldKey, t('Минимум'));
      return {
        expr: `MIN(${numericTextSql(`r.data->>$${metricParamIdx}`)})::float`,
        label: t('Минимум: {field}', { field: fieldName || key }),
      };
    }
    case 'max': {
      const key = requireFieldKey(metric.fieldKey, t('Максимум'));
      return {
        expr: `MAX(${numericTextSql(`r.data->>$${metricParamIdx}`)})::float`,
        label: t('Максимум: {field}', { field: fieldName || key }),
      };
    }
  }
}

// Сырая строка агрегата из pg. label_raw — текст ИЛИ Date (для date-измерения).
interface AggRow {
  record_count?: number;
  label_raw: string | Date | null;
  value: number | string | null;
  color: string | null;
}

// ─── Запуск отчёта ───────────────────────────────────────────────────────────

/** Поле фильтра «На удаление» (filter.ts). */
const DELETE_REQUESTED_FIELD = 'deleteRequestedAt';

/** Упоминает ли фильтр (с вложенными группами) поле field. */
export function filterMentionsField(filter: unknown, field: string): boolean {
  if (!filter || typeof filter !== 'object') return false;
  const node = filter as { field?: unknown; items?: unknown };
  if (node.field === field) return true;
  return Array.isArray(node.items) && node.items.some((item) => filterMentionsField(item, field));
}

type ReportFields = Pick<ReportConfig, 'objectTypeKey' | 'metric' | 'filter'>
  & Partial<Pick<ReportConfig, 'dimension' | 'dimension2' | 'metricId'>>;

/**
 * Запуск проверяет используемые поля. Сохранённое определение возвращается целиком,
 * поэтому в нём проверяем и ключи, оставшиеся после смены вида группировки или агрегата.
 */
export function reportFieldKeys(config: ReportFields, stored = false): string[] {
  const keys = new Set<string>();
  for (const dim of [config.dimension, config.dimension2]) {
    const key = stored || dim?.kind === 'field' ? dim?.fieldKey?.trim() : '';
    if (key) keys.add(key);
  }
  const metricKey = stored || config.metric?.kind !== 'count' ? config.metric?.fieldKey?.trim() : '';
  if (metricKey) keys.add(metricKey);
  for (const key of filterDataKeys(config.filter)) keys.add(key);
  return [...keys];
}

/** Общая область выборки для одномерного и сводного отчёта, а также детализации. */
export async function buildBase(
  config: ReportConfig, viewer: Viewer, opts?: ReportRunOptions
): Promise<{ where: string; params: unknown[]; timeZone: string }> {
  /*
   * Скрытое от роли поле в отчёт не попадает (жучок №236).
   *
   * Было: участник, которому «Интерес» сделки закрыт на просмотр, строил по
   * нему диаграмму — группировка шла по data->>key без учёта прав, и подписи
   * столбцов были ровно значениями поля. Проверка здесь, в общей части всех
   * путей: запуск, сводная, провал в записи, CSV, дашборды и рассылки идут
   * через buildBase. Отчёт по всем типам (objectTypeKey=null) проверяется по
   * полям, скрытым хотя бы в одном типе.
   */
  await assertFieldsViewable(config.objectTypeKey || null, viewer.role, reportFieldKeys(config));
  const timeZone = opts?.timeZone && isValidTimezone(opts.timeZone)
    ? opts.timeZone
    : await datesTimeZone(viewer.userId || null);
  // Один период для экрана, CSV, провала, дашбордов и рассылки. Явное окно
  // (например, предыдущее для сравнения) имеет приоритет над сохранённым.
  if (config.period && opts?.dateFrom == null && opts?.dateTo == null) {
    opts = { ...opts, ...reportWindows(config.period, timeZone).current };
  }
  const acc = await accountId();
  const params: unknown[] = [acc];

  // FROM/WHERE: база. $1 = account_id.
  let where = 'WHERE r.account_id = $1 AND r.deleted_at IS NULL';
  /*
   * Записи «На удаление» (0175, тестовые, ошибочные) не считаются — ни в
   * графиках «Обзора», ни в отчётах (жучки №211, №213): конструктор показывал
   * 122 сделки против 118 в воронке, а «Продажи по времени» — пик из сделки,
   * которую уже попросили удалить (GitLab #94). Детализация ячейки
   * (reports-drill.ts) идёт через ту же базу, поэтому список под числом с ним
   * не расходится. Кроме отчёта, который сам о них: условие на «На удаление»
   * в фильтре — значит, их и хотят посчитать.
   */
  const userFilter = dropIncompleteConditions(config.filter);
  if (!filterMentionsField(userFilter, DELETE_REQUESTED_FIELD)) {
    where += ' AND r.delete_requested_at IS NULL';
  }

  // Опциональный фильтр по типу объекта (как параметр).
  if (config.objectTypeKey) {
    params.push(config.objectTypeKey);
    where += ` AND ot.key = $${params.length}`;
  }

  // Опциональное окно по created_at записей (для трендов/дельт дашборда).
  // Значения уходят строго $-параметрами — никакой интерполяции дат в текст.
  if (opts?.dateFrom) {
    params.push(opts.dateFrom);
    where += ` AND r.created_at >= $${params.length}`;
  }
  if (opts?.dateTo) {
    params.push(opts.dateTo);
    where += ` AND r.created_at < $${params.length}`;
  }

  // В «Обзоре» у графиков сделок тот же срез и ACL, что у плиток и воронки.
  // Остальные отчёты сохраняют прямой фильтр команды.
  if (config.objectTypeKey === 'deal' && opts?.overviewScope) {
    where += ' ' + overviewScopeSql(viewer, { scope: opts.overviewScope, teamId: opts.teamId }, params);
  } else {
    if (opts?.teamId != null) where += ` AND r.team_id = $${params.push(opts.teamId)}`;
    where += ` ${recordReadScopeSql(viewer, params)}`;
  }
  if (!config.objectTypeKey || config.objectTypeKey === 'task') {
    where += ` ${taskViewScopeSql(await resolveTaskViewScope(viewer, opts), params, config.objectTypeKey === 'task')}`;
  }

  // Пользовательский фильтр (Filter DSL) — ДО агрегации. Компилируется тем же
  // безопасным компилятором, что и поиск (whitelist полей/операторов, $-параметры).
  // Передаём часовой пояс (для календарных дат) и типы data.* полей (для multilist).
  // Делаем здесь, ДО пушей field/metric-ключей — чтобы нумерация $ не сбилась.
  const filterKeys = filterDataKeys(userFilter);
  let fieldTypes: Map<string, string> | undefined;
  if (filterKeys.length > 0 && config.objectTypeKey) {
    const ot = await getObjectTypeByKey(config.objectTypeKey);
    if (ot?.fields?.length) {
      const map = new Map<string, string>();
      for (const f of ot.fields) {
        if (f.key && f.type) map.set(f.key, f.type);
      }
      if (map.size > 0) fieldTypes = map;
    }
  }
  const compiledFilter = compileFilter(userFilter, params, { timeZone, fieldTypes });
  if (compiledFilter.sql && compiledFilter.sql !== 'TRUE') {
    where += ` AND (${compiledFilter.sql})`;
  }

  return { where, params, timeZone };
}

/**
 * Часовой пояс для date-измерения → $-параметр (один на запрос, если среди
 * активных осей есть хотя бы одна date-ось; иначе 0, чтобы не передавать
 * Postgres неиспользуемый параметр).
 */
export function pushDimensionTimezoneParam(
  dims: readonly ReportDimension[], timeZone: string, params: unknown[]
): number {
  if (!dims.some((d) => d.kind === 'date')) return 0;
  params.push(timeZone);
  return params.length;
}

/**
 * Ключ поля для field-измерения → $-параметр; возвращает индекс параметра
 * (0 — измерение не по полю). Невалидный ключ → 400, инъекция не выполняется.
 */
export function pushDimensionFieldParam(
  dim: ReportDimension, params: unknown[], what?: string
): number {
  if (dim.kind !== 'field') return 0;
  const key = dim.fieldKey?.trim() ?? '';
  if (!key || !FIELD_KEY_RE.test(key)) {
    const scope = what ? ` ${what}` : '';
    throw Object.assign(
      new Error(t('Для измерения{v0} по полю нужно валидное поле (буквы, цифры, _)', { v0: scope })),
      { status: 400 }
    );
  }
  params.push(key);
  return params.length;
}

/**
 * Человеческое имя поля метамодели по его ключу. null — поля нет (тогда в
 * подписи останется ключ: врать про несуществующее поле хуже, чем показать ключ).
 */
async function fieldNameOf(
  objectTypeKey: string | null | undefined,
  fieldKey: string | null | undefined
): Promise<string | undefined> {
  if (!fieldKey || !objectTypeKey) return undefined;
  const ot = await getObjectTypeByKey(objectTypeKey);
  return ot?.fields.find((f) => f.key === fieldKey)?.name || undefined;
}

/**
 * Динамическая безопасная агрегация по записям аккаунта.
 * RBAC: owner/admin — все записи, member — только видимые (memberScopeSql).
 * Все значения — через $-параметры; вид/гранулярность — только по whitelist'у.
 * Если задано dimension2 — отдаёт сводную таблицу (см. runPivotReport).
 */
export async function runReport(
  config: ReportConfig, viewer: Viewer, opts?: ReportRunOptions
): Promise<ReportResult> {
  const run = () => runWithActorPermissions(viewer.userId, () => runReportWithPermissions(config, viewer, opts));
  // Исторические DB-фикстуры используют тот же аккаунт 1, что db.ts.
  return run();
}

async function runReportWithPermissions(
  config: ReportConfig, viewer: Viewer, opts?: ReportRunOptions
): Promise<ReportResult> {
  const base = await buildBase(config, viewer, opts);
  if (config.dimension2) return runPivotReport(config, config.dimension2, base, opts);
  const { where, params } = base;
  const flatLimit = clampLimit(opts?.maxFlatRows, MAX_FLAT_ROWS, EXPORT_MAX_FLAT_ROWS);

  // Параметр ключа поля для метрики (sum/avg/min/max — всем нужно числовое поле).
  // Он идёт ДО параметра измерения: итоговому запросу измерение не нужно, и
  // так его параметры — ровно начало общего списка (Postgres отвергает запрос,
  // которому передали лишние параметры).
  let metricParamIdx = 0;
  if (config.metric.kind !== 'count') {
    const key = requireFieldKey(config.metric.fieldKey, 'агрегат');
    params.push(key);
    metricParamIdx = params.length;
  }
  const metric = buildMetric(
    config.metric,
    metricParamIdx,
    await fieldNameOf(config.objectTypeKey, config.metric.fieldKey),
  );
  const totalParams = [...params];

  const fieldParamIdx = pushDimensionFieldParam(config.dimension, params);
  const tzParamIdx = pushDimensionTimezoneParam([config.dimension], base.timeZone, params);
  const dim = buildDimension(config.dimension, fieldParamIdx, tzParamIdx);

  // Базовый FROM без 1:N JOIN'ов измерения (record_assignees): итог по всей
  // выборке обязан считать каждую запись ровно один раз, даже при нескольких
  // исполнителях на записи (иначе sum удваивается, а avg перекашивается).
  const baseFrom =
    `FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
      ${where}`;
  const from =
    `FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
       ${dim.joins}
      ${where}`;
  // Сегмент и детализация должны совпадать, включая пустой и отсутствующий источник
  // и одноимённых исполнителей, назначенных на одну запись.
  const groupBy = dim.groupByExprs.join(', ');
  const isAssignee = config.dimension.kind === 'assignee';
  const groupMetric = config.metric.kind === 'count' && isAssignee
    ? 'count(DISTINCT r.id)::float' : metric.expr;
  const includeCount = opts?.overviewScope && config.objectTypeKey === 'deal' && config.metric.kind === 'sum';

  // Потолок отбирает ЛУЧШИЕ строки, а у линии времени лучшие — последние:
  // отчёт «по дням за год» с сортировкой по возрастанию показывал бы первые
  // 50 дней и молчал про остальные. Поэтому отбираем по убыванию, а порядок
  // для показа восстанавливаем снаружи.
  const pickOrder = dim.sortKey ? `${dim.sortKey} DESC` : 'value DESC';
  const showOrder = dim.sortKey ? 'sort_key ASC' : 'value DESC';

  // Для assignee с sum/avg/min/max дедуплицируем пары (r.id, label_raw),
  // чтобы два одноимённых исполнителя на одной записи не удваивали агрегат группы.
  const sql = isAssignee && config.metric.kind !== 'count'
    ? `SELECT * FROM (
       SELECT r.label_raw, ${buildDedupMetricExpr(config.metric.kind, 'r.metric_val')} AS value, NULL AS color
              ${includeCount ? ', count(DISTINCT r.id)::int AS record_count' : ''}
         FROM (
           SELECT DISTINCT r.id, ${dim.labelExpr} AS label_raw, ${numericTextSql(`r.data->>$${metricParamIdx}`)} AS metric_val
             ${from}
         ) r
        GROUP BY r.label_raw
        ORDER BY value DESC
        LIMIT ${flatLimit}
     ) picked
      ORDER BY value DESC`
    : `SELECT * FROM (
       SELECT ${dim.labelExpr} AS label_raw, ${groupMetric} AS value, ${dim.colorExpr} AS color
              ${includeCount ? ', count(DISTINCT r.id)::int AS record_count' : ''}
              ${dim.sortKey ? `, ${dim.sortKey} AS sort_key` : ''}
         ${from}
        GROUP BY ${groupBy}
        ORDER BY ${pickOrder}
        LIMIT ${flatLimit}
     ) picked
      ORDER BY ${showOrder}`;

  // Итог метрики по всей выборке и число групп — отдельными запросами по тем же
  // условиям: считать «итого» сложением показанных строк нельзя (см. ReportResult).
  // Итог всегда идёт по baseFrom без dim.joins, чтобы 1:N JOIN не дублировал записи.
  const [rawRes, totalRes, groupsRes] = await Promise.all([
    pool.query(sql, params),
    pool.query(`SELECT ${groupMetric} AS value ${baseFrom}`, totalParams),
    // В подзапросе повторяем агрегат: Postgres отвергает запрос, которому
    // передали больше параметров, чем он использует, — а параметр метрики
    // живёт именно в нём.
    pool.query(
      `SELECT count(*)::int AS n FROM (SELECT ${metric.expr} ${from} GROUP BY ${groupBy}) g`,
      params
    ),
  ]);
  const raw = rawRes.rows as AggRow[];

  const rows: ReportRow[] = raw.map((r): ReportRow => {
    /*
     * Пусто — это не ноль.
     *
     * Сумма и среднее по группе, где поле не заполнено ни у одной записи,
     * приходили нулём: на графике такая группа выглядела как настоящий ноль —
     * «продали на 0 рублей» вместо «данных нет». Различаем: null доходит до
     * таблицы прочерком, а на графике столбца просто не будет.
     */
    const value = r.value == null ? null : Number(r.value);
    const label = axisLabel(r.label_raw, config.dimension, base.timeZone);
    return {
      label, value, color: r.color ?? null, key: axisKey(r.label_raw, config.dimension),
      ...(r.record_count != null ? { recordCount: Number(r.record_count) } : {}),
    };
  });

  const total = Number((totalRes.rows[0] as { value: number | string | null } | undefined)?.value ?? 0);
  const groupCount = (groupsRes.rows[0] as { n: number } | undefined)?.n ?? rows.length;
  return { rows, total, metricLabel: metric.label, metricKind: config.metric.kind, groupCount, truncated: groupCount > rows.length };
}

// Потолок строк плоского отчёта для экрана: столько групп ещё читается на графике.
// Сколько групп всего — в groupCount, и UI обязан сказать про обрезку.
export const MAX_FLAT_ROWS = 50;
/** Безопасный потолок строк плоского отчёта для CSV-выгрузки (#543). */
export const EXPORT_MAX_FLAT_ROWS = 5000;

// ─── Сводная таблица (два измерения) ─────────────────────────────────────────

// Потолки осей для экрана. Строки/колонки сверх потолка отбрасываются, но их
// количество уезжает в truncatedRows/truncatedColumns — UI обязан показать это явно.
// grandTotal при этом остаётся полным: он считается в SQL по всем данным.
export const MAX_PIVOT_ROWS = 50;
export const MAX_PIVOT_COLUMNS = 30;
/** Безопасные потолки осей сводной для CSV-выгрузки (#543). */
export const EXPORT_MAX_PIVOT_ROWS = 500;
export const EXPORT_MAX_PIVOT_COLUMNS = 100;
// Защита от комбинаторного взрыва: сочетаний больше — просим сузить выборку.
const MAX_PIVOT_RESULT_ROWS = 20000;

function clampLimit(requested: number | undefined, fallback: number, hardMax: number): number {
  if (requested == null || !Number.isFinite(requested)) return fallback;
  return Math.min(Math.max(Math.trunc(requested), 1), hardMax);
}

// Сырая строка сводной агрегации. g1/g2 — маркеры GROUPING(): 1 означает, что
// соответствующая ось в этой строке схлопнута, то есть строка является итогом.
interface PivotAggRow {
  l1: string | Date | null;
  c1: string | null;
  l2: string | Date | null;
  c2: string | null;
  g1: number | string;
  g2: number | string;
  value: number | string | null;
}

// Значение оси до форматирования метки.
interface AxisEntry {
  raw: string | Date | null;
  color: string | null;
  total: number;
}

/**
 * Стабильный ключ сырой метки для Map. Префикс типа ('s'/'d'/'n') исключает
 * коллизию строки с датой и с NULL — метка пользователя может быть любой.
 */
function rawKey(v: string | Date | null): string {
  if (v == null) return 'n:';
  return v instanceof Date ? `d:${v.toISOString()}` : `s:${v}`;
}

/**
 * Ключ ячейки из двух ключей осей. Длина первого идёт префиксом, поэтому
 * границу нельзя подделать меткой с разделителем внутри.
 */
function cellKey(k1: string, k2: string): string {
  return `${k1.length}:${k1}${k2}`;
}

/** Дата — по периоду ASC (шкала времени), остальное — по итогу DESC. */
function sortAxis(entries: AxisEntry[], dim: ReportDimension): AxisEntry[] {
  const sorted = [...entries];
  if (dim.kind === 'date') {
    sorted.sort((a, b) => {
      const ta = a.raw instanceof Date ? a.raw.getTime() : 0;
      const tb = b.raw instanceof Date ? b.raw.getTime() : 0;
      return ta - tb;
    });
  } else {
    sorted.sort((a, b) => b.total - a.total);
  }
  return sorted;
}

/**
 * Ключ группы оси для drill-down. У date-оси это ISO начала периода (метка
 * «август 2026» обратно в границы периода не превращается), у остальных —
 * само значение группировки, то есть та же строка, что и метка.
 */
function axisKey(raw: string | Date | null, dim: ReportDimension): string {
  if (dim.kind === 'date') return raw instanceof Date ? raw.toISOString() : String(raw ?? '');
  return raw == null ? '' : String(raw);
}

/** Метка оси: для date — период по гранулярности в поясе отчёта, иначе — локализованный sentinel или как есть. */
function axisLabel(raw: string | Date | null, dim: ReportDimension, timeZone: string): string {
  if (dim.kind !== 'date') {
    const str = raw == null ? '' : String(raw);
    return SENTINEL_AXIS_LABELS.has(str) ? t(str) : str;
  }
  if (raw == null) return t('Без даты');
  const d = raw instanceof Date ? raw : new Date(raw);
  return formatDateLabel(d, granularityOf(dim), timeZone);
}

/**
 * Одинаковые измерения дают вырожденную диагональ, а для assignee — ещё и
 * конфликт алиасов в JOIN'ах. Различаем по виду, полю и гранулярности.
 */
function sameDimension(a: ReportDimension, b: ReportDimension): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'field') return (a.fieldKey ?? '') === (b.fieldKey ?? '');
  if (a.kind === 'date') return granularityOf(a) === granularityOf(b);
  return true;
}

/**
 * Сводная таблица: строки — dimension, колонки — dimension2.
 *
 * Ячейки, итоги по строкам, итоги по колонкам и общий итог берутся ОДНИМ
 * запросом через GROUPING SETS. Это не оптимизация, а корректность: итог для
 * avg/min/max нельзя получить суммированием ячеек — его нужно считать по
 * исходным записям, что GROUPING SETS и делает.
 */
async function runPivotReport(
  config: ReportConfig,
  dim2cfg: ReportDimension,
  base: { where: string; params: unknown[]; timeZone: string },
  opts?: ReportRunOptions,
): Promise<ReportResult> {
  const { where, params, timeZone } = base;
  const dim1cfg = config.dimension;

  if (sameDimension(dim1cfg, dim2cfg)) {
    throw Object.assign(
      new Error('Измерения строк и колонок совпадают — выберите разные'),
      { status: 400 }
    );
  }

  const idx1 = pushDimensionFieldParam(dim1cfg, params, 'строк');
  const idx2 = pushDimensionFieldParam(dim2cfg, params, 'колонок');
  const tzParamIdx = pushDimensionTimezoneParam([dim1cfg, dim2cfg], timeZone, params);
  const d1 = buildDimension(dim1cfg, idx1, tzParamIdx);
  const d2 = buildDimension(dim2cfg, idx2, tzParamIdx);

  // Параметр ключа поля для метрики — ровно как в одномерном пути.
  let metricParamIdx = 0;
  if (config.metric.kind !== 'count') {
    params.push(requireFieldKey(config.metric.fieldKey, 'агрегат'));
    metricParamIdx = params.length;
  }
  const metric = buildMetric(
    config.metric,
    metricParamIdx,
    await fieldNameOf(config.objectTypeKey, config.metric.fieldKey),
  );

  const isDim1Assignee = dim1cfg.kind === 'assignee';
  const isDim2Assignee = dim2cfg.kind === 'assignee';

  let sql: string;
  if (isDim1Assignee || isDim2Assignee) {
    // 1:N JOIN record_assignees размножает записи с несколькими исполнителями.
    // Итоги по не-исполнительской оси и grandTotal считаем по CTE base (одна строка
    // на запись r.id, без JOIN), а ячейки и итоги по исполнителю — по CTE by_assignee
    // с дедупликацией (r.id, assignee_label).
    const otherDim = isDim1Assignee ? d2 : d1;
    const assigneeDim = isDim1Assignee ? d1 : d2;
    const hasOtherColor = otherDim.colorExpr !== 'NULL';
    const otherColorSelect = hasOtherColor ? `, ${otherDim.colorExpr} AS other_color` : '';
    const otherColorRef = hasOtherColor ? 'r.other_color' : 'NULL::text';
    const otherGb = hasOtherColor ? 'r.other_label, r.other_color' : 'r.other_label';
    const metricValSelect = config.metric.kind !== 'count'
      ? `, ${numericTextSql(`r.data->>$${metricParamIdx}`)} AS metric_val`
      : '';
    const pivotMetricExpr = buildDedupMetricExpr(config.metric.kind, 'r.metric_val');

    const baseL1 = isDim1Assignee ? 'NULL::text' : 'r.other_label';
    const baseC1 = isDim1Assignee ? 'NULL::text' : otherColorRef;
    const baseL2 = isDim2Assignee ? 'NULL::text' : 'r.other_label';
    const baseC2 = isDim2Assignee ? 'NULL::text' : otherColorRef;
    const baseG1 = isDim1Assignee ? '1' : 'GROUPING(r.other_label)';
    const baseG2 = isDim2Assignee ? '1' : 'GROUPING(r.other_label)';

    const asgL1 = isDim1Assignee ? 'r.assignee_label' : 'r.other_label';
    const asgC1 = isDim1Assignee ? 'NULL::text' : otherColorRef;
    const asgL2 = isDim2Assignee ? 'r.assignee_label' : 'r.other_label';
    const asgC2 = isDim2Assignee ? 'NULL::text' : otherColorRef;
    const asgG1 = isDim1Assignee ? '0' : 'GROUPING(r.other_label)';
    const asgG2 = isDim2Assignee ? '0' : 'GROUPING(r.other_label)';

    sql =
      `WITH base AS (
         SELECT r.id, ${otherDim.labelExpr} AS other_label${otherColorSelect}${metricValSelect}
           FROM records r
           JOIN object_types ot ON ot.id = r.object_type_id
           LEFT JOIN statuses s ON s.id = r.status_id
          ${where}
       ),
       by_assignee AS (
         SELECT DISTINCT r.id, r.other_label${hasOtherColor ? ', r.other_color' : ''},
                ${assigneeDim.labelExpr} AS assignee_label${config.metric.kind !== 'count' ? ', r.metric_val' : ''}
           FROM base r
           ${assigneeDim.joins}
       )
       SELECT l1, c1, l2, c2, g1, g2, value FROM (
         SELECT ${baseL1} AS l1, ${baseC1} AS c1,
                ${baseL2} AS l2, ${baseC2} AS c2,
                ${baseG1} AS g1, ${baseG2} AS g2,
                ${pivotMetricExpr} AS value
           FROM base r
          GROUP BY GROUPING SETS ((${otherGb}), ())
         UNION ALL
         SELECT ${asgL1} AS l1, ${asgC1} AS c1,
                ${asgL2} AS l2, ${asgC2} AS c2,
                ${asgG1} AS g1, ${asgG2} AS g2,
                ${pivotMetricExpr} AS value
           FROM by_assignee r
          GROUP BY GROUPING SETS ((${otherGb}, r.assignee_label), (r.assignee_label))
       ) pivot_rows
       ORDER BY (CASE WHEN g1 = 1 OR g2 = 1 THEN 0 ELSE 1 END)
       LIMIT ${MAX_PIVOT_RESULT_ROWS + 1}`;
  } else {
    const gb1 = d1.groupByExprs.join(', ');
    const gb2 = d2.groupByExprs.join(', ');
    // GROUPING() по ПЕРВОМУ выражению оси: внутри одного grouping set выражения
    // оси либо присутствуют все, либо отсутствуют все — первого достаточно.
    const g1 = `GROUPING(${d1.groupByExprs[0]})`;
    const g2 = `GROUPING(${d2.groupByExprs[0]})`;

    // Одинаковые фрагменты JOIN не дублируем: алиасы внутри уникальны.
    const joins = d1.joins === d2.joins ? d1.joins : `${d1.joins} ${d2.joins}`;

    sql =
      `SELECT ${d1.labelExpr} AS l1, ${d1.colorExpr} AS c1,
              ${d2.labelExpr} AS l2, ${d2.colorExpr} AS c2,
              ${g1} AS g1, ${g2} AS g2,
              ${metric.expr} AS value
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id
         LEFT JOIN statuses s ON s.id = r.status_id
         ${joins}
        ${where}
        GROUP BY GROUPING SETS ((${gb1}, ${gb2}), (${gb1}), (${gb2}), ())
        ORDER BY (CASE WHEN ${g1} = 1 OR ${g2} = 1 THEN 0 ELSE 1 END)
        LIMIT ${MAX_PIVOT_RESULT_ROWS + 1}`;
  }

  const raw = (await pool.query(sql, params)).rows as PivotAggRow[];
  // Итоговые строки идут первыми (ORDER BY выше), поэтому при переполнении
  // отбрасываются именно ячейки — но в этом случае мы всё равно отдаём 400.
  if (raw.length > MAX_PIVOT_RESULT_ROWS) {
    throw Object.assign(
      new Error('Слишком много сочетаний строк и колонок — сузьте фильтр или период'),
      { status: 400 }
    );
  }

  const rowsMap = new Map<string, AxisEntry>();
  const colsMap = new Map<string, AxisEntry>();
  const cells = new Map<string, number>();
  let grandTotal = 0;

  for (const row of raw) {
    const rowsCollapsed = Number(row.g1) === 1;
    const colsCollapsed = Number(row.g2) === 1;
    const value = Number(row.value ?? 0);
    if (rowsCollapsed && colsCollapsed) {
      grandTotal = value;
    } else if (colsCollapsed) {
      rowsMap.set(rawKey(row.l1), { raw: row.l1, color: row.c1 ?? null, total: value });
    } else if (rowsCollapsed) {
      colsMap.set(rawKey(row.l2), { raw: row.l2, color: row.c2 ?? null, total: value });
    } else {
      cells.set(cellKey(rawKey(row.l1), rawKey(row.l2)), value);
    }
  }

  const allRows = sortAxis([...rowsMap.values()], dim1cfg);
  const allCols = sortAxis([...colsMap.values()], dim2cfg);
  const rowLimit = clampLimit(opts?.maxPivotRows, MAX_PIVOT_ROWS, EXPORT_MAX_PIVOT_ROWS);
  const colLimit = clampLimit(opts?.maxPivotColumns, MAX_PIVOT_COLUMNS, EXPORT_MAX_PIVOT_COLUMNS);
  const keptRows = allRows.slice(0, rowLimit);
  const keptCols = allCols.slice(0, colLimit);

  const columns: ReportPivotColumn[] = keptCols.map((c) => ({
    key: axisKey(c.raw, dim2cfg),
    label: axisLabel(c.raw, dim2cfg, timeZone),
    color: c.color,
    total: c.total,
  }));

  const pivotRows: ReportPivotRow[] = keptRows.map((r) => {
    const k1 = rawKey(r.raw);
    return {
      key: axisKey(r.raw, dim1cfg),
      label: axisLabel(r.raw, dim1cfg, timeZone),
      color: r.color,
      total: r.total,
      values: keptCols.map((c) => cells.get(cellKey(k1, rawKey(c.raw))) ?? null),
    };
  });

  // rows — прежний одномерный контракт: итоги по строкам. Графики bar/pie/line
  // продолжают работать, а числа корректны для любой метрики, потому что
  // приходят из SQL, а не из суммирования ячеек.
  const rows: ReportRow[] = pivotRows.map((r) => ({
    label: r.label,
    value: r.total,
    color: r.color,
    key: r.key,
  }));

  return {
    rows,
    total: grandTotal,
    metricLabel: metric.label,
    metricKind: config.metric.kind,
    pivot: {
      columns,
      rows: pivotRows,
      grandTotal,
      truncatedRows: allRows.length - keptRows.length,
      truncatedColumns: allCols.length - keptCols.length,
    },
  };
}

// ─── CRUD сохранённых отчётов (аккаунт-скоуп, как views) ──────────────────────

/**
 * Ссылка на метрику не заменяет проверку полей самого отчёта. Отдаём только
 * определения, доступные целиком, включая собственный фильтр метрики.
 * Правила читаем один раз на тип в пределах запроса, связанные метрики — одной выборкой.
 */
export async function visibleReportDefinitions<T extends ReportFields>(configs: readonly T[], role: Role): Promise<Set<T>> {
  if (role !== 'member') return new Set(configs);
  const ids = [...new Set(configs.flatMap((c) => c.metricId == null ? [] : [c.metricId]))];
  const metrics = new Map<number, ReportFields>();
  if (ids.length) {
    const { rows } = await pool.query<{
      id: number; objectTypeKey: string | null; config: Pick<ReportFields, 'metric' | 'filter'>;
    }>(
      `SELECT id, object_type_key AS "objectTypeKey", config FROM report_metrics
        WHERE account_id = $1 AND id = ANY($2::bigint[])`,
      [await accountId(), ids],
    );
    for (const row of rows) metrics.set(Number(row.id), { ...row.config, objectTypeKey: row.objectTypeKey });
  }

  const rules = new Map<string | null, Set<string>>();
  async function allowed(config: ReportFields, type = config.objectTypeKey): Promise<boolean> {
    let keys: string[];
    try {
      keys = reportFieldKeys(config, true);
    } catch (error) {
      // Одно некорректное старое определение не должно скрывать остальные.
      if ((error as { status?: number }).status === 400) return false;
      throw error;
    }
    if (!keys.length) return true;
    const scope = type || null;
    const hidden = rules.get(scope) ?? await hiddenFieldKeys(scope, role);
    rules.set(scope, hidden);
    return keys.every((key) => !hidden.has(key));
  }

  const visible = new Set<T>();
  for (const config of configs) {
    if (!(await allowed(config))) continue;
    if (config.metricId != null) {
      const metric = metrics.get(config.metricId);
      // Проверяем и объявленный тип метрики, и фактическую область отчёта (в том числе все типы).
      if (!metric || !(await allowed(metric))) continue;
      if (metric.objectTypeKey !== config.objectTypeKey && !(await allowed(metric, config.objectTypeKey))) continue;
    }
    visible.add(config);
  }
  return visible;
}

interface SavedReportRow {
  id: number;
  name: string;
  config: ReportConfig | null;
  createdBy?: number | null;
  shared?: boolean;
  createdAt: Date | string;
}

/** Права на изменение/удаление отчётов и дашбордов: владелец, админ или автор записи. */
export function canManageOwnedEntity(
  createdBy: number | null | undefined,
  actor: { userId: number; role: Role },
): boolean {
  if (actor.role === 'owner' || actor.role === 'admin') return true;
  return createdBy != null && actor.userId > 0 && Number(createdBy) === actor.userId;
}

function toSavedReport(row: SavedReportRow): SavedReport {
  return {
    id: Number(row.id),
    name: row.name,
    config: (row.config ?? {}) as ReportConfig,
    ...(row.createdBy !== undefined ? { createdBy: row.createdBy == null ? null : Number(row.createdBy) } : {}),
    ...(row.shared !== undefined ? { shared: Boolean(row.shared) } : {}),
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  };
}

/** Сохранённые отчёты аккаунта, новые сверху. */
export async function listReports(role: Role = 'member', ids?: number[], viewerId?: number): Promise<SavedReport[]> {
  if (ids?.length === 0) return [];
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT id, name, config, created_by AS "createdBy", shared, created_at AS "createdAt"
       FROM reports WHERE account_id = $1${ids ? ' AND id = ANY($2::bigint[])' : ''} ORDER BY id DESC`,
    ids ? [acc, ids] : [acc]
  )).rows as SavedReportRow[];
  const reports = rows.map(toSavedReport).filter((r) => (
    role !== 'member' || r.shared !== false || (viewerId != null && r.createdBy === viewerId)
  ));
  const visible = await visibleReportDefinitions(reports.map((r) => r.config), role);
  return reports.filter((r) => visible.has(r.config));
}

export async function assertReportVisible(id: number, role: Role, viewerId?: number): Promise<void> {
  if (role === 'member' && !(await listReports(role, [id], viewerId)).length) {
    throw Object.assign(new Error('Отчёт не найден'), { status: 404 });
  }
}

/** Создать сохранённый отчёт. */
export async function createReport(
  name: string, config: ReportConfig, createdBy: number | null, role: Role = 'member', shared = true,
): Promise<SavedReport> {
  if (!(await visibleReportDefinitions([config], role)).has(config)) {
    throw Object.assign(new Error('Недостаточно прав для сохранения отчёта'), { status: 403 });
  }
  const acc = await accountId();
  /*
   * Имя отчёта уникально в аккаунте.
   *
   * Кнопка «Сохранить» предлагает имя по составу отчёта, и второе сохранение
   * того же среза заводило ещё одну карточку с тем же названием. На боевом
   * так накопились три «Сделка · по статусу · количество»: какая из них чья и
   * чем отличается — по списку не понять, а переименовать было нечем.
   */
  const clash = (await pool.query(
    'SELECT 1 FROM reports WHERE account_id = $1 AND lower(name) = lower($2) LIMIT 1',
    [acc, name]
  )).rowCount;
  if (clash) {
    throw Object.assign(
      new Error(t('Отчёт с именем «{v0}» уже есть — выберите другое имя', { v0: name })),
      { status: 409 }
    );
  }
  const row = (await pool.query(
    `INSERT INTO reports (account_id, name, config, created_by, shared)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, name, config, created_by AS "createdBy", shared, created_at AS "createdAt"`,
    [acc, name, JSON.stringify(config), createdBy, shared]
  )).rows[0] as SavedReportRow;
  return toSavedReport(row);
}

/** Полное обновление сохранённого отчёта (name, config, shared) без создания дублей. */
export async function updateReport(
  id: number,
  input: { name: string; config: ReportConfig; shared?: boolean },
  actor: { userId: number; role: Role },
): Promise<SavedReport> {
  await assertReportVisible(id, actor.role, actor.userId);
  const acc = await accountId();
  const existing = (await pool.query(
    'SELECT id, created_by AS "createdBy" FROM reports WHERE id = $1 AND account_id = $2',
    [id, acc]
  )).rows[0] as { id: number; createdBy: number | null } | undefined;
  if (!existing) throw Object.assign(new Error('Отчёт не найден'), { status: 404 });
  if (!canManageOwnedEntity(existing.createdBy, actor)) {
    throw Object.assign(new Error('Изменять или удалять чужой отчёт может только его автор или администратор'), { status: 403 });
  }
  if (!(await visibleReportDefinitions([input.config], actor.role)).has(input.config)) {
    throw Object.assign(new Error('Недостаточно прав для сохранения отчёта'), { status: 403 });
  }
  const clash = (await pool.query(
    'SELECT 1 FROM reports WHERE account_id = $1 AND lower(name) = lower($2) AND id <> $3 LIMIT 1',
    [acc, input.name, id]
  )).rowCount;
  if (clash) {
    throw Object.assign(new Error(t('Отчёт с именем «{v0}» уже есть', { v0: input.name })), { status: 409 });
  }
  const row = (await pool.query(
    `UPDATE reports
        SET name = $3,
            config = $4,
            shared = COALESCE($5::boolean, shared)
      WHERE id = $1 AND account_id = $2
     RETURNING id, name, config, created_by AS "createdBy", shared, created_at AS "createdAt"`,
    [id, acc, input.name, JSON.stringify(input.config), input.shared ?? null]
  )).rows[0] as SavedReportRow | undefined;
  if (!row) throw Object.assign(new Error('Отчёт не найден'), { status: 404 });
  return toSavedReport(row);
}

/** Переименовать отчёт: имя — единственное, чем карточки различают на глаз. */
export async function renameReport(id: number, name: string, role: Role = 'member', actorId?: number): Promise<SavedReport> {
  await assertReportVisible(id, role, actorId);
  const acc = await accountId();
  if (role === 'member') {
    const existing = (await pool.query(
      'SELECT created_by AS "createdBy" FROM reports WHERE id = $1 AND account_id = $2',
      [id, acc]
    )).rows[0] as { createdBy: number | null } | undefined;
    if (!existing) throw Object.assign(new Error('Отчёт не найден'), { status: 404 });
    if (!canManageOwnedEntity(existing.createdBy, { userId: actorId ?? -1, role })) {
      throw Object.assign(new Error('Изменять или удалять чужой отчёт может только его автор или администратор'), { status: 403 });
    }
  }
  const clash = (await pool.query(
    'SELECT 1 FROM reports WHERE account_id = $1 AND lower(name) = lower($2) AND id <> $3 LIMIT 1',
    [acc, name, id]
  )).rowCount;
  if (clash) {
    throw Object.assign(new Error(t('Отчёт с именем «{v0}» уже есть', { v0: name })), { status: 409 });
  }
  const row = (await pool.query(
    `UPDATE reports SET name = $3 WHERE id = $1 AND account_id = $2
     RETURNING id, name, config, created_by AS "createdBy", shared, created_at AS "createdAt"`,
    [id, acc, name]
  )).rows[0] as SavedReportRow | undefined;
  if (!row) throw Object.assign(new Error('Отчёт не найден'), { status: 404 });
  return toSavedReport(row);
}

/** Удалить сохранённый отчёт аккаунта (чужие/несуществующие — 403 для чужих, no-op для скрытых). */
export async function deleteReport(id: number, role: Role = 'member', actorId?: number): Promise<void> {
  if (role === 'member') {
    const visible = await listReports(role, [id], actorId);
    if (!visible.length) return;
    if (!canManageOwnedEntity(visible[0]!.createdBy, { userId: actorId ?? -1, role })) {
      throw Object.assign(new Error('Изменять или удалять чужой отчёт может только его автор или администратор'), { status: 403 });
    }
  }
  const acc = await accountId();
  await pool.query('DELETE FROM reports WHERE id = $1 AND account_id = $2', [id, acc]);
}
