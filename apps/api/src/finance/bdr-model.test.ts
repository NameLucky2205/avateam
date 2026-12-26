import { describe, expect, it } from 'vitest';
import { buildBdr, elapsedMonths, monthPeriod, type BdrArticle } from './bdr-model.js';

// Собственный БДР (GitLab #208): факт из 1С и план владельца сводятся в строки
// по статьям управленческого плана счетов и месяцам, с итогами и прибылью.

const REVENUE = 'aaaaaaaa-0000-4000-8000-000000000001';
const MIXED = 'aaaaaaaa-0000-4000-8000-000000000002';
const RENT = 'aaaaaaaa-0000-4000-8000-000000000003';
const articles = new Map<string, BdrArticle>([
  [REVENUE, { ref: REVENUE, code: '90.1', title: 'Выручка' }],
  [MIXED, { ref: MIXED, code: '91', title: 'Прочие доходы и расходы' }],
  [RENT, { ref: RENT, code: '10', title: 'Аренда' }],
]);
const at = (iso: string) => iso;

describe('сборка БДР', () => {
  const report = buildBdr({
    year: 2026,
    fact: [
      { month: 9, fetchedAt: at('2026-10-27T05:00:00.000Z'), rows: [
        { accountRef: REVENUE, income: 1_000_000, expense: 0 },
        { accountRef: MIXED, income: 50_000, expense: 20_000 },
      ] },
      { month: 10, fetchedAt: at('2026-10-27T04:00:00.000Z'), rows: [
        { accountRef: REVENUE, income: 1_200_000.555, expense: 0 },
      ] },
    ],
    plan: [
      { section: 'income', articleRef: REVENUE, articleTitle: 'Выручка', month: 10, amount: 1_500_000 },
      { section: 'expense', articleRef: RENT, articleTitle: 'Аренда', month: 10, amount: 300_000 },
      { section: 'expense', articleRef: RENT, articleTitle: 'Аренда', month: 11, amount: 0 },
    ],
    articles,
  });

  it('счёт с оборотами и доходов, и расходов даёт две строки', () => {
    expect(report.rows.filter((r) => r.ref === MIXED).map((r) => [r.section, r.factTotal])).toEqual([
      ['income', 50_000], ['expense', 20_000],
    ]);
  });

  it('статья только с планом — тоже строка; план 0 и «не вводили» различаются', () => {
    const rent = report.rows.find((r) => r.ref === RENT && r.section === 'expense')!;
    expect(rent.fact.every((v) => v === 0)).toBe(true);
    expect(rent.plan[9]).toBe(300_000);
    expect(rent.plan[10]).toBe(0);
    expect(rent.plan[0]).toBeNull();
    expect(rent.planTotal).toBe(300_000);
  });

  it('копейки округляются, строки идут по коду счёта как по числу', () => {
    const revenue = report.rows.find((r) => r.ref === REVENUE)!;
    expect(revenue.fact[9]).toBe(1_200_000.56);
    expect(report.rows.map((r) => r.code)).toEqual(['10', '90.1', '91', '91']);
  });

  it('итоги разделов и прибыль — по месяцам и за год', () => {
    expect(report.income.fact[8]).toBe(1_050_000);
    expect(report.income.factTotal).toBe(2_250_000.56);
    expect(report.expense.factTotal).toBe(20_000);
    expect(report.profit.fact[8]).toBe(1_030_000);
    expect(report.profit.plan[9]).toBe(1_200_000);
    expect(report.profit.planTotal).toBe(1_200_000);
  });

  it('«данные 1С на» — самая старая отметка среди полученных месяцев', () => {
    expect(report.factMonths).toEqual([9, 10]);
    expect(report.factAsOf).toBe('2026-10-27T04:00:00.000Z');
  });

  it('без статей 1С название берётся из плана, а без него — по ссылке', () => {
    const r = buildBdr({
      year: 2026, articles: new Map(), fact: [{ month: 1, fetchedAt: at('2026-01-31T00:00:00Z'),
        rows: [{ accountRef: REVENUE, income: 1, expense: 0 }] }],
      plan: [{ section: 'expense', articleRef: RENT, articleTitle: 'Аренда офиса', month: 2, amount: 5 }],
    });
    expect(r.rows.map((x) => x.title).sort()).toEqual(['Аренда офиса', 'Счёт aaaaaaaa']);
  });
});

describe('месяцы и границы периода', () => {
  it('наступившие месяцы: прошлый год — все, текущий — по сегодняшний, будущий — ни одного', () => {
    expect(elapsedMonths(2025, { year: 2026, month: 10 })).toHaveLength(12);
    expect(elapsedMonths(2026, { year: 2026, month: 10 })).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(elapsedMonths(2027, { year: 2026, month: 10 })).toEqual([]);
  });

  it('месяц для 1С — с первого числа 00:00 до последнего 23:59:59, февраль високосного года', () => {
    const p = monthPeriod(2028, 2);
    expect(p.from.toISOString()).toBe('2028-02-01T00:00:00.000Z');
    expect(p.to.toISOString()).toBe('2028-02-29T23:59:59.000Z');
  });
});
