// Встроенные функции языка формул. Чистые функции над FormulaValue.
//
// БЕЗОПАСНОСТЬ: реестр — заранее перечисленный whitelist по имени (uppercase).
// Никаких динамических вызовов методов рантайма. Неизвестная функция → null.
//
// Соглашения:
//   • нечисловой/непригодный результат арифметики → null;
//   • строковые/датовые операции возвращают null при невалидном вводе.

import { DEFAULT_TIMEZONE, isValidTimezone, zonedParts } from '../timezone.js';
import { MAX_FORMULA_STRING_LEN, type FormulaEvalOptions, type FormulaValue } from './types.js';

/** Сигнатура встроенной функции: получает уже вычисленные аргументы и контекст. */
export type FormulaFn = (args: readonly FormulaValue[], context?: FormulaEvalOptions) => FormulaValue;

// ─── Вспомогательные приведения ──────────────────────────────────────────────

/** Приводит значение к числу или null (без Infinity/NaN наружу). */
export function toNumberOrNull(value: FormulaValue): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

/** Истинность значения по правилам формул (для IF/AND/OR/NOT). */
export function truthy(value: FormulaValue): boolean {
  if (value === null) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0 && Number.isFinite(value);
  if (typeof value === 'string') return value.length > 0;
  return false;
}

/** Строковое представление для CONCAT и строкового «+». */
export function toStringValue(value: FormulaValue): string {
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}

/** Парсит ISO-строку/дату в timestamp (мс) или null. */
function toTimestamp(value: FormulaValue): number | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

const MS_PER_DAY = 86_400_000;

function resolveFormulaTimeZone(timeZone: string | undefined): string {
  const trimmed = timeZone?.trim();
  if (trimmed && isValidTimezone(trimmed)) return trimmed;
  return DEFAULT_TIMEZONE;
}

