// Filter DSL → параметризованный SQL WHERE для поиска записей (POST /records/search).
// Структурный (JSON) фильтр вместо строкового языка: безопаснее (нет парсинга
// произвольных выражений). Поля — строго из whitelist (top-level колонки records
// или data.<key> с identifier-safe ключом), значения ВСЕГДА параметризованы →
// SQL-инъекция невозможна. Группы можно вкладывать (AND/OR), глубина/размер ограничены.

import { DEFAULT_TIMEZONE, isValidTimezone, t, zonedDateStart } from '@avateam/shared';
import { CLIENT_WAITING_EXISTS } from './helpdesk/waiting.js';
import { LISTED_OPEN_SQL } from './record-open.js';
import { containsPattern, prefixPattern } from './sql-like.js';

export type FilterOp =
  | 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte'
  | 'contains' | 'startswith' | 'in' | 'between' | 'is_null' | 'not_null';

export interface FilterItem {
  field: string;
  op: FilterOp;
  value?: unknown;
}
export interface FilterGroup {
  logic: 'AND' | 'OR';
  items: Array<FilterItem | FilterGroup>;
}

export interface CompileFilterOptions {
  /** Часовой пояс IANA для календарных дат YYYY-MM-DD (по умолчанию 'UTC'). */
  timeZone?: string;
  /** Типы пользовательских полей `data.<key>` (key → field.type, например 'multilist'). */
  fieldTypes?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
}

const MAX_ITEMS = 50; // суммарно по всему дереву
const MAX_DEPTH = 5;
const MAX_IN = 200; // длина массива для in

// Top-level колонки records, доступные фильтру (имя API → SQL-выражение).
const COLUMN_MAP: Record<string, string> = {
  id: 'r.id',
  title: 'r.title',
  status: 's.key',
  statusKey: 's.key',
  teamId: 'r.team_id',
  authorId: 'r.author_id',
  projectId: 'r.project_id',
  counterpartyId: 'r.counterparty_id',
  parentId: 'r.parent_id',
  createdAt: 'r.created_at',
  updatedAt: 'r.updated_at',
  startAt: 'r.start_at',
  dueAt: 'r.due_at',
  // Номер задачи на доске (Weeek): по нему её знает команда (жучки №150, №186).
  seq: 'r.seq',
  // Пометка «На удаление» (0175): фильтр для тех, кто вправе удалять.
  deleteRequestedAt: 'r.delete_requested_at',
  // Срок ответа обращения (SLA статуса): пресет «Просроченные» и сортировка по
  // «Ответить до» по всей базе, а не по загруженной странице (AVA-61420).
  slaDeadlineAt: 'r.sla_deadline_at',
  // Линия поддержки (1-я по умолчанию, если поле не заполнено) и канал обращения.
  supportLine: "COALESCE(r.data->>'support_line', 'l1')",
  channel: "r.data->>'channel'",
};
const VALID_OPS = new Set<FilterOp>([
  'eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'startswith', 'in', 'between', 'is_null', 'not_null',
]);
const SQL_CMP: Record<string, string> = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };

/*
 * Тип колонки важен на входе, а не в Postgres.
 *
 * Значение top-level колонки уходило в запрос как есть: строка «вчера» в
 * сравнении с due_at давала 22P02 и пятисотку на весь запрос — из-за опечатки
 * в фильтре страница считала себя сломанной. У data.* такая защита уже была
 * (нечисловое → NULL), у типизированных колонок не было.
 *
 * Проверяем здесь и отвечаем 400 с именем поля: это ошибка запроса, а не сбой.
 */
