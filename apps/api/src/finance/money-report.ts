// Деньги из 1С («Финансы»): движение по статьям ДДС или по контрагентам за ряд
// месяцев и остатки по счетам. «Сегодня» — по поясу организации, как у БДР.

import { localToday } from './bdr-report.js';
import { moneyFact } from './money-fact.js';
import { buildMoneyReport, type MoneyCut, type MoneyReport, type MoneySource } from './money-model.js';
import { monthKey, monthRange, type MonthKey } from './money-periods.js';

export async function moneyReportFor(
  accountId: number, periods: readonly MonthKey[], by: MoneyCut, fresh: boolean, today?: { year: number; month: number },
  source: MoneySource = 'money',
): Promise<MoneyReport> {
  const now = today ?? await localToday();
  // По оплате контрагентов нет — только статьи.
  const cut: MoneyCut = source === 'cash' ? 'item' : by;
  const fact = await moneyFact(accountId, periods, now, { fresh, parties: cut === 'party', source });
  return buildMoneyReport({
    source, columns: periods.map((m) => m.key), by: cut, months: fact.months, items: fact.reference.items, scenarios: fact.reference.scenarios,
    balances: fact.balances, placeTitles: fact.reference.placeTitles, partyTitles: fact.reference.partyTitles, error: fact.error,
  });
}

export interface MoneyQuery { from?: string; to?: string; year?: number; by: MoneyCut; source?: MoneySource }

/** Период запроса: «с — по» месяцами или год целиком (по умолчанию — текущий). */
export function periodOf(q: Pick<MoneyQuery, 'from' | 'to' | 'year'>, today: { year: number; month: number }): MonthKey[] {
  if (q.from || q.to) {
    if (!q.from || !q.to) throw Object.assign(new Error('Нужны оба месяца периода: from и to'), { status: 400 });
    return monthRange(q.from, q.to);
  }
  const year = q.year ?? today.year;
  return monthRange(monthKey(year, 1), monthKey(year, 12));
}

export async function moneyReport(accountId: number, q: MoneyQuery, fresh: boolean): Promise<MoneyReport> {
  const today = await localToday();
  return moneyReportFor(accountId, periodOf(q, today), q.by, fresh, today, q.source ?? 'money');
}
