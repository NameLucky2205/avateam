import { describe, expect, it } from 'vitest';
import type { OnecCatalogItem, OnecMoneyMovement } from '../integrations/onec.js';
import type { DebtRow } from './debts-model.js';
import { buildLiquidity, dividendsOf, inventoryRows, type LiquidityInput } from './liquidity-model.js';

const row = (side: DebtRow['side'], group: DebtRow['group'], byAge: number[]): DebtRow =>
  ({ side, group, ref: null, title: 'x', amount: byAge.reduce((s, v) => s + v, 0), byAge });

const base: LiquidityInput = {
  today: '2026-10-29', asOf: '2026-10-29T10:00:00.000Z', cash: 400,
  debts: {
    rows: [
      row('receivable', 'customers', [100, 50, 50, 300]), row('receivable', 'suppliers', [0, 0, 80, 900]),
      row('receivable', 'other', [20, 0, 0, 0]),
      row('payable', 'suppliers', [300, 0, 0, 50]), row('payable', 'customers', [0, 200, 0, 700]), row('payable', 'other', [0, 0, 0, 10]),
    ],
    missing: [],
  },
  payroll: [{ ref: 'a', amount: -6900 }, { ref: 'b', amount: 30 }],
  taxes: [{ ref: 't1', amount: -1250 }, { ref: 't2', amount: 70 }],
  accountable: [{ ref: 'a', amount: 2400 }, { ref: 'b', amount: -5 }],
  inventory: [
    { ref: 'i10', code: '10', title: 'Сырье и материалы', amount: 4600 }, { ref: 'i20', code: '20', title: 'Незавершенное производство', amount: 4700 },
    { ref: 'i41', code: '41', title: 'Товары, продукция', amount: 0.4 },
  ],
  loans: [
    { contractRef: 'l1', kind: 'КредитПолученный', principal: -500, interest: 15 },
    { contractRef: 'l2', kind: 'КредитПолученный', principal: 95, interest: 0 },
  ],
  dividends: [{ year: 2025, amount: 0 }, { year: 2026, amount: 0 }],
  error: null,
};

describe('«Хватит ли денег» on live data', () => {
  it('counts money and fresh settlements against all outstanding obligations', () => {
    const r = buildLiquidity(base);
    expect(r.assets.map((l) => [l.key, l.amount])).toEqual([
      ['cash', 400], ['customers', 200], ['otherReceivable', 20], ['supplierAdvances', 80],
    ]);
    // Займы — только наш долг: переплата по второму договору и уплаченные проценты — в «не закрыто».
    expect(r.liabilities.map((l) => [l.key, l.amount])).toEqual([
      ['suppliers', 350], ['customerAdvances', 900], ['otherPayable', 10], ['loans', 500], ['payroll', 30], ['taxes', 70], ['accountable', 5],
    ]);
    expect(r.totals).toEqual({ cash: 400, quick: 620, current: 700, debts: 1865, workingCapital: -1165 });
    expect(r.ratios).toEqual({ absolute: 0.21, quick: 0.33, current: 0.38 });
    expect(r.noAccruals).toBe(false);
  });

  it('сохраняет обязательство при переходе долга в старший интервал', () => {
    const report = (byAge: number[]) => buildLiquidity({ ...base,
      debts: { rows: [row('payable', 'suppliers', byAge)], missing: [] },
    });
    const recent = report([30, 0, 0, 0]);
    const old = report([0, 0, 0, 30]);
    expect(old.ratios).toEqual(recent.ratios);
    expect(old.totals.debts).toBe(recent.totals.debts);
    expect(old.issues.find((issue) => issue.key === 'stale:payable')?.amount).toBe(30);
  });

  it('counts loans we issued as ours, not as overpaid credit', () => {
    const r = buildLiquidity({ ...base, loans: [
      { contractRef: 'l1', kind: 'КредитПолученный', principal: -500, interest: 0 },
      { contractRef: 'l3', kind: 'ДоговорЗаймаСотруднику', principal: 60, interest: 4 },
    ] });
    expect(r.assets.find((l) => l.key === 'loansGiven')?.amount).toBe(64);
    expect(r.totals.current).toBe(764);
    expect(r.issues.some((i) => i.key === 'loanOverpaid' || i.key === 'loanInterest')).toBe(false);
  });

  it('lists what is not closed in 1C, largest first, with what to do', () => {
    const r = buildLiquidity(base);
    expect(r.issues.map((i) => [i.key, i.amount])).toEqual([
      ['payrollPaid', 6900], ['inventory:20', 4700], ['inventory:10', 4600], ['accountable', 2400], ['taxesPaid', 1250],
      ['stale:receivable', 1200], ['stale:payable', 760], ['loanOverpaid', 95], ['loanInterest', 15],
    ]);
    expect(r.issues.find((i) => i.key === 'inventory:20')?.action).toMatch(/себестоимост/);
    expect(r.issues.find((i) => i.key === 'payrollPaid')?.action).toMatch(/начислени/i);
    expect(r.issuesTotal).toBe(21920);
  });

  it('gives no ratios without debts or money, and names what was not read', () => {
    const none = buildLiquidity({ ...base, cash: null, payroll: null, debts: null });
    expect(none.ratios).toEqual({ absolute: null, quick: null, current: null });
    expect(none.totals.cash).toBeNull();
    // Зарплата не прочитана — сказать «в 1С её не начисляют» нельзя.
    expect(none.noAccruals).toBe(false);
    // Не прочитаны кредиты — долги занижены, и коэффициенты выглядели бы лучше, чем есть.
    expect(buildLiquidity({ ...base, loans: null }).ratios.absolute).toBeNull();
    // Запасы в коэффициенты не входят — без них считаем.
    expect(buildLiquidity({ ...base, inventory: null }).ratios.absolute).toBe(0.21);
    expect(buildLiquidity({ ...base, payroll: [{ ref: 'a', amount: -1 }], taxes: [] }).noAccruals).toBe(true);
    expect(none.missing).toEqual(['остатки денег', 'расчёты с контрагентами', 'расчёты с персоналом']);
    const noDebts = buildLiquidity({
      ...base, debts: { rows: [], missing: [] }, payroll: [], taxes: [], accountable: [], loans: [],
    });
    expect(noDebts.totals.debts).toBe(0);
    expect(noDebts.ratios.absolute).toBeNull();
    const partial = buildLiquidity({ ...base, debts: { rows: [], missing: ['suppliers'] } });
    expect(partial.missing).toEqual(['расчёты с поставщиками']);
  });
});

