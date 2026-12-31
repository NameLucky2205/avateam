// Вычисляемые колонки поверх результата отчёта.
//
// Считаются НА КЛИЕНТЕ, поверх уже агрегированных строк: в SQL пользовательские
// выражения не уходят вообще, поэтому модель безопасности отчётов не меняется.
// Движок — тот же, что у вычисляемых полей записи (packages/shared/src/formula):
// собственные токенайзер/парсер/интерпретатор, без eval и new Function.
import {
  DEFAULT_TIMEZONE,
  evaluateFormula,
  extractIdentifiers,
  FormulaError,
  isValidTimezone,
} from '@avateam/shared';
import type { FormulaEvalOptions, FormulaScope } from '@avateam/shared';
import type { ReportPivot, ReportFormulaColumn } from '../api';
import { browserTimeZone } from '../browser-timezone';
import { t } from '@/i18n';

/**
 * Максимум вычисляемых колонок — столько же принимает бэкенд.
 * Потолок продиктован версткой: колонки залипают справа рядом с «Итого»,
 * и более широкая залипающая область закрыла бы собой сами данные.
 */
export const MAX_FORMULA_COLUMNS = 4;

/**
 * Что доступно в выражении. Имена латиницей: движок не пропускает кириллицу
 * в идентификаторах (tokenizer.isIdentStart).
 *
 *   total    — итог строки
 *   grand    — общий итог отчёта
 *   c1…cN    — значения ячеек строки по колонкам
 *   t1…tN    — итоги соответствующих колонок
 */
export function rowScope(
  rowIndex: number, pivot: Readonly<ReportPivot>
): FormulaScope {
  const row = pivot.rows[rowIndex];
  const scope: FormulaScope = {
    total: row?.total ?? null,
    grand: pivot.grandTotal,
  };
  pivot.columns.forEach((col, i) => {
    scope[`c${i + 1}`] = row?.values[i] ?? null;
    scope[`t${i + 1}`] = col.total;
  });
  return scope;
}

/** Подсказка по доступным именам — показывается рядом с полем ввода. */
export function scopeLegend(pivot: Readonly<ReportPivot>): string[] {
  const parts = [t('total — итог строки'), t('grand — общий итог')];
  pivot.columns.forEach((col, i) => {
    parts.push(t('c{v0} — «{v1}», t{v2} — её итог', { v0: i + 1, v1: col.label || '—', v2: i + 1 }));
  });
  return parts;
}

/**
 * Проверить выражение до вычисления: синтаксис и незнакомые имена.
 * Возвращает текст ошибки или null. Незнакомое имя движок молча считает
 * за null, поэтому ловим его здесь — иначе колонка тихо заполнится прочерками.
 */
export function validateFormula(expr: string, pivot: Readonly<ReportPivot>): string | null {
  const trimmed = expr.trim();
  if (!trimmed) return t('Пустое выражение');

  let refs: string[];
  try {
    refs = extractIdentifiers(trimmed);
  } catch (e) {
    return e instanceof FormulaError ? e.message : t('Не удалось разобрать выражение');
  }

  const known = new Set(Object.keys(rowScope(0, pivot)));
  const unknown = refs.filter((r) => !known.has(r));
  if (unknown.length > 0) {
    return t('Неизвестные имена: {v0}', { v0: unknown.join(', ') });
  }
  return null;
}

/** Пояс для TODAY() в колонках отчёта: явный (организация/пользователь) → браузер → UTC. */
function resolveReportTimeZone(explicit?: string): string {
  const trimmed = explicit?.trim();
  if (trimmed && isValidTimezone(trimmed)) return trimmed;
  const browser = browserTimeZone();
  if (browser && isValidTimezone(browser)) return browser;
  return DEFAULT_TIMEZONE;
}

/** Значения одной вычисляемой колонки по строкам сводной (null — не число). */
export function evalFormulaColumn(
  expr: string,
  pivot: Readonly<ReportPivot>,
  options?: FormulaEvalOptions,
): (number | null)[] {
  const evalOptions: FormulaEvalOptions = {
    timeZone: resolveReportTimeZone(options?.timeZone),
    now: options?.now ?? new Date(),
  };
  return pivot.rows.map((_row, i) => {
    try {
      const v = evaluateFormula(expr, rowScope(i, pivot), evalOptions);
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    } catch {
      // Синтаксис уже проверен validateFormula; здесь — страховка на строку.
      return null;
    }
  });
}

export interface FormulaColumnResult {
  name: string;
  /** Ошибка выражения (одна на колонку) — тогда values пустой. */
  error: string | null;
  values: (number | null)[];
}

/** Посчитать все вычисляемые колонки отчёта. */
export function evalFormulaColumns(
  formulas: readonly ReportFormulaColumn[] | undefined,
  pivot: Readonly<ReportPivot> | undefined,
  options?: FormulaEvalOptions,
): FormulaColumnResult[] {
  if (!formulas?.length || !pivot) return [];
  const evalOptions: FormulaEvalOptions = {
    timeZone: resolveReportTimeZone(options?.timeZone),
    now: options?.now ?? new Date(),
  };
  return formulas.slice(0, MAX_FORMULA_COLUMNS).map((f) => {
    const error = validateFormula(f.expr, pivot);
    return {
      name: f.name,
      error,
      values: error ? [] : evalFormulaColumn(f.expr, pivot, evalOptions),
    };
  });
}
