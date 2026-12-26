// Факт БДР из проводок управленческого учёта 1С:УНФ. Затрата — расход в тот
// момент, когда она пришла на счёт затрат или расходный субсчёт 90/91 извне
// (зарплата Дт 20 Кт 70, услуги Дт 26 Кт 60, материалы Дт 20 Кт 10). Закрытие
// месяца переносит её внутри расходов (25→20→90.02, 26→90.08, 90→99) — такие
// проводки не считаются, поэтому итог до и после закрытия один и тот же.

import type { OnecIncomeExpense, OnecPosting } from '../integrations/onec.js';

export type AccountClass = 'income' | 'expense' | 'internal' | 'profit_loss' | 'tax_payable' | 'other';

/** Счета, где затраты копятся до закрытия месяца (20, 23, 25, 29, 44), и расходы периода (26). */
const COST_ACCOUNTS = ['20', '23', '25', '26', '29', '44'];
const INCOME_ACCOUNTS = ['90.01', '91.01'];
/**
 * Внутренние: куда закрытие месяца переносит итоги (90.09, 91.09) и служебный 00,
 * через который вводят начальные остатки, — эти суммы не доход и не расход месяца.
 * Счёт 99 выделен в отдельный класс profit_loss: закрытие 90.09/91.09 → 99 и
 * реформация 99 → 84 по-прежнему не считаются, а начисление налога на прибыль /
 * УСН (99.* ↔ 68.*) попадает в расходы БДР.
 */
const INTERNAL_ACCOUNTS = ['90.09', '91.09', '00'];
const PROFIT_LOSS_ACCOUNTS = ['99'];
const TAX_PAYABLE_ACCOUNTS = ['68'];
/** Субсчета 90 и 91, кроме выручки и результата, — расходы: себестоимость, НДС, прочие. */
const SALES_ACCOUNTS = ['90', '91'];
const MAX_PARENT_DEPTH = 10;

/** «90.1» и «90.01» — один счёт: части кода сравниваются как числа. */
const normalize = (code: string) => code.trim().split('.').map((s) => s.replace(/^0+(?=\d)/, '')).join('.');
const norm = (codes: readonly string[]) => codes.map(normalize);
const COST = norm(COST_ACCOUNTS), INCOME = norm(INCOME_ACCOUNTS);
const INTERNAL = norm(INTERNAL_ACCOUNTS), SALES = norm(SALES_ACCOUNTS);
const PROFIT_LOSS = norm(PROFIT_LOSS_ACCOUNTS), TAX_PAYABLE = norm(TAX_PAYABLE_ACCOUNTS);
const under = (code: string, bases: readonly string[]) => bases.some((b) => code === b || code.startsWith(`${b}.`));
const round2 = (v: number) => Math.round(v * 100) / 100;

/** Класс счёта по коду управленческого плана счетов. */
export function accountClass(rawCode: string): AccountClass {
  const code = normalize(rawCode);
  if (!code) return 'other';
  if (under(code, INCOME)) return 'income';
  if (under(code, PROFIT_LOSS)) return 'profit_loss';
  if (under(code, TAX_PAYABLE)) return 'tax_payable';
  if (under(code, INTERNAL) || SALES.includes(code)) return 'internal';
  if (under(code, SALES) || under(code, COST)) return 'expense';
  return 'other';
}

/**
 * Класс каждого счёта плана. Субсчёт, чей код ничего не говорит (пустой или
 * заведённый вручную), берёт класс у ближайшего родителя, у которого он есть.
 */
export function classifyChart(
  chart: ReadonlyMap<string, { code: string; parentRef?: string | null }>,
): Map<string, AccountClass> {
  const classOf = (ref: string): AccountClass => {
    let cur = chart.get(ref);
    for (let depth = 0; cur && depth < MAX_PARENT_DEPTH; depth++) {
      const own = accountClass(cur.code);
      if (own !== 'other' || !cur.parentRef) return own;
      cur = chart.get(cur.parentRef);
    }
    return 'other';
  };
  return new Map([...chart.keys()].map((ref) => [ref, classOf(ref)]));
}

/**
 * Доходы и расходы месяца по счетам из проводок. Считается только то, что
 * пересекает границу БДР: расход приходит со «внешнего» счёта (не дохода, не
 * расхода, не внутреннего), доход — с внешнего же. Обратная проводка уменьшает.
 * Отдельно учитывается налог на прибыль / УСН (Дт 99.* Кт 68.* и сторно Дт 68.* Кт 99.*).
 * Счёт, которого нет в плане счетов, — внешний.
 */
export function factFromPostings(
  postings: readonly OnecPosting[],
  classes: ReadonlyMap<string, AccountClass>,
): OnecIncomeExpense[] {
  const byAccount = new Map<string, { income: number; expense: number }>();
  const add = (ref: string, field: 'income' | 'expense', amount: number) => {
    const cur = byAccount.get(ref) ?? { income: 0, expense: 0 };
    byAccount.set(ref, { ...cur, [field]: cur[field] + amount });
  };
  const isExternal = (c: AccountClass) => c === 'other' || c === 'tax_payable';
  for (const { dr, cr, amount } of postings) {
    const drClass = classes.get(dr) ?? 'other', crClass = classes.get(cr) ?? 'other';
    if (drClass === 'expense' && isExternal(crClass)) add(dr, 'expense', amount);
    else if (crClass === 'expense' && isExternal(drClass)) add(cr, 'expense', -amount);
    else if (crClass === 'income' && isExternal(drClass)) add(cr, 'income', amount);
    else if (drClass === 'income' && isExternal(crClass)) add(dr, 'income', -amount);
    else if (drClass === 'profit_loss' && crClass === 'tax_payable') add(dr, 'expense', amount);
    else if (crClass === 'profit_loss' && drClass === 'tax_payable') add(cr, 'expense', -amount);
  }
  return [...byAccount]
    .map(([accountRef, s]) => ({ accountRef, income: round2(s.income), expense: round2(s.expense) }))
    .filter((r) => r.income !== 0 || r.expense !== 0);
}
