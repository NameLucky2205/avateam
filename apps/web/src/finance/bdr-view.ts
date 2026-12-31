// Логика экрана «БДР» без Vue: режимы показа, цвет отклонения, разбор суммы из
// поля ввода и пересчёт итогов после правки плана. Итоги считаются так же, как
// на сервере (apps/api/src/finance/bdr-model.ts), чтобы ячейка менялась сразу,
// без повторного запроса в 1С.

import type { BdrReport, BdrRow, BdrSection, BdrTotals } from '../api';
import { formatNumber, getLocale, i18n, t, type Locale } from '@/i18n';

export type BdrMode = 'fact' | 'plan' | 'variance';
export const BDR_MONTH_NAMES = [
  i18n('янв'), i18n('фев'), i18n('мар'), i18n('апр'), i18n('май'), i18n('июн'),
  i18n('июл'), i18n('авг'), i18n('сен'), i18n('окт'), i18n('ноя'), i18n('дек'),
];
const MONTHS = 12;

const round2 = (v: number) => Math.round(v * 100) / 100;
const sum = (xs: readonly number[]) => round2(xs.reduce((a, b) => a + b, 0));

/**
 * Значение ячейки в режиме: факт; план (null — не вводили); отклонение факта от
 * плана (null, если плана нет — сравнивать не с чем).
 */
export function cellValue(fact: number, plan: number | null, mode: BdrMode): number | null {
  if (mode === 'fact') return fact;
  if (mode === 'plan') return plan;
  return plan === null ? null : round2(fact - plan);
}

/**
 * Хорошо или плохо отклонение: доходов больше плана — хорошо, расходов больше
 * плана — плохо. Для прибыли — как для доходов.
 */
export function varianceTone(section: BdrSection | 'profit', diff: number | null): 'good' | 'bad' | 'none' {
  if (diff === null || diff === 0) return 'none';
  const better = section === 'expense' ? diff < 0 : diff > 0;
  return better ? 'good' : 'bad';
}

const LEADING_CURRENCY_RE = /^(?:([-−]?)\s*[₽$€£₸¥]\s*|[₽$€£₸¥]\s*([-−]?))/;
const TRAILING_CURRENCY_RE = /\s*[₽$€£₸¥]$/;

/**
 * Значение для поля редактирования без разделителей тысяч: в EN — `1234.56`,
 * в RU — `1234,56`, целые — `5000`. Исключает случайное искажение суммы при
 * редактировании рядом с запятой-разделителем разрядов.
 */
export function formatAmountForEdit(value: number | null, locale?: Locale): string {
  if (value === null || !Number.isFinite(value)) return '';
  return formatNumber(value === 0 ? 0 : value, { useGrouping: false, maximumFractionDigits: 2, locale });
}

function normalizeAmountDigits(body: string, hasDigitSpace: boolean, locale: Locale): string | null {
  if (!body || !/^[\d.,]+$/.test(body)) return null;
  const hasComma = body.includes(',');
  const hasDot = body.includes('.');

  if (!hasComma && !hasDot) {
    return /^\d+$/.test(body) ? body : null;
  }

  if (hasComma && hasDot) {
    if (hasDigitSpace) return null;
    const lastDot = body.lastIndexOf('.');
    const lastComma = body.lastIndexOf(',');
    if (lastDot > lastComma) {
      return /^\d{1,3}(,\d{3})+\.\d{1,2}$/.test(body) ? body.replaceAll(',', '') : null;
    }
    return /^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(body) ? body.replaceAll('.', '').replace(',', '.') : null;
  }

  if (hasDot) {
    return /^\d+\.\d{1,2}$/.test(body) ? body : null;
  }

  const multipleCommas = body.indexOf(',') !== body.lastIndexOf(',');
  if (multipleCommas) {
    return !hasDigitSpace && /^\d{1,3}(,\d{3})+$/.test(body) ? body.replaceAll(',', '') : null;
  }

  if (hasDigitSpace) {
    return /^\d+,\d{1,2}$/.test(body) ? body.replace(',', '.') : null;
  }

  if (locale === 'en') {
    return /^\d{1,3},\d{3}$/.test(body) ? body.replace(',', '') : null;
  }

  return /^\d+,\d{1,2}$/.test(body) ? body.replace(',', '.') : null;
}

