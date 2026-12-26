import { describe, expect, it } from 'vitest';
import type { MoneyReport, MoneyRow } from './money-model.js';
import { buildMoneyPlan } from './money-plan-model.js';
import { fillCells } from './plan-fill.js';

const IN = 'aaaaaaaa-0000-4000-8000-000000000041', OUT = 'aaaaaaaa-0000-4000-8000-000000000042';
const NEW = 'aaaaaaaa-0000-4000-8000-000000000043';
const COLUMNS = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`);
const by = (pairs: Record<number, number>) => COLUMNS.map((_, i) => pairs[i + 1] ?? 0);
const row = (section: MoneyRow['section'], ref: string | null, title: string, byMonth: number[], group: string | null = null): MoneyRow =>
  ({ section, ref, catalog: null, title, group, byMonth, total: byMonth.reduce((s, v) => s + v, 0) });
const money = (rows: MoneyRow[], months = COLUMNS.slice(0, 10)): MoneyReport => ({
  source: 'money', columns: COLUMNS, months, by: 'item', asOf: '2026-11-07T10:00:00.000Z', accounts: [], balanceTotal: null,
  rows, income: [], outcome: [], net: [], transfers: [], planExcluded: [], error: null,
});

describe('money plan next to fact from 1C', () => {
  it('месяц с непроверенными статьями не попадает в факт и не меняет план', () => {
    const rowData = row('income', IN, 'Продажи', by({ 1: 40, 2: 100 }));
    const r = buildMoneyPlan({
      year: 2026, money: { ...money([rowData], COLUMNS.slice(0, 2)), incompleteMonths: ['2026-02'], error: 'Нет статьи' },
      plan: [{ section: 'income', articleRef: IN, articleTitle: 'Продажи', month: 2, amount: 125 }],
    });
    expect(r.factMonths).toEqual([1]);
    expect(r.income.factTotal).toBe(40);
    expect(r.income.planTotal).toBe(125);
    expect(r.factError).toBe('Нет статьи');
  });
  it('puts plan next to fact by item and month, outflows as expenses, transfers aside', () => {
    const r = buildMoneyPlan({
      year: 2026,
      money: money([
        row('income', IN, 'Оплата от покупателей', by({ 1: 100, 2: 50 }), 'Поступления'),
        row('outcome', OUT, 'Зарплата', by({ 1: 40 })),
        row('outcome', null, 'Без статьи', by({ 2: 5 })),
        row('transfer', 'aaaaaaaa-0000-4000-8000-000000000044', 'Перемещение', by({ 1: 999 })),
      ]),
      plan: [
        { section: 'income', articleRef: IN, articleTitle: 'Оплата от покупателей', month: 1, amount: 120 },
        { section: 'expense', articleRef: NEW, articleTitle: 'Аренда', month: 12, amount: 30 },
      ],
    });
    expect(r.rows.map((x) => [x.section, x.title, x.code, x.factTotal, x.planTotal])).toEqual([
      ['income', 'Оплата от покупателей', 'Поступления', 150, 120],
      ['expense', 'Зарплата', '', 40, 0], ['expense', 'Аренда', '', 0, 30], ['expense', 'Без статьи', '', 5, 0],
    ]);
    expect(r.rows[0]?.plan.slice(0, 2)).toEqual([120, null]);
    expect(r.income).toEqual({ fact: by({ 1: 100, 2: 50 }), plan: by({ 1: 120 }), factTotal: 150, planTotal: 120 });
    expect(r.profit.factTotal).toBe(105);
    expect(r.profit.planTotal).toBe(90);
    expect(r.factMonths).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(r.factAsOf).toBe('2026-11-07T10:00:00.000Z');
  });

  it('matches plan and fact by item reference regardless of letter case', () => {
    const r = buildMoneyPlan({
      year: 2026, money: money([row('income', IN.toUpperCase(), 'Оплата от покупателей', by({ 1: 100 }))]),
      plan: [{ section: 'income', articleRef: IN, articleTitle: 'Оплата от покупателей', month: 1, amount: 90 }],
    });
    expect(r.rows.map((x) => [x.ref, x.factTotal, x.planTotal])).toEqual([[IN, 100, 90]]);
  });

  it('shows the plan alone when 1C is not available', () => {
    const r = buildMoneyPlan({
      year: 2026, money: null, error: 'Подключение к 1С не настроено',
      plan: [{ section: 'income', articleRef: IN, articleTitle: 'Оплата от покупателей', month: 3, amount: 10 }],
    });
    expect(r.rows).toHaveLength(1);
    expect(r.factMonths).toEqual([]);
    expect(r.factError).toBe('Подключение к 1С не настроено');
  });
});

describe('fill a plan from last year', () => {
  it('takes months with turnover from a ruble, only for rows with a 1C reference', () => {
    expect(fillCells([
      { section: 'income', ref: IN, title: 'Оплата от покупателей', fact: by({ 1: 100.004, 2: 0.4, 12: 7 }) },
      { section: 'expense', ref: '', title: 'Без статьи', fact: by({ 1: 50 }) },
    ])).toEqual([
      { section: 'income', ref: IN, title: 'Оплата от покупателей', month: 1, amount: 100 },
      { section: 'income', ref: IN, title: 'Оплата от покупателей', month: 12, amount: 7 },
    ]);
  });
});