describe('dividends from cash flow items', () => {
  const DIV = 'aaaaaaaa-0000-4000-8000-000000000031', OTHER = 'aaaaaaaa-0000-4000-8000-000000000032';
  const FACT = 'aaaaaaaa-0000-4000-8000-000000000033', PLAN = 'aaaaaaaa-0000-4000-8000-000000000034';
  const items = new Map<string, OnecCatalogItem>([
    [DIV, { ref: DIV, title: 'Выплата дивидендов', parentRef: null, isFolder: false, predefined: null }],
    [OTHER, { ref: OTHER, title: 'Оплата поставщикам', parentRef: null, isFolder: false, predefined: null }],
  ]);
  const scenarios: OnecCatalogItem[] = [
    { ref: FACT, title: 'Фактический', parentRef: null, isFolder: false, predefined: 'Фактический' },
    { ref: PLAN, title: 'План', parentRef: null, isFolder: false, predefined: null },
  ];
  const mv = (itemRef: string, outcome: number, scenarioRef: string | null = null): OnecMoneyMovement =>
    ({ itemRef, place: { ref: null, kind: 'bank' }, party: { ref: null, catalog: null }, scenarioRef, income: 0, outcome });

  it('sums fact payments on dividend items per year, without plans', () => {
    expect(dividendsOf([
      { year: 2025, movements: [mv(DIV, 100), mv(OTHER, 999), mv(DIV, 50, PLAN)] },
      { year: 2026, movements: [] },
    ], items, scenarios)).toEqual([{ year: 2025, amount: 100 }, { year: 2026, amount: 0 }]);
  });
});

describe('inventory rows', () => {
  it('takes account codes from the chart of accounts and keeps the ref when it is not there', () => {
    const accounts = new Map([['a20', { code: '20', title: 'Незавершенное производство' }]]);
    const rows = inventoryRows([{ ref: 'a20', amount: 5 }, { ref: 'x', amount: 7 }, { ref: null, amount: 1 }], accounts);
    expect(rows).toEqual([
      { ref: 'a20', code: '20', title: 'Незавершенное производство', amount: 5 },
      { ref: 'x', code: null, title: null, amount: 7 }, { ref: null, code: null, title: null, amount: 1 },
    ]);
    const r = buildLiquidity({ ...base, inventory: inventoryRows([{ ref: 'x', amount: 7 }, { ref: 'y', amount: 8 }], null) });
    const keys = r.issues.filter((i) => i.key.startsWith('inventory:')).map((i) => [i.key, i.title]);
    expect(keys).toEqual([
      ['inventory:y', 'Запасы на счёте учёта (название не получено)'], ['inventory:x', 'Запасы на счёте учёта (название не получено)'],
    ]);
  });
});