/** Календарная дата «сегодня» (YYYY-MM-DD) в заданном поясе (по умолчанию UTC). */
function todayInTimeZone(now: Date, timeZone: string | undefined): string {
  const p = zonedParts(now, resolveFormulaTimeZone(timeZone));
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

// ─── Реализации функций ──────────────────────────────────────────────────────

function fnNumericReduce(
  args: readonly FormulaValue[],
  reduce: (acc: number, value: number) => number
): FormulaValue {
  const nums: number[] = [];
  for (const arg of args) {
    const num = toNumberOrNull(arg);
    if (num === null) return null;
    nums.push(num);
  }
  if (nums.length === 0) return null;
  return nums.reduce(reduce);
}

function fnRound(args: readonly FormulaValue[]): FormulaValue {
  const x = toNumberOrNull(args[0] ?? null);
  if (x === null) return null;
  const digitsRaw = args.length > 1 ? toNumberOrNull(args[1] ?? null) : 0;
  const digits = digitsRaw === null ? 0 : Math.trunc(digitsRaw);
  const factor = 10 ** digits;
  const result = Math.round(x * factor) / factor;
  return Number.isFinite(result) ? result : null;
}

function fnDaysBetween(args: readonly FormulaValue[]): FormulaValue {
  const a = toTimestamp(args[0] ?? null);
  const b = toTimestamp(args[1] ?? null);
  if (a === null || b === null) return null;
  return Math.round((b - a) / MS_PER_DAY);
}

// ─── Реестр (whitelist) ──────────────────────────────────────────────────────

export const FUNCTIONS: Readonly<Record<string, FormulaFn>> = Object.freeze({
  IF: (args) => {
    const cond = truthy(args[0] ?? null);
    return cond ? args[1] ?? null : args[2] ?? null;
  },
  AND: (args) => args.every((a) => truthy(a)),
  OR: (args) => args.some((a) => truthy(a)),
  NOT: (args) => !truthy(args[0] ?? null),
  MIN: (args) => fnNumericReduce(args, (acc, v) => (v < acc ? v : acc)),
  MAX: (args) => fnNumericReduce(args, (acc, v) => (v > acc ? v : acc)),
  ABS: (args) => {
    const x = toNumberOrNull(args[0] ?? null);
    return x === null ? null : Math.abs(x);
  },
  ROUND: fnRound,
  CEIL: (args) => {
    const x = toNumberOrNull(args[0] ?? null);
    return x === null ? null : Math.ceil(x);
  },
  FLOOR: (args) => {
    const x = toNumberOrNull(args[0] ?? null);
    return x === null ? null : Math.floor(x);
  },
  COALESCE: (args) => {
    for (const arg of args) {
      if (arg !== null) return arg;
    }
    return null;
  },
  CONCAT: (args) => {
    const parts: string[] = [];
    let totalLen = 0;
    for (const arg of args) {
      const part = toStringValue(arg);
      totalLen += part.length;
      if (totalLen > MAX_FORMULA_STRING_LEN) return null;
      parts.push(part);
    }
    return parts.join('');
  },
  DAYS_BETWEEN: fnDaysBetween,
  TODAY: (_args, ctx) => todayInTimeZone(ctx?.now ?? new Date(), ctx?.timeZone),
  NOW: (_args, ctx) => (ctx?.now ?? new Date()).toISOString(),

  // ── Математика ──
  SUM: (args) => {
    let sum = 0; let any = false;
    for (const a of args) { const n = toNumberOrNull(a); if (n !== null) { sum += n; any = true; } }
    return any ? sum : null;
  },
  AVG: (args) => {
    let sum = 0; let c = 0;
    for (const a of args) { const n = toNumberOrNull(a); if (n !== null) { sum += n; c += 1; } }
    return c ? sum / c : null;
  },
  POWER: (args) => {
    const b = toNumberOrNull(args[0] ?? null); const e = toNumberOrNull(args[1] ?? null);
    if (b === null || e === null) return null;
    const r = b ** e; return Number.isFinite(r) ? r : null;
  },
  SQRT: (args) => {
    const x = toNumberOrNull(args[0] ?? null);
    return x === null || x < 0 ? null : Math.sqrt(x);
  },
  MOD: (args) => {
    const a = toNumberOrNull(args[0] ?? null); const b = toNumberOrNull(args[1] ?? null);
    return a === null || b === null || b === 0 ? null : a % b;
  },
  SIGN: (args) => {
    const x = toNumberOrNull(args[0] ?? null);
    return x === null ? null : Math.sign(x);
  },

  // ── Строки ──
  UPPER: (args) => toStringValue(args[0] ?? null).toUpperCase(),
  LOWER: (args) => toStringValue(args[0] ?? null).toLowerCase(),
  TRIM: (args) => toStringValue(args[0] ?? null).trim(),
  LEN: (args) => toStringValue(args[0] ?? null).length,
  LEFT: (args) => {
    const s = toStringValue(args[0] ?? null); const n = toNumberOrNull(args[1] ?? null);
    return n === null ? null : s.slice(0, Math.max(0, Math.trunc(n)));
  },
  RIGHT: (args) => {
    const s = toStringValue(args[0] ?? null); const n = toNumberOrNull(args[1] ?? null);
    if (n === null) return null;
    const k = Math.max(0, Math.trunc(n)); return k === 0 ? '' : s.slice(-k);
  },
  MID: (args) => {
    const s = toStringValue(args[0] ?? null);
    const start = toNumberOrNull(args[1] ?? null); const len = toNumberOrNull(args[2] ?? null);
    if (start === null) return null;
    const from = Math.max(0, Math.trunc(start) - 1); // 1-based как в таблицах
    return len === null ? s.slice(from) : s.slice(from, from + Math.max(0, Math.trunc(len)));
  },
  REPLACE: (args) => {
    if (args[0] === null || args[0] === undefined) return null;
    const s = toStringValue(args[0]);
    const search = toStringValue(args[1] ?? null);
    const repl = toStringValue(args[2] ?? null);
    if (search === '') return s.length > MAX_FORMULA_STRING_LEN ? null : s;
    const parts = s.split(search);
    const matches = parts.length - 1;
    // Считаем итоговую длину ДО .join(repl), чтобы вложенные REPLACE не приводили к OOM.
    const resultLen = s.length - matches * search.length + matches * repl.length;
    if (resultLen > MAX_FORMULA_STRING_LEN) return null;
    return parts.join(repl);
  },
  CONTAINS: (args) => toStringValue(args[0] ?? null).includes(toStringValue(args[1] ?? null)),
  ISBLANK: (args) => {
    const v = args[0] ?? null;
    return v === null || (typeof v === 'string' && v.trim() === '');
  },

  // ── Даты ──
  YEAR: (args) => { const t = toTimestamp(args[0] ?? null); return t === null ? null : new Date(t).getUTCFullYear(); },
  MONTH: (args) => { const t = toTimestamp(args[0] ?? null); return t === null ? null : new Date(t).getUTCMonth() + 1; },
  DAY: (args) => { const t = toTimestamp(args[0] ?? null); return t === null ? null : new Date(t).getUTCDate(); },
  ADD_DAYS: (args) => {
    const t = toTimestamp(args[0] ?? null); const n = toNumberOrNull(args[1] ?? null);
    if (t === null || n === null) return null;
    return new Date(t + Math.trunc(n) * MS_PER_DAY).toISOString().slice(0, 10);
  }
});

/** Известна ли функция с таким (uppercase) именем. */
export function isFunction(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(FUNCTIONS, name);
}
