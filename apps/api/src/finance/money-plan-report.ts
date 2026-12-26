// «План денег» и заполнение планов по прошлому году. План — ввод владельца в
// Team ERP, факт — движение денег (и для БДР — проводки) из 1С по запросу.

import { bdrReport, localToday } from './bdr-report.js';
import type { BdrArticle, BdrReport } from './bdr-model.js';
import { moneyFact } from './money-fact.js';
import { isTransferItem } from './money-model.js';
import { moneyPlan } from './money-plan.js';
import { buildMoneyPlan } from './money-plan-model.js';
import { monthRange } from './money-periods.js';
import { moneyReportFor } from './money-report.js';
import { fillCells, fillEmptyPlanCells } from './plan-fill.js';

const yearMonths = (year: number) => monthRange(`${year}-01`, `${year}-12`);

export async function moneyPlanReport(accountId: number, year: number | null, fresh: boolean): Promise<BdrReport> {
  const today = await localToday();
  const y = year ?? today.year;
  const [money, plan] = await Promise.all([moneyReportFor(accountId, yearMonths(y), 'item', fresh, today), moneyPlan(y)]);
  return buildMoneyPlan({ year: y, money, plan });
}

export interface PlanFillResult { filled: number; error: string | null }

/** Факт движения денег прошлого года — в пустые ячейки плана этого. */
export async function fillMoneyPlanFromPrevious(accountId: number, year: number, userId: number | null, revisions?: readonly number[]): Promise<PlanFillResult> {
  const prev = await moneyReportFor(accountId, yearMonths(year - 1), 'item', false);
  if (prev.error) return { filled: 0, error: prev.error };
  const rows = buildMoneyPlan({ year: year - 1, money: prev, plan: [] }).rows;
  return { filled: await fillEmptyPlanCells('money', year, fillCells(rows), userId, revisions), error: prev.error };
}

/** Факт БДР прошлого года — в пустые ячейки плана БДР этого. */
export async function fillBdrPlanFromPrevious(accountId: number, year: number, userId: number | null, revisions?: readonly number[]): Promise<PlanFillResult> {
  const prev = await bdrReport(accountId, year - 1, false);
  if (prev.factError) return { filled: 0, error: prev.factError };
  return { filled: await fillEmptyPlanCells('bdr', year, fillCells(prev.rows), userId, revisions), error: prev.factError };
}

/** Статьи ДДС для «Добавить статью»: без папок и без переводов между своими счетами. */
export async function moneyPlanItems(accountId: number): Promise<BdrArticle[]> {
  const fact = await moneyFact(accountId, [], await localToday());
  const items = fact.reference.items;
  if (items.size === 0 && fact.error) throw Object.assign(new Error(fact.error), { status: 502 });
  return [...items.values()]
    .filter((i) => !i.isFolder && !isTransferItem(i))
    .map((i) => ({ ref: i.ref, code: (i.parentRef && items.get(i.parentRef)?.title) || '', title: i.title }))
    .sort((a, b) => a.code.localeCompare(b.code, 'ru') || a.title.localeCompare(b.title, 'ru'));
}
