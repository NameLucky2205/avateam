// Логика экрана «БДР» без Vue: режимы показа, цвет отклонения, разбор суммы из
// поля ввода и пересчёт итогов после правки плана. Итоги считаются так же, как
// на сервере (apps/api/src/finance/bdr-model.ts), чтобы ячейка менялась сразу,
// без повторного запроса в 1С.

import type { BdrReport, BdrRow, BdrSection, BdrTotals } from '../api';
import { i18n, t } from '@/i18n';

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

/**
 * Сумма из поля ввода: «1 500 000,50», «1500000.5», «-200». Пусто — стереть
 * план (null). Нечисло — ошибка, а не ноль: ноль — тоже план.
 */
export function parseAmountInput(text: string): number | null {
  const cleaned = text.replace(/[\s ₽]/g, '').replace(',', '.');
  if (cleaned === '') return null;
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) throw new Error(t('Введите сумму числом, например 1 500 000 или 1500000,50'));
  const value = Number(cleaned);
  if (!Number.isFinite(value) || Math.abs(value) > 1e12) throw new Error(t('Слишком большая сумма'));
  return value;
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
