// Приведение результата формулы к типу вывода (output) calc-поля.
//
// Поддерживаемые output: 'number' | 'money' | 'percentage' → число или null;
// 'text' → строка; 'date' → ISO-дата (YYYY-MM-DD) или null; иначе → строка.

import type { FormulaValue } from './types.js';
import { toNumberOrNull, toStringValue } from './functions.js';

const NUMERIC_OUTPUTS = new Set(['number', 'money', 'percentage']);

/**
 * Приводит значение формулы к указанному типу вывода.
 * Неопределённый output → строковое представление (как универсальный fallback).
 */
export function coerceOutput(value: FormulaValue, output: string | undefined): FormulaValue {
  if (output === undefined) return value === null ? null : toStringValue(value);

  if (NUMERIC_OUTPUTS.has(output)) {
    return toNumberOrNull(value);
  }

  if (output === 'text') {
    return value === null ? null : toStringValue(value);
  }

  if (output === 'date') {
    return toIsoDate(value);
  }

  // Неизвестный output: безопасный fallback в строку.
  return value === null ? null : toStringValue(value);
}

/** Приводит значение к ISO-дате (YYYY-MM-DD) или null. */
function toIsoDate(value: FormulaValue): FormulaValue {
  if (value === null) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) return null;
    return new Date(ms).toISOString().slice(0, 10);
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Трактуем число как timestamp (мс).
    return new Date(value).toISOString().slice(0, 10);
  }
  return null;
}
