// Модель собственного БДР (GitLab #208): факт из 1С + план владельца → строки по
// статьям и месяцам, итоги разделов и прибыль. Чистые функции: всё, что считает
// отчёт, проверяется тестами без 1С и без базы.

import type { OnecIncomeExpense } from '../integrations/onec.js';

export type BdrSection = 'income' | 'expense';
export const BDR_MONTHS = 12;

/**
 * Счёт плана счетов 1С. Родитель нужен субсчёту без внятного кода: класс (доход,
 * расход) берётся у него. Помеченный на удаление в разборе проводок участвует, а
 * в список «Добавить статью» не попадает.
 */
export interface BdrArticle { ref: string; code: string; title: string; parentRef?: string | null; deleted?: boolean }
export interface BdrPlanCell {
  section: BdrSection; articleRef: string; articleTitle: string; month: number; amount: number; version?: string;
}
export interface BdrFactMonth { month: number; rows: OnecIncomeExpense[]; fetchedAt: string }

export interface BdrRow {
  section: BdrSection;
  ref: string;
  code: string;
  title: string;
  /** Факт по месяцам 1–12 (индекс 0 — январь); месяц без данных 1С — 0. */
  fact: number[];
  /** План по месяцам; null — план не вводили (это не то же, что 0). */
  plan: Array<number | null>;
  versions: Array<string | null>;
  factTotal: number;
  planTotal: number;
}
export interface BdrTotals { fact: number[]; plan: number[]; factTotal: number; planTotal: number }
export interface BdrReport {
  year: number;
  rows: BdrRow[];
  income: BdrTotals;
  expense: BdrTotals;
  /** Доходы минус расходы. */
  profit: BdrTotals;
  /** Месяцы, за которые факт из 1С получен. */
  factMonths: number[];
  /** План денег. Месяцы с неразрешёнными ссылками на статьи ДДС. */
  incompleteMonths?: string[];
  /** Самая старая отметка «данные 1С на …» среди полученных месяцев. */
  factAsOf: string | null;
  factError: string | null;
}

const round2 = (v: number) => Math.round(v * 100) / 100;
const sum = (xs: readonly number[]) => round2(xs.reduce((a, b) => a + b, 0));
const zeros = () => Array.from({ length: BDR_MONTHS }, () => 0);

/** Код счёта сравнивается по числам («9.2» раньше «10»), потом — название. */
function compareRows(a: BdrRow, b: BdrRow): number {
  const byCode = a.code.localeCompare(b.code, 'ru', { numeric: true });
  return byCode !== 0 ? byCode : a.title.localeCompare(b.title, 'ru');
}

function totals(rows: readonly BdrRow[]): BdrTotals {
  const fact = zeros().map((_, i) => sum(rows.map((r) => r.fact[i] ?? 0)));
  const plan = zeros().map((_, i) => sum(rows.map((r) => r.plan[i] ?? 0)));
  return { fact, plan, factTotal: sum(fact), planTotal: sum(plan) };
}

function difference(a: BdrTotals, b: BdrTotals): BdrTotals {
  const fact = a.fact.map((v, i) => round2(v - (b.fact[i] ?? 0)));
  const plan = a.plan.map((v, i) => round2(v - (b.plan[i] ?? 0)));
  return { fact, plan, factTotal: sum(fact), planTotal: sum(plan) };
}

export interface BuildBdrInput {
  year: number;
  fact: readonly BdrFactMonth[];
  plan: readonly BdrPlanCell[];
  articles: ReadonlyMap<string, BdrArticle>;
  factError?: string | null;
}

/**
 * Свести факт и план в строки. Строка — пара «раздел + статья»: у счёта с
 * оборотами и доходов, и расходов две строки. Статья без факта, но с планом —
 * тоже строка: план на то, чего ещё не было, должен быть виден.
 */
export function buildBdr(input: BuildBdrInput): BdrReport {
  const rows = new Map<string, BdrRow>();
  const rowFor = (section: BdrSection, ref: string, fallbackTitle = ''): BdrRow => {
    const key = `${section}:${ref}`;
    const existing = rows.get(key);
    if (existing) return existing;
    const article = input.articles.get(ref);
    const row: BdrRow = {
      section, ref, code: article?.code ?? '',
      title: article?.title || fallbackTitle || `Счёт ${ref.slice(0, 8)}`,
      fact: zeros(), versions: Array.from({ length: BDR_MONTHS }, () => null), plan: Array.from({ length: BDR_MONTHS }, () => null),
      factTotal: 0, planTotal: 0,
    };
    rows.set(key, row);
    return row;
  };

  for (const month of input.fact) {
    if (month.month < 1 || month.month > BDR_MONTHS) continue;
    for (const r of month.rows) {
      if (r.income !== 0) {
        const row = rowFor('income', r.accountRef);
        row.fact[month.month - 1] = round2((row.fact[month.month - 1] ?? 0) + r.income);
      }
      if (r.expense !== 0) {
        const row = rowFor('expense', r.accountRef);
        row.fact[month.month - 1] = round2((row.fact[month.month - 1] ?? 0) + r.expense);
      }
    }
  }
  for (const cell of input.plan) {
    if (cell.month < 1 || cell.month > BDR_MONTHS) continue;
    const row = rowFor(cell.section, cell.articleRef, cell.articleTitle);
    row.plan[cell.month - 1] = round2(cell.amount);
    row.versions[cell.month - 1] = cell.version ?? null;
  }

  const all = [...rows.values()].map((r) => ({
    ...r, factTotal: sum(r.fact), planTotal: sum(r.plan.map((v) => v ?? 0)),
  })).sort(compareRows);
  const income = totals(all.filter((r) => r.section === 'income'));
  const expense = totals(all.filter((r) => r.section === 'expense'));
  const fetched = input.fact.map((m) => m.fetchedAt).sort();
  return {
    year: input.year,
    rows: all,
    income,
    expense,
    profit: difference(income, expense),
    factMonths: input.fact.map((m) => m.month).sort((a, b) => a - b),
    factAsOf: fetched[0] ?? null,
    factError: input.factError ?? null,
  };
}

/** Какие месяцы года уже наступили: прошлый год — все 12, будущий — ни одного. */
export function elapsedMonths(year: number, today: { year: number; month: number }): number[] {
  const last = year < today.year ? BDR_MONTHS : year === today.year ? today.month : 0;
  return Array.from({ length: last }, (_, i) => i + 1);
}

/** Границы месяца для 1С: наивное местное время базы, без сдвига поясов. */
export function monthPeriod(year: number, month: number): { from: Date; to: Date } {
  return {
    from: new Date(Date.UTC(year, month - 1, 1, 0, 0, 0)),
    to: new Date(Date.UTC(year, month, 0, 23, 59, 59)),
  };
}
