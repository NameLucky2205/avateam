import { describe, expect, it } from 'vitest';
import { buildOverview, type BuildOverviewInput } from './overview-model.js';
import { buildMoneyReport } from './money-model.js';
import type { MoneyReport, MoneyRow } from './money-model.js';

// «Обзор» на 1С: один отчёт «Деньги» за последние 12 месяцев (колонки через
// границу года), зарплата и налоги — по названию статьи ДДС, каждая статья в одну
// корзину; остатки — на сегодня; прибыль — из БДР.

const COLUMNS = ['2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10'];
const at = (pairs: Record<string, number>) => COLUMNS.map((c) => pairs[c] ?? 0);
const row = (section: MoneyRow['section'], title: string, byMonth: number[], extra: Partial<MoneyRow> = {}): MoneyRow =>
  ({ section, ref: null, catalog: null, title, group: null, byMonth, total: byMonth.reduce((s, v) => s + v, 0), ...extra });

function report(rows: MoneyRow[], extra: Partial<MoneyReport> = {}): MoneyReport {
  const sum = (section: MoneyRow['section']) => COLUMNS.map((_, i) => rows.filter((r) => r.section === section).reduce((s, r) => s + (r.byMonth[i] ?? 0), 0));
  const income = sum('income'), outcome = sum('outcome');
  return {
    source: 'money', columns: COLUMNS, months: COLUMNS, by: 'item', asOf: '2026-10-28T12:00:00.000Z',
    accounts: [{ ref: 'r1', kind: 'bank', title: 'Сбербанк', balance: 1000, lastMonth: '2026-10', income: at({}), outcome: at({}) }],
    balanceTotal: 1000, rows, income, outcome, net: income.map((v, i) => v - (outcome[i] ?? 0)),
    transfers: at({}), planExcluded: [], error: null, ...extra,
  };
}

const money = report([
  row('income', 'Оплата от покупателей', at({ '2025-11': 30, '2025-12': 70, '2026-01': 100, '2026-10': 500 })),
  row('outcome', 'Зарплата', at({ '2025-12': 150, '2026-10': 200 })),
  row('outcome', 'Налоги', at({ '2026-10': 60 })),
  row('outcome', 'Оплата поставщикам', at({ '2026-02': 40 })),
]);
const input = (overrides: Partial<BuildOverviewInput> = {}): BuildOverviewInput => ({
  money, profit: { year: 2026, income: 900, expense: 400, profit: 500, months: [1, 2, 3] }, profitError: null, ...overrides,
});