/**
 * Сумма из поля ввода: RU (`1 500 000,50`, `10,5`), EN (`1,234.56`, `1,000`, `1000`),
 * знак валюты (`₽`, `$` и др.), отрицательные (`-200`). Пусто — стереть план (`null`).
 * Некорректный ввод или оборванная группировка (`5,00` в EN) — ошибка, а не тихое искажение.
 */
export function parseAmountInput(text: string, locale: Locale = getLocale()): number | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const withoutCurrency = trimmed
    .replace(LEADING_CURRENCY_RE, (_m, s1 = '', s2 = '') => s1 || s2)
    .replace(TRAILING_CURRENCY_RE, '');
  const hasDigitSpace = /\d[\s\u00a0\u202f]+\d/.test(withoutCurrency);
  const compact = withoutCurrency.replace(/[\s\u00a0\u202f]+/g, '').replace(/^\u2212/, '-');
  const sign = compact.startsWith('-') ? '-' : '';
  const body = sign ? compact.slice(1) : compact;
  const normalized = normalizeAmountDigits(body, hasDigitSpace, locale);
  if (normalized === null) {
    throw new Error(t('Введите сумму числом, например 1 500 000 или 1500000,50', undefined, locale));
  }
  const value = Number(`${sign}${normalized}`);
  if (!Number.isFinite(value) || Math.abs(value) > 1e12) {
    throw new Error(t('Слишком большая сумма', undefined, locale));
  }
  return value === 0 ? 0 : value;
}

function totals(rows: readonly BdrRow[], keep: BdrTotals): BdrTotals {
  const plan = Array.from({ length: MONTHS }, (_, i) => sum(rows.map((r) => r.plan[i] ?? 0)));
  return { ...keep, plan, planTotal: sum(plan) };
}

/**
 * Новый отчёт с изменённой ячейкой плана: строка и итоги пересчитаны, исходный
 * отчёт не меняется. Строки, которой ещё нет (статью только что добавили), —
 * добавляется.
 */
export function withPlanCell(
  report: BdrReport,
  cell: { section: BdrSection; ref: string; code: string; title: string; monthIndex: number; amount: number | null; version?: string | null },
): BdrReport {
  const exists = report.rows.some((r) => r.section === cell.section && r.ref === cell.ref);
  const base = exists ? report.rows : [...report.rows, emptyRow(cell.section, cell.ref, cell.code, cell.title)];
  const rows = base.map((r) => {
    if (r.section !== cell.section || r.ref !== cell.ref) return r;
    const plan = r.plan.map((v, i) => (i === cell.monthIndex ? cell.amount : v));
    const versions = r.versions.map((v, i) => (i === cell.monthIndex && cell.version !== undefined ? cell.version : v));
    return { ...r, plan, versions, planTotal: sum(plan.map((v) => v ?? 0)) };
  });
  const income = totals(rows.filter((r) => r.section === 'income'), report.income);
  const expense = totals(rows.filter((r) => r.section === 'expense'), report.expense);
  const profitPlan = income.plan.map((v, i) => round2(v - (expense.plan[i] ?? 0)));
  return {
    ...report, rows, income, expense,
    profit: { ...report.profit, plan: profitPlan, planTotal: sum(profitPlan) },
  };
}

export function emptyRow(section: BdrSection, ref: string, code: string, title: string): BdrRow {
  return {
    section, ref, code, title,
    fact: Array.from({ length: MONTHS }, () => 0),
    plan: Array.from({ length: MONTHS }, () => null),
    versions: Array.from({ length: MONTHS }, () => null),
    factTotal: 0, planTotal: 0,
  };
}