const COLUMN_KIND: Record<string, 'date' | 'number' | 'text'> = {
  id: 'number',
  teamId: 'number',
  authorId: 'number',
  projectId: 'number',
  counterpartyId: 'number',
  parentId: 'number',
  createdAt: 'date',
  updatedAt: 'date',
  startAt: 'date',
  dueAt: 'date',
  seq: 'number',
  deleteRequestedAt: 'date',
  slaDeadlineAt: 'date',
  title: 'text',
  status: 'text',
  statusKey: 'text',
  supportLine: 'text',
  channel: 'text',
};

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDateOnly(v: unknown): { year: number; month: number; day: number } | null {
  if (typeof v !== 'string') return null;
  const m = DATE_ONLY_RE.exec(v.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    !Number.isFinite(check.getTime())
    || check.getUTCFullYear() !== year
    || check.getUTCMonth() + 1 !== month
    || check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function isDateOnlyString(v: unknown): v is string {
  return typeof v === 'string' && DATE_ONLY_RE.test(v.trim());
}

function resolveFilterTimeZone(tz?: string): string {
  const trimmed = tz?.trim();
  return trimmed && isValidTimezone(trimmed) ? trimmed : DEFAULT_TIMEZONE;
}

function dateOnlyBounds(field: string, raw: string, timeZone: string): { start: string; end: string } {
  const p = parseDateOnly(raw);
  if (!p) bad(`Поле «${field}» — дата, а получено «${raw}»`);
  try {
    const start = zonedDateStart(timeZone, p.year, p.month, p.day).toISOString();
    const next = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
    const end = zonedDateStart(
      timeZone,
      next.getUTCFullYear(),
      next.getUTCMonth() + 1,
      next.getUTCDate(),
    ).toISOString();
    return { start, end };
  } catch {
    bad(`Поле «${field}» — дата, а получено «${raw}»`);
  }
}

function fieldTypeOf(opts: CompileFilterOptions | undefined, dataKey: string | undefined): string | undefined {
  if (!dataKey || !opts?.fieldTypes) return undefined;
  if (opts.fieldTypes instanceof Map) return opts.fieldTypes.get(dataKey);
  const rec = opts.fieldTypes as Readonly<Record<string, string>>;
  return Object.prototype.hasOwnProperty.call(rec, dataKey) ? rec[dataKey] : undefined;
}

function finiteNumberOf(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Похоже ли значение на дату, которую поймёт Postgres. */
function looksLikeDate(v: unknown): boolean {
  if (v instanceof Date) return !Number.isNaN(v.getTime());
  if (typeof v !== 'string' || !v.trim()) return false;
  if (DATE_ONLY_RE.test(v.trim())) return parseDateOnly(v) !== null;
  return !Number.isNaN(new Date(v).getTime());
}

/** Проверить значение по типу колонки. Молча ничего не переписываем. */
function checkValue(field: string, value: unknown): void {
  const kind = COLUMN_KIND[field];
  if (!kind || value == null) return;
  if (kind === 'date' && !looksLikeDate(value)) {
    bad(`Поле «${field}» — дата, а получено «${String(value)}»`);
  }
  if (kind === 'number') {
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) bad(`Поле «${field}» — число, а получено «${String(value)}»`);
      return;
    }
    if (typeof value !== 'string') {
      bad(`Поле «${field}» — число, а получено «${String(value)}»`);
    }
    const trimmed = value.trim();
    if (!trimmed || !Number.isFinite(Number(trimmed))) {
      bad(`Поле «${field}» — число, а получено «${String(value)}»`);
    }
  }
}

function bad(message: string): never {
  throw Object.assign(new Error(message), { status: 400 });
}

interface Field {
  expr: string;           // SQL-выражение для текстовых/native-сравнений
  numericExpr: string;    // SQL-выражение для числовых сравнений (с приведением для data.*)
  timestampExpr?: string; // безопасное приведение data.* к timestamptz (для полей типа datetime)
  jsonExpr?: string;      // r.data->'key' для data.* (JSONB-массивы и проверка пустоты)
  dataKey?: string;       // ключ поля для data.<key>
  isData: boolean;
}

/** Разрешить имя поля в безопасное SQL-выражение (whitelist либо data.<safe_key>). */
function resolveField(field: unknown): Field {
  if (typeof field !== 'string' || !field) bad('Поле фильтра не задано');
  const col = COLUMN_MAP[field as string];
  if (col) {
    // top-level колонки уже типизированы — числовые сравнения по той же колонке.
    return { expr: col, numericExpr: col, isData: false };
  }
  if ((field as string).startsWith('data.')) {
    const key = (field as string).slice(5);
    if (!/^[a-zA-Z0-9_]+$/.test(key)) bad(`Недопустимый ключ data-поля: ${key}`);
    // Ключ прошёл валидацию identifier-safe → безопасно встраивать в ->>'key' / ->'key'.
    // numericExpr / timestampExpr с БЕЗОПАСНЫМ приведением: невалидные значения в JSONB → NULL
    // (а не ошибка 22P02/22007 на всей выборке).
    const text = `r.data->>'${key}'`;
    const jsonExpr = `r.data->'${key}'`;
    const numericExpr = `CASE WHEN ${text} ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (${text})::numeric END`;
    const timestampExpr = `CASE WHEN ${text} ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])([T ][0-9]{2}:[0-9]{2}(:[0-9]{2}(\\.[0-9]+)?)?(Z|[+-][0-9]{2}(:?[0-9]{2})?)?)?$' THEN (${text})::timestamptz END`;
    return { expr: text, numericExpr, timestampExpr, jsonExpr, dataKey: key, isData: true };
  }
  bad(`Неизвестное поле фильтра: ${field}`);
}

/** Выбрать выражение под оператор: числовые сравнения по числовому значению — с приведением. */
function exprFor(f: Field, op: FilterOp, value: unknown): string {
  const numericish = (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte');
  if (f.isData && numericish && typeof value === 'number') return f.numericExpr;
  return f.expr;
}

interface Compiled { sql: string; }

/**
 * Спец-поле `assignee`/`assigneeId` — фильтр по исполнителю (не колонка records, а
 * связь record_assignees), поэтому EXISTS-подзапрос, а не сравнение колонки.
 *   eq <userId>   → назначен этот исполнитель;      ne → НЕ назначен;
 *   in [userIds]  → назначен любой из;
 *   is_null       → без исполнителя;                not_null → есть исполнитель.
 * Значения (userId) всегда параметризованы → инъекция невозможна.
 */
function compileAssignee(item: FilterItem, params: unknown[]): string {
  const op = item.op;
  // Только исполнители: участники и наблюдатели — не «исполнитель». Иначе
  // операторы линии, добавленные к обращению участниками, делали бы его
  // «назначенным», и очередь (без исполнителя) была бы пуста.
  const base = "SELECT 1 FROM record_assignees ra WHERE ra.record_id = r.id AND ra.role = 'assignee'";
  if (op === 'is_null') return `NOT EXISTS (${base})`;
  if (op === 'not_null') return `EXISTS (${base})`;
  if (op === 'in') {
    if (!Array.isArray(item.value) || item.value.length === 0) bad('Оператор in требует непустой массив value');
    if (item.value.length > MAX_IN) bad(`Слишком большой массив in (>${MAX_IN})`);
    params.push(item.value.map((v) => Number(v)));
    return `EXISTS (${base} AND ra.user_id = ANY($${params.length}))`;
  }
  if (op === 'eq' || op === 'ne') {
    if (item.value === undefined) bad(`Оператор ${op} требует value`);
    params.push(Number(item.value));
    const exists = `EXISTS (${base} AND ra.user_id = $${params.length})`;
    return op === 'eq' ? exists : `NOT ${exists}`;
  }
  bad(`Оператор ${op} не поддерживается для assignee`);
}

/** Спец-поле `clientWaiting`: not_null — клиент ждёт ответа, is_null — нет (helpdesk/waiting.ts). */
function compileClientWaiting(op: FilterOp): string {
  if (op === 'not_null') return CLIENT_WAITING_EXISTS;
  if (op === 'is_null') return `NOT ${CLIENT_WAITING_EXISTS}`;
  bad(`Оператор ${op} не поддерживается для clientWaiting`);
}

/**
 * Спец-поле `lifeState`: eq 'open' — пресет «Активные» («Действуют» у
 * договоров), eq 'done' — «Архив». Правило то же, что у списка в браузере, но
 * считается по всей базе (record-open.ts, жучок №133). Значение — только из
 * перечня, в SQL оно не попадает.
 */
function compileLifeState(item: FilterItem): string {
  if (item.op !== 'eq') bad(`Оператор ${item.op} не поддерживается для lifeState`);
  if (item.value === 'open') return LISTED_OPEN_SQL;
  if (item.value === 'done') return `NOT ${LISTED_OPEN_SQL}`;
  bad(`lifeState: ожидается 'open' или 'done', получено «${String(item.value)}»`);
}

function compileItem(item: FilterItem, params: unknown[], opts?: CompileFilterOptions): string {
  const op = item.op;
  if (!VALID_OPS.has(op)) bad(`Неизвестный оператор фильтра: ${op}`);
  if (item.field === 'clientWaiting') return compileClientWaiting(op);
  if (item.field === 'lifeState') return compileLifeState(item);
  // Спец-поле исполнителя обрабатывается подзапросом (не колонка).
  if (item.field === 'assignee' || item.field === 'assigneeId') return compileAssignee(item, params);
  const f = resolveField(item.field);
  const dataType = fieldTypeOf(opts, f.dataKey);
  const isMultilist = f.isData && dataType === 'multilist';
  const isNumericData = f.isData && (dataType === 'number' || dataType === 'money');
  const isDateColumn = !f.isData && COLUMN_KIND[item.field] === 'date';
  const isDatetimeData = f.isData && dataType === 'datetime' && Boolean(f.timestampExpr);
  const isTemporalField = isDateColumn || isDatetimeData;
  const temporalExpr = isDatetimeData ? f.timestampExpr! : f.expr;
  const tz = resolveFilterTimeZone(opts?.timeZone);

  if (op === 'is_null') {
    if (f.isData && f.jsonExpr) {
      return `(COALESCE(TRIM(${f.expr}), '') = '' OR COALESCE(${f.jsonExpr} = '[]'::jsonb, FALSE))`;
    }
    if (COLUMN_KIND[item.field] === 'text') {
      return `COALESCE(TRIM(${f.expr}), '') = ''`;
    }
    return `${f.expr} IS NULL`;
  }
  if (op === 'not_null') {
    if (f.isData && f.jsonExpr) {
      return `(COALESCE(TRIM(${f.expr}), '') <> '' AND COALESCE(${f.jsonExpr} <> '[]'::jsonb, FALSE))`;
    }
    if (COLUMN_KIND[item.field] === 'text') {
      return `COALESCE(TRIM(${f.expr}), '') <> ''`;
    }
    return `${f.expr} IS NOT NULL`;
  }

  if (op === 'in') {
    if (!Array.isArray(item.value) || item.value.length === 0) bad('Оператор in требует непустой массив value');
    if (item.value.length > MAX_IN) bad(`Слишком большой массив in (>${MAX_IN})`);
    if (!f.isData) for (const v of item.value) checkValue(item.field, v);
    if (isDatetimeData) {
      for (const v of item.value) {
        if (!looksLikeDate(v)) bad(`Поле «${item.field}» — дата, а получено «${String(v)}»`);
      }
    }
    if (isMultilist && f.jsonExpr) {
      params.push(item.value.map((v) => String(v)));
      const p = params.length;
      return `CASE WHEN jsonb_typeof(${f.jsonExpr}) = 'array' THEN jsonb_exists_any(${f.jsonExpr}, $${p}::text[]) ELSE ${f.expr} = ANY($${p}::text[]) END`;
    }
    if (isTemporalField && item.value.some(isDateOnlyString)) {
      const clauses = item.value.map((v) => {
        if (isDateOnlyString(v)) {
          const { start, end } = dateOnlyBounds(item.field, v, tz);
          params.push(start); const a = params.length;
          params.push(end); const b = params.length;
          return `(${temporalExpr} >= $${a} AND ${temporalExpr} < $${b})`;
        }
        params.push(v);
        return `${temporalExpr} = $${params.length}`;
      });
      return clauses.length === 1 ? clauses[0]! : `(${clauses.join(' OR ')})`;
    }
    if (isDatetimeData) {
      params.push(item.value);
      return `${temporalExpr} = ANY($${params.length}::timestamptz[])`;
    }
    // data.* всегда text → массив приводим к строкам (иначе text = ANY(int[]) ошибка).
    params.push(f.isData ? item.value.map((v) => String(v)) : item.value);
    return `${f.expr} = ANY($${params.length})`;
  }
  if (op === 'between') {
    if (!Array.isArray(item.value) || item.value.length !== 2 || item.value[0] == null || item.value[1] == null) {
      bad('Оператор between требует массив [from, to]');
    }
    if (isMultilist) bad(t('Оператор {op} не поддерживается для набора значений', { op }));
    if (!f.isData) { checkValue(item.field, item.value[0]); checkValue(item.field, item.value[1]); }
    if (isDatetimeData) {
      if (!looksLikeDate(item.value[0])) bad(`Поле «${item.field}» — дата, а получено «${String(item.value[0])}»`);
      if (!looksLikeDate(item.value[1])) bad(`Поле «${item.field}» — дата, а получено «${String(item.value[1])}»`);
    }
    if (isTemporalField && (isDateOnlyString(item.value[0]) || isDateOnlyString(item.value[1]))) {
      const fromDateOnly = isDateOnlyString(item.value[0]);
      const toDateOnly = isDateOnlyString(item.value[1]);
      const fromVal = fromDateOnly ? dateOnlyBounds(item.field, item.value[0], tz).start : item.value[0];
      const toVal = toDateOnly ? dateOnlyBounds(item.field, item.value[1], tz).end : item.value[1];
      params.push(fromVal); const a = params.length;
      params.push(toVal); const b = params.length;
      const upperOp = toDateOnly ? '<' : '<=';
      return `(${temporalExpr} >= $${a} AND ${temporalExpr} ${upperOp} $${b})`;
    }
    if (isDatetimeData) {
      params.push(item.value[0]); const a = params.length;
      params.push(item.value[1]); const b = params.length;
      return `${temporalExpr} BETWEEN $${a} AND $${b}`;
    }
    if (f.isData) {
      const bothNumbers = typeof item.value[0] === 'number' && Number.isFinite(item.value[0])
        && typeof item.value[1] === 'number' && Number.isFinite(item.value[1]);
      const coerced0 = isNumericData ? finiteNumberOf(item.value[0]) : null;
      const coerced1 = isNumericData ? finiteNumberOf(item.value[1]) : null;
      if (bothNumbers || (coerced0 != null && coerced1 != null)) {
        params.push(bothNumbers ? item.value[0] : coerced0); const a = params.length;
        params.push(bothNumbers ? item.value[1] : coerced1); const b = params.length;
        return `${f.numericExpr} BETWEEN $${a} AND $${b}`;
      }
      params.push(String(item.value[0])); const a = params.length;
      params.push(String(item.value[1])); const b = params.length;
      return `${f.expr} BETWEEN $${a} AND $${b}`;
    }
    const expr = exprFor(f, 'gte', item.value[0]);
    params.push(item.value[0]); const a = params.length;
    params.push(item.value[1]); const b = params.length;
    return `${expr} BETWEEN $${a} AND $${b}`;
  }
  if (op === 'contains' || op === 'startswith') {
    let raw: string;
    if (typeof item.value === 'string') {
      raw = item.value;
    } else if (typeof item.value === 'number' && Number.isFinite(item.value)) {
      raw = String(item.value);
    } else {
      bad(`Оператор ${op} требует строковое value`);
    }
    // % и _ из ввода — буквальные символы: поиск «%» в списке находил всё (жучок №186).
    const pattern = op === 'contains' ? containsPattern(raw) : prefixPattern(raw);
    params.push(pattern);
    if (isMultilist && f.jsonExpr) {
      const p = params.length;
      return `CASE WHEN jsonb_typeof(${f.jsonExpr}) = 'array' THEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(${f.jsonExpr}) AS elem WHERE elem ILIKE $${p}) ELSE ${f.expr} ILIKE $${p} END`;
    }
    const textExpr = f.isData || COLUMN_KIND[item.field] === 'text' ? f.expr : `${f.expr}::text`;
    return `${textExpr} ILIKE $${params.length}`;
  }
  // eq/ne/gt/gte/lt/lte
  if (item.value === undefined) bad(`Оператор ${op} требует value`);
  if (!f.isData) checkValue(item.field, item.value);
  if (isMultilist && f.jsonExpr) {
    if (op === 'eq' || op === 'ne') {
      params.push(String(item.value));
      const p = params.length;
      const containsExpr = `${f.jsonExpr} @> to_jsonb(ARRAY[$${p}::text])`;
      return op === 'eq'
        ? `CASE WHEN jsonb_typeof(${f.jsonExpr}) = 'array' THEN ${containsExpr} ELSE ${f.expr} = $${p} END`
        : `CASE WHEN jsonb_typeof(${f.jsonExpr}) = 'array' THEN NOT (${containsExpr}) ELSE ${f.expr} <> $${p} END`;
    }
    bad(t('Оператор {op} не поддерживается для набора значений', { op }));
  }
  if (isDatetimeData && !looksLikeDate(item.value)) {
    bad(`Поле «${item.field}» — дата, а получено «${String(item.value)}»`);
  }
  if (isTemporalField && isDateOnlyString(item.value)) {
    const { start, end } = dateOnlyBounds(item.field, item.value, tz);
    if (op === 'eq') {
      params.push(start); const a = params.length;
      params.push(end); const b = params.length;
      return `(${temporalExpr} >= $${a} AND ${temporalExpr} < $${b})`;
    }
    if (op === 'ne') {
      params.push(start); const a = params.length;
      params.push(end); const b = params.length;
      return `(${temporalExpr} < $${a} OR ${temporalExpr} >= $${b})`;
    }
    if (op === 'gte') { params.push(start); return `${temporalExpr} >= $${params.length}`; }
    if (op === 'lt') { params.push(start); return `${temporalExpr} < $${params.length}`; }
    if (op === 'lte') { params.push(end); return `${temporalExpr} < $${params.length}`; }
    if (op === 'gt') { params.push(end); return `${temporalExpr} >= $${params.length}`; }
  }
  if (isDatetimeData) {
    params.push(item.value);
    return `${temporalExpr} ${SQL_CMP[op]} $${params.length}`;
  }
  // data.* — text-колонка: для eq/ne приводим значение к строке (text=text);
  // для числовых сравнений expr уже numericExpr и значение-число биндится как numeric.
  const numericish = (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte');
  const numericVal = f.isData && numericish && isNumericData ? finiteNumberOf(item.value) : null;
  const effectiveVal = numericVal != null ? numericVal : item.value;
  const expr = exprFor(f, op, effectiveVal);
  const value = (f.isData && (!numericish || typeof effectiveVal !== 'number')) ? String(effectiveVal) : effectiveVal;
  params.push(value);
  return `${expr} ${SQL_CMP[op]} $${params.length}`;
}

function isGroup(node: FilterItem | FilterGroup): node is FilterGroup {
  return typeof (node as FilterGroup).logic === 'string' && Array.isArray((node as FilterGroup).items);
}

function compileGroup(
  group: FilterGroup,
  params: unknown[],
  depth: number,
  counter: { n: number },
  opts?: CompileFilterOptions,
): string {
  if (depth > MAX_DEPTH) bad('Слишком глубокая вложенность фильтра');
  // Неизвестная связка — ошибка: 'XOR' молча превращался в 'AND', и фильтр
  // считал не то, о чём просили.
  if (group.logic !== 'AND' && group.logic !== 'OR') {
    bad(`Неизвестная связка условий: ${String(group.logic)}. Допустимы AND и OR`);
  }
  const logic = group.logic;
  if (!Array.isArray(group.items) || group.items.length === 0) return 'TRUE';
  const parts: string[] = [];
  for (const node of group.items) {
    if (++counter.n > MAX_ITEMS) bad(`Слишком много условий фильтра (>${MAX_ITEMS})`);
    parts.push(isGroup(node) ? `(${compileGroup(node, params, depth + 1, counter, opts)})` : compileItem(node, params, opts));
  }
  return parts.join(` ${logic} `);
}

/**
 * Скомпилировать фильтр в SQL-фрагмент и дописать значения в params.
 * Возвращает sql (без ведущего AND) либо 'TRUE' для пустого фильтра.
 * params уже содержит ранее добавленные плейсхолдеры — нумерация продолжается ($params.length+1...).
 */
export function compileFilter(filter: unknown, params: unknown[], opts?: CompileFilterOptions): Compiled {
  if (filter == null) return { sql: 'TRUE' };
  if (typeof filter !== 'object') bad('Фильтр должен быть объектом {logic, items}');
  const group = filter as FilterGroup;
  if (!Array.isArray(group.items)) bad('Фильтр должен содержать items[]');
  return { sql: compileGroup(group, params, 1, { n: 0 }, opts) };
}

// Проверяем права и строим SQL по одной и той же исходной пятёрке.
// Отбрасывание скрытого поля не должно добавлять непроверенный критерий.
const MAX_SORT_FIELDS = 5;
export interface SortSpec { field: string; dir?: 'asc' | 'desc'; }

/** Безопасное ORDER BY из whitelist-полей. Пустой/невалидный → дефолт r.id DESC. */
export function compileSort(sort: unknown): string {
  if (!Array.isArray(sort) || sort.length === 0) return 'r.id DESC';
  const parts: string[] = [];
  for (const s of sort.slice(0, MAX_SORT_FIELDS)) {
    const spec = s as SortSpec;
    const dir = spec?.dir === 'asc' ? 'ASC' : 'DESC';
    // Общая очередь обращений. Исторический срок закрытого обращения
    // не должен вытеснить живую просрочку за границу первой страницы.
    if (spec?.field === 'ticketResponseDue') {
      parts.push(`CASE WHEN s.key IN ('resolved','closed') THEN NULL ELSE r.sla_deadline_at END ${dir} NULLS LAST`);
      continue;
    }
    const f = resolveField(spec?.field);
    /*
     * Пустое значение — в конец, в обе стороны.
     *
     * Сортировка по названию поднимала наверх записи без названия: сначала
     * десяток пустых строк, и только потом список. Формально это «меньшее»
     * значение, а на экране — мусор впереди работы. NULLIF приравнивает пустую
     * строку к отсутствию, NULLS LAST убирает её вниз при любом направлении.
     *
     * Приём текстовый: типизированные числовые и date-колонки приводить к text
     * нельзя — '10' < '9', и id/проект/срок сортировались лексикографически.
     * У них пустой строки не бывает, достаточно NULLS LAST.
     */
    const kind = COLUMN_KIND[spec?.field as string];
    parts.push(kind === 'number' || kind === 'date'
      ? `${f.expr} ${dir} NULLS LAST`
      : `NULLIF(${f.expr}::text, '') ${dir} NULLS LAST`);
  }
  // Тай-брейк по id для стабильной пагинации.
  parts.push('r.id DESC');
  return parts.join(', ');
}

/** Ключ data-поля из имени поля фильтра/сортировки («data.interest» → «interest»). */
function dataKeyOf(field: unknown): string | null {
  if (typeof field !== 'string') return null;
  if (field.startsWith('data.')) return field.slice(5);
  if (field === 'supportLine') return 'support_line';
  if (field === 'channel') return 'channel';
  return null;
}

/**
 * Ключи data-полей, на которые ссылается фильтр, — для проверки прав на поля
 * (жучок №236): условие «Интерес = X» по скрытому полю подбирает его значение
 * по числу найденных записей не хуже, чем сама колонка. Чистая функция; форму
 * целиком проверяет compileFilter. Если обойти дерево целиком нельзя,
 * частичный список для решения о доступе использовать нельзя.
 */
export function filterDataKeys(filter: unknown): string[] {
  const out = new Set<string>();
  const walk = (node: unknown, depth: number): void => {
    if (!node || typeof node !== 'object') return;
    const n = node as { field?: unknown; items?: unknown };
    // У сохранённого условия могут одновременно присутствовать field и items.
    const key = dataKeyOf(n.field);
    if (key) out.add(key);
    if (Array.isArray(n.items)) {
      if (depth >= MAX_DEPTH) bad('Слишком глубокая вложенность фильтра');
      for (const child of n.items) walk(child, depth + 1);
    }
  };
  walk(filter, 0);
  return [...out];
}

/** Есть ли в дереве фильтра календарная дата YYYY-MM-DD (для ленивого чтения часового пояса). */
export function filterHasDateOnly(filter: unknown): boolean {
  const walk = (node: unknown, depth: number): boolean => {
    if (!node || typeof node !== 'object' || depth > MAX_DEPTH) return false;
    const n = node as { value?: unknown; items?: unknown };
    if (isDateOnlyString(n.value)) return true;
    if (Array.isArray(n.value) && n.value.some(isDateOnlyString)) return true;
    if (Array.isArray(n.items)) {
      return n.items.some((child) => walk(child, depth + 1));
    }
    return false;
  };
  return walk(filter, 0);
}

/** Ключи data-полей в сортировке (те же 5 первых, что берёт compileSort). */
export function sortDataKeys(sort: unknown): string[] {
  if (!Array.isArray(sort)) return [];
  const out = new Set<string>();
  for (const s of sort.slice(0, MAX_SORT_FIELDS)) {
    const key = dataKeyOf((s as SortSpec | null)?.field);
    if (key) out.add(key);
  }
  return [...out];
}

/** Сортировка без условий по скрытым полям (порядок значений — тоже значение). */
export function withoutHiddenSort(sort: unknown, hidden: ReadonlySet<string>): unknown {
  if (!Array.isArray(sort) || hidden.size === 0) return sort;
  return sort.slice(0, MAX_SORT_FIELDS).filter((s) => {
    const key = dataKeyOf((s as SortSpec | null)?.field);
    return !(key && hidden.has(key));
  });
}
