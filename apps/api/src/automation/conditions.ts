// Чистый предикат условий автоматизации (без обращений к БД).
// Общий модуль для workflows, legacy scenarios и условий показа кнопок (record-buttons.ts).

/** Поддерживаемые операторы сравнения в условиях автоматизации. */
export type ConditionOp =
  | 'eq'
  | 'neq'
  | 'contains'
  | 'empty'
  | 'notEmpty'
  | 'gt'
  | 'lt';

/** Одно условие: поле, оператор и (опционально) эталонное значение. */
export interface ConditionItem {
  field: string; // 'status' | 'title' | 'data.<key>'
  op: ConditionOp;
  value?: unknown;
}

/** Блок условий автоматизации: набор пунктов, объединённых логикой AND/OR. */
export interface Conditions {
  logic: 'AND' | 'OR';
  items: ConditionItem[];
}

/** Снимок записи, по которому проверяются условия. */
export interface RecordContext {
  status: string | null;
  title: string;
  data: Record<string, unknown>;
}

/**
 * Разрешает ссылку на поле условия в конкретное значение контекста.
 * 'status' -> ctx.status, 'title' -> ctx.title, 'data.X' -> ctx.data['X'].
 * Неизвестные поля дают undefined (трактуется как пустое значение).
 */
function resolveField(field: string, ctx: RecordContext): unknown {
  if (field === 'status') return ctx.status;
  if (field === 'title') return ctx.title;
  if (field.startsWith('data.')) {
    const key = field.slice('data.'.length);
    if (key === '') return undefined;
    return ctx.data[key];
  }
  return undefined;
}

/** Значение считается «пустым», если оно null/undefined, пустая строка или пустой массив. */
function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value === '';
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/** Приводит произвольное значение к числу для операторов gt/lt; NaN если не число. */
function toNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  if (typeof value === 'boolean') return value ? 1 : 0;
  return Number.NaN;
}

/** Проверяет одно условие против контекста записи. */
function evaluateItem(item: ConditionItem, ctx: RecordContext): boolean {
  const actual = resolveField(item.field, ctx);
  const expected = item.value;

  switch (item.op) {
    case 'eq':
      return actual === expected;
    case 'neq':
      return actual !== expected;
    case 'empty':
      return isEmpty(actual);
    case 'notEmpty':
      return !isEmpty(actual);
    case 'contains': {
      if (Array.isArray(actual)) return actual.includes(expected);
      if (actual === null || actual === undefined) return false;
      return String(actual).includes(String(expected));
    }
    case 'gt': {
      const a = toNumber(actual);
      const b = toNumber(expected);
      if (Number.isNaN(a) || Number.isNaN(b)) return false;
      return a > b;
    }
    case 'lt': {
      const a = toNumber(actual);
      const b = toNumber(expected);
      if (Number.isNaN(a) || Number.isNaN(b)) return false;
      return a < b;
    }
    default:
      return false;
  }
}

/**
 * Проверяет блок условий автоматизации против контекста записи.
 * Пустой набор пунктов всегда истинен (правило без условий срабатывает).
 * AND — все пункты истинны; OR — хотя бы один.
 */
export function evaluateConditions(conditions: Conditions, ctx: RecordContext): boolean {
  const items = conditions.items ?? [];
  if (items.length === 0) return true;

  if (conditions.logic === 'OR') {
    return items.some((item) => evaluateItem(item, ctx));
  }
  // По умолчанию (включая 'AND') — все условия должны выполниться.
  return items.every((item) => evaluateItem(item, ctx));
}
