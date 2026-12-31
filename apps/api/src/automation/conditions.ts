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
    return ctx.data && Object.hasOwn(ctx.data, key) ? ctx.data[key] : undefined;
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

const CANONICAL_DOT_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
const SINGLE_COMMA_RE = /^([+-]?)(\d+),(\d+)$/;
const AMBIGUOUS_EN_THOUSANDS_INT_RE = /^[1-9]\d{0,2}$/;
const SPACE_GROUPED_RE = /^([+-]?)([1-9]\d{0,2}(?:[ \u00a0\u202f\u2009]\d{3})+)(?:[.,](\d+))?$/;

/**
 * Детерминированный, не зависящий от локали разбор числовой строки:
 *  • канонический формат с точкой ("1000", "-12.5", ".5");
 *  • однозначная десятичная запятая ("100,5", "-12,5", "0,125") и пробельная
 *    группировка разрядов ("1 000,25", "1 000.25");
 *  • отклоняет неоднозначные comma-thousands ("1,234", "5,234", "1,234,567",
 *    "1,234.56"), hex, экспоненту, Infinity и NaN, чтобы результат никогда не
 *    зависел от Accept-Language / getLocale().
 */
function parseNumericString(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === '') return null;

  let normalized: string | null = null;
  if (CANONICAL_DOT_RE.test(trimmed)) {
    normalized = trimmed;
  } else {
    const commaMatch = SINGLE_COMMA_RE.exec(trimmed);
    if (commaMatch) {
      const [, sign, intPart, fracPart] = commaMatch;
      if (AMBIGUOUS_EN_THOUSANDS_INT_RE.test(intPart!) && fracPart!.length === 3) {
        return null;
      }
      normalized = `${sign}${intPart}.${fracPart}`;
    } else {
      const spaceMatch = SPACE_GROUPED_RE.exec(trimmed);
      if (spaceMatch) {
        const [, sign, intPart, fracPart] = spaceMatch;
        const digits = intPart!.replace(/[ \u00a0\u202f\u2009]/g, '');
        normalized = fracPart !== undefined ? `${sign}${digits}.${fracPart}` : `${sign}${digits}`;
      }
    }
  }

  if (normalized === null) return null;
  const n = Number(normalized);
  if (!Number.isFinite(n)) return null;
  return n === 0 ? 0 : n;
}

/** Разбирает строковое представление булева значения ("true"/"false"); иначе null. */
function parseBooleanString(value: string): boolean | null {
  const trimmed = value.trim().toLowerCase();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  return null;
}

/**
 * Безопасное сравнение значений для eq/neq/contains (#489):
 *  • сохраняет строгое сравнение для совпадающих типов (строка ↔ строка не
 *    схлопывает "007" и "7", null/undefined/"" не совпадают с 0 или false);
 *  • сопоставляет число ↔ непустую числовую строку и boolean ↔ "true"/"false",
 *    так как конструктор условий во фронтенде сохраняет значения строками.
 */
function valuesEqual(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true;
  if (actual === null || actual === undefined || expected === null || expected === undefined) {
    return false;
  }
  if (typeof actual === 'number' && typeof expected === 'string') {
    if (!Number.isFinite(actual)) return false;
    const parsed = parseNumericString(expected);
    return parsed !== null && actual === parsed;
  }
  if (typeof actual === 'string' && typeof expected === 'number') {
    if (!Number.isFinite(expected)) return false;
    const parsed = parseNumericString(actual);
    return parsed !== null && parsed === expected;
  }
  if (typeof actual === 'boolean' && typeof expected === 'string') {
    const parsed = parseBooleanString(expected);
    return parsed !== null && actual === parsed;
  }
  if (typeof actual === 'string' && typeof expected === 'boolean') {
    const parsed = parseBooleanString(actual);
    return parsed !== null && parsed === expected;
  }
  return false;
}

/** Приводит произвольное значение к числу для операторов gt/lt; NaN если не число. */
function toNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return parseNumericString(value) ?? Number.NaN;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return Number.NaN;
}

/** Проверяет одно условие против контекста записи. */
function evaluateItem(item: ConditionItem, ctx: RecordContext): boolean {
  const actual = resolveField(item.field, ctx);
  const expected = item.value;

  switch (item.op) {
    case 'eq':
      return valuesEqual(actual, expected);
    case 'neq':
      return !valuesEqual(actual, expected);
    case 'empty':
      return isEmpty(actual);
    case 'notEmpty':
      return !isEmpty(actual);
    case 'contains': {
      if (Array.isArray(actual)) return actual.some((el) => valuesEqual(el, expected));
      if (
        actual === null || actual === undefined ||
        expected === null || expected === undefined ||
        typeof actual === 'object' || typeof actual === 'function' || typeof actual === 'symbol' ||
        typeof expected === 'object' || typeof expected === 'function' || typeof expected === 'symbol'
      ) {
        return false;
      }
      if (typeof actual === 'boolean' && typeof expected === 'string' && parseBooleanString(expected) !== null) {
        return valuesEqual(actual, expected);
      }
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
