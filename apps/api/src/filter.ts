// Filter DSL → параметризованный SQL WHERE для поиска записей (POST /records/search).
// Структурный (JSON) фильтр вместо строкового языка: безопаснее (нет парсинга
// произвольных выражений). Поля — строго из whitelist (top-level колонки records
// или data.<key> с identifier-safe ключом), значения ВСЕГДА параметризованы →
// SQL-инъекция невозможна. Группы можно вкладывать (AND/OR), глубина/размер ограничены.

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

/** Похоже ли значение на дату, которую поймёт Postgres. */
function looksLikeDate(v: unknown): boolean {
  if (v instanceof Date) return !Number.isNaN(v.getTime());
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v !== 'string' || !v.trim()) return false;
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
    const n = typeof value === 'number' ? value : Number(String(value).trim());
    if (!Number.isFinite(n)) bad(`Поле «${field}» — число, а получено «${String(value)}»`);
  }
}

function bad(message: string): never {
  throw Object.assign(new Error(message), { status: 400 });
}

interface Field {
  expr: string;       // SQL-выражение для текстовых/native-сравнений
  numericExpr: string; // SQL-выражение для числовых сравнений (с приведением для data.*)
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
    // Ключ прошёл валидацию identifier-safe → безопасно встраивать в ->>'key'.
    // numericExpr с БЕЗОПАСНЫМ приведением: нечисловые значения в JSONB → NULL
    // (а не ошибка 22P02 на всей выборке). Тот же приём, что в getFunnel.
    const text = `r.data->>'${key}'`;
    const numericExpr = `CASE WHEN ${text} ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (${text})::numeric END`;
    return { expr: text, numericExpr, isData: true };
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

function compileItem(item: FilterItem, params: unknown[]): string {
  const op = item.op;
  if (!VALID_OPS.has(op)) bad(`Неизвестный оператор фильтра: ${op}`);
  if (item.field === 'clientWaiting') return compileClientWaiting(op);
  if (item.field === 'lifeState') return compileLifeState(item);
  // Спец-поле исполнителя обрабатывается подзапросом (не колонка).
  if (item.field === 'assignee' || item.field === 'assigneeId') return compileAssignee(item, params);
  const f = resolveField(item.field);

  if (op === 'is_null') return `${f.expr} IS NULL`;
  if (op === 'not_null') return `${f.expr} IS NOT NULL`;

  if (op === 'in') {
    if (!Array.isArray(item.value) || item.value.length === 0) bad('Оператор in требует непустой массив value');
    if (item.value.length > MAX_IN) bad(`Слишком большой массив in (>${MAX_IN})`);
    if (!f.isData) for (const v of item.value) checkValue(item.field, v);
    // data.* всегда text → массив приводим к строкам (иначе text = ANY(int[]) ошибка).
    params.push(f.isData ? item.value.map((v) => String(v)) : item.value);
    return `${f.expr} = ANY($${params.length})`;
  }
  if (op === 'between') {
    if (!Array.isArray(item.value) || item.value.length !== 2) bad('Оператор between требует массив [from, to]');
    if (!f.isData) { checkValue(item.field, item.value[0]); checkValue(item.field, item.value[1]); }
    const expr = exprFor(f, 'gte', item.value[0]);
    params.push(item.value[0]); const a = params.length;
    params.push(item.value[1]); const b = params.length;
    return `${expr} BETWEEN $${a} AND $${b}`;
  }
  if (op === 'contains' || op === 'startswith') {
    if (typeof item.value !== 'string') bad(`Оператор ${op} требует строковое value`);
    // % и _ из ввода — буквальные символы: поиск «%» в списке находил всё (жучок №186).
    const pattern = op === 'contains' ? containsPattern(item.value) : prefixPattern(item.value);
    params.push(pattern);
    return `${f.expr} ILIKE $${params.length}`;
  }
  // eq/ne/gt/gte/lt/lte
  if (item.value === undefined) bad(`Оператор ${op} требует value`);
  if (!f.isData) checkValue(item.field, item.value);
  const expr = exprFor(f, op, item.value);
  // data.* — text-колонка: для eq/ne приводим значение к строке (text=text);
  // для числовых сравнений expr уже numericExpr и значение-число биндится как numeric.
  const numericish = (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte');
  const value = (f.isData && !numericish) ? String(item.value) : item.value;
  params.push(value);
  return `${expr} ${SQL_CMP[op]} $${params.length}`;
}

function isGroup(node: FilterItem | FilterGroup): node is FilterGroup {
  return typeof (node as FilterGroup).logic === 'string' && Array.isArray((node as FilterGroup).items);
}

function compileGroup(group: FilterGroup, params: unknown[], depth: number, counter: { n: number }): string {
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
    parts.push(isGroup(node) ? `(${compileGroup(node, params, depth + 1, counter)})` : compileItem(node, params));
  }
  return parts.join(` ${logic} `);
}

/**
 * Скомпилировать фильтр в SQL-фрагмент и дописать значения в params.
 * Возвращает sql (без ведущего AND) либо 'TRUE' для пустого фильтра.
 * params уже содержит ранее добавленные плейсхолдеры — нумерация продолжается ($params.length+1...).
 */
export function compileFilter(filter: unknown, params: unknown[]): Compiled {
  if (filter == null) return { sql: 'TRUE' };
  if (typeof filter !== 'object') bad('Фильтр должен быть объектом {logic, items}');
  const group = filter as FilterGroup;
  if (!Array.isArray(group.items)) bad('Фильтр должен содержать items[]');
  return { sql: compileGroup(group, params, 1, { n: 0 }) };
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