describe('finance overview from 1C', () => {
  it('не показывает вторую сторону нераспознанного перевода как чистый приход', () => {
    const movement = { party: { ref: null, catalog: null }, scenarioRef: null };
    const partial = buildMoneyReport({
      columns: ['2026-10'], by: 'item',
      items: new Map([['known', { ref: 'known', title: 'Перемещение денег', parentRef: null, isFolder: false, predefined: null }]]),
      months: [{ key: '2026-10', fetchedAt: 'x', movements: [
        { ...movement, place: { ref: 'a', kind: 'bank' }, itemRef: 'known', income: 0, outcome: 300 },
        { ...movement, place: { ref: 'b', kind: 'bank' }, itemRef: 'missing', income: 300, outcome: 0 },
      ] }],
      scenarios: [], placeTitles: new Map(), partyTitles: new Map(), balances: null, error: null,
    });
    const o = buildOverview(input({ money: partial }));
    expect(o.cashflow).toEqual([{ month: '2026-10', income: null, outcome: null, net: null }]);
  });

  it('не включает спорные суммы в обзор и зарплату, но сохраняет чистый поток', () => {
    const columns = ['2026-09', '2026-10'];
    const movement = { place: { ref: 'a', kind: 'bank' as const }, party: { ref: null, catalog: null }, scenarioRef: null };
    const partial = buildMoneyReport({
      columns, by: 'item', items: new Map([['salary', { ref: 'salary', title: 'Зарплата', parentRef: null, isFolder: false, predefined: null }]]),
      months: columns.map((key, i) => ({ key, fetchedAt: 'x', movements: [
        { ...movement, itemRef: 'salary', income: 0, outcome: 20 },
        { ...movement, itemRef: i ? 'missing' : null, income: 100, outcome: 100 },
      ] })),
      scenarios: [], placeTitles: new Map(), partyTitles: new Map(), balances: null, error: null,
    });
    const o = buildOverview(input({ money: partial }));
    expect(o.cashflow[1]).toEqual({ month: '2026-10', income: null, outcome: null, net: -20 });
    expect(o.monthIncome).toBeNull();
    expect(o.monthOutcome).toBeNull();
    expect(o.payroll.byMonth.map((m) => m.salary)).toEqual([20, null]);
    expect(o.payroll.salaryTotal).toBeNull();
    expect(o.topIncomeCategories).toEqual([{ title: 'Без статьи', value: 100 }]);
    expect(o.topOutcomeCategories).toContainEqual({ title: 'Зарплата', value: 20 });
  });
  it('shows the twelve months of the report, the last one is the current month', () => {
    const o = buildOverview(input());
    expect(o.cashflow.map((m) => m.month)).toEqual(COLUMNS);
    expect(o.cashflow[0]).toEqual({ month: '2025-11', income: 30, outcome: 0, net: 30 });
    expect(o.cashflow[11]).toEqual({ month: '2026-10', income: 500, outcome: 260, net: 240 });
    expect([o.month, o.monthIncome, o.monthOutcome]).toEqual(['2026-10', 500, 260]);
  });

  it('keeps months 1C did not return empty', () => {
    const o = buildOverview(input({ money: { ...money, months: COLUMNS.slice(2) } }));
    expect(o.cashflow[0]).toEqual({ month: '2025-11', income: null, outcome: null, net: null });
    expect(o.payroll.byMonth[0]?.salary).toBeNull();
    expect(o.payroll.salaryTotal).toBeNull();
    expect(o.cashflow[3]?.income).toBe(0);
    const current = buildOverview(input({ money: { ...money, months: COLUMNS.slice(0, -1) } }));
    expect(current.monthIncome).toBeNull();
    expect(current.monthOutcome).toBeNull();
    expect(current.error).toContain('2026-10');
  });

  it('lists the largest items and takes payroll and taxes by item name', () => {
    const o = buildOverview(input());
    expect(o.topIncomeCategories).toEqual([{ title: 'Оплата от покупателей', value: 700 }]);
    expect(o.topOutcomeCategories.map((c) => c.title)).toEqual(['Зарплата', 'Налоги', 'Оплата поставщикам']);
    expect([o.payroll.salaryTotal, o.payroll.taxTotal]).toEqual([350, 60]);
    expect(o.payroll.byMonth[1]).toEqual({ month: '2025-12', salary: 150, taxes: 0 });
  });

  it('puts each item into one basket: insurance on salary is a tax, not salary', () => {
    const o = buildOverview(input({ money: report([
      row('outcome', 'Страховые взносы с заработной платы', at({ '2026-10': 30 })),
      row('outcome', 'НДФЛ с зарплаты', at({ '2026-10': 13 })),
      row('outcome', 'Премия сотрудникам', at({ '2026-10': 50 })),
      row('outcome', 'Страхование автомобиля', at({ '2026-10': 7 })),
    ]) }));
    expect([o.payroll.salaryTotal, o.payroll.taxTotal]).toEqual([50, 43]);
  });

  it('keeps two different items with the same title apart and names their folders', () => {
    const o = buildOverview(input({ money: report([
      row('outcome', 'Прочее', at({ '2026-10': 30 }), { ref: 'a', group: 'Платежи' }),
      row('outcome', 'Прочее', at({ '2026-10': 20 }), { ref: 'b', group: 'Операционная деятельность' }),
    ]) }));
    expect(o.topOutcomeCategories).toEqual([
      { title: 'Прочее (Платежи)', value: 30 }, { title: 'Прочее (Операционная деятельность)', value: 20 },
    ]);
  });

  it('carries balances, profit, data time and every error once', () => {
    const o = buildOverview(input({ money: { ...money, error: 'Остатки денег из 1С не получены: x' }, profitError: 'БДР: затраты не учтены' }));
    expect([o.totalBalance, o.accounts[0]?.title, o.accounts[0]?.lastMonth]).toEqual([1000, 'Сбербанк', '2026-10']);
    expect(o.profit?.profit).toBe(500);
    expect(o.asOf).toBe('2026-10-28T12:00:00.000Z');
    expect(o.error).toBe('Остатки денег из 1С не получены: x. БДР: затраты не учтены');
    expect(buildOverview(input({ profit: null })).profit).toBeNull();
  });
});
