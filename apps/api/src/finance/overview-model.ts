// «Обзор» раздела «Финансы» — сводка на данных 1С за последние 12 месяцев:
// остатки, денежный поток, крупные статьи, зарплата и налоги, прибыль из БДР.
// Чистая сборка из отчёта «Деньги» за эти 12 месяцев (по статьям) и БДР.

import { t } from '@avateam/shared';
import type { MoneyAccount, MoneyReport, MoneyRow } from './money-model.js';

export interface OverviewMonth { month: string; income: number | null; outcome: number | null; net: number | null }
export interface OverviewCategory { title: string; value: number }
export interface OverviewPayrollMonth { month: string; salary: number | null; taxes: number | null }
export interface OverviewProfit { year: number; income: number; expense: number; profit: number; months: number[] }
export interface FinanceOverview {
  asOf: string | null;
  error: string | null;
  currency: 'RUB';
  /** null — остатки из 1С не прочитаны. */
  totalBalance: number | null;
  accounts: Array<Pick<MoneyAccount, 'ref' | 'kind' | 'title' | 'balance' | 'lastMonth'>>;
  /** Текущий месяц, ГГГГ-ММ. */
  month: string;
  monthIncome: number | null;
  monthOutcome: number | null;
  cashflow: OverviewMonth[];
  topIncomeCategories: OverviewCategory[];
  topOutcomeCategories: OverviewCategory[];
  payroll: { salaryTotal: number | null; taxTotal: number | null; byMonth: OverviewPayrollMonth[] };
  /** Прибыль с начала года по начислению — из БДР; null — БДР не собран. */
  profit: OverviewProfit | null;
}
export interface BuildOverviewInput {
  /** Отчёт «Деньги» по статьям за последние 12 месяцев; последняя колонка — текущий месяц. */
  money: MoneyReport;
  profit: OverviewProfit | null;
  profitError: string | null;
}

// Зарплату и налоги узнаём по названию статьи ДДС: в 1С у статьи нет признака «это налог».
// Статья попадает в одну корзину: сначала налоги — «Страховые взносы с заработной платы»
// и «НДФЛ с зарплаты» это налоги, а не зарплата.
// \w и \b в JS — только латиница, поэтому границы слова — через \p{L} с флагом u.
const TAX_TITLE = /налог|ндфл|страхов\p{L}*\s+взнос|взнос\p{L}*\s+(в|на)\s+(пфр|фсс|фомс|обязательн)|(?<!\p{L})енп(?!\p{L})/iu;
const PAYROLL_TITLE = /зарплат|заработн|оплата труда|(?<!\p{L})преми(я|и|ю|ей)(?!\p{L})|отпускн/iu;
type PayrollKind = 'salary' | 'taxes';
const payrollKind = (title: string): PayrollKind | null =>
  TAX_TITLE.test(title) ? 'taxes' : PAYROLL_TITLE.test(title) ? 'salary' : null;
const TOP_LIMIT = 8;
const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * Крупные статьи раздела за период. Строки отчёта уже различаются ссылкой статьи,
 * а одинаковым названиям дописывается папка — две «Прочее» не путаются.
 */
function categories(rows: readonly MoneyRow[], section: MoneyRow['section']): OverviewCategory[] {
  const own = rows.filter((r) => r.section === section)
    .map((r) => ({ ...r, total: r.total ?? round2(r.byMonth.reduce<number>((s, v) => s + (v ?? 0), 0)) }))
    .filter((r) => r.total > 0);
  const repeated = (title: string) => own.filter((r) => r.title === title).length > 1;
  return own
    .map((r) => ({ title: r.group && repeated(r.title) ? `${r.title} (${r.group})` : r.title, value: r.total }))
    .sort((a, b) => b.value - a.value)
    .slice(0, TOP_LIMIT);
}

function payrollAt(rows: readonly MoneyRow[], col: number, kind: PayrollKind): number {
  return round2(rows
    .filter((r) => r.section === 'outcome' && payrollKind(r.title) === kind)
    .reduce((s, r) => s + (r.byMonth[col] ?? 0), 0));
}

export function buildOverview(input: BuildOverviewInput): FinanceOverview {
  const { money } = input;
  const read = new Set(money.months);
  const incomplete = new Set(money.incompleteMonths);
  const cashflow = money.columns.map((month, i) => {
    if (!read.has(month)) return { month, income: null, outcome: null, net: null };
    if (incomplete.has(month)) return { month, income: null, outcome: null, net: money.net[i] ?? null };
    const income = money.income[i] ?? 0, outcome = money.outcome[i] ?? 0;
    return { month, income, outcome, net: round2(income - outcome) };
  });
  const byMonth = money.columns.map((month, i) => ({
    month, salary: read.has(month) && !incomplete.has(month) ? payrollAt(money.rows, i, 'salary') : null,
    taxes: read.has(month) && !incomplete.has(month) ? payrollAt(money.rows, i, 'taxes') : null,
  }));
  const missing = money.columns.filter((m) => !read.has(m));
  const current = cashflow[cashflow.length - 1];
  const errors = [...new Set([
    money.error ? t(money.error) : null,
    input.profitError ? t(input.profitError) : null,
    missing.length ? t('Нет оборотов за месяцы {v0}. Итоги за период неполные.', { v0: missing.join(', ') }) : null,
  ].filter((e): e is string => !!e))];
  return {
    asOf: money.asOf,
    error: errors.length ? errors.join('. ') : null,
    currency: 'RUB',
    totalBalance: money.balanceTotal,
    accounts: money.accounts.map(({ ref, kind, title, balance, lastMonth }) => ({ ref, kind, title, balance, lastMonth })),
    month: money.columns[money.columns.length - 1] ?? '',
    monthIncome: current?.income ?? null,
    monthOutcome: current?.outcome ?? null,
    cashflow,
    topIncomeCategories: categories(money.rows, 'income'),
    topOutcomeCategories: categories(money.rows, 'outcome'),
    payroll: {
      salaryTotal: missing.length || incomplete.size ? null : round2(byMonth.reduce((s, m) => s + (m.salary ?? 0), 0)),
      taxTotal: missing.length || incomplete.size ? null : round2(byMonth.reduce((s, m) => s + (m.taxes ?? 0), 0)),
      byMonth,
    },
    profit: input.profit,
  };
}
