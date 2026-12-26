import { describe, expect, it } from 'vitest';
import { cellValue, emptyRow, parseAmountInput, varianceTone, withPlanCell } from './bdr-view';
import type { BdrReport } from '../api';

const zeros = () => Array.from({ length: 12 }, () => 0);
const totals = () => ({ fact: zeros(), plan: zeros(), factTotal: 0, planTotal: 0 });

function report(): BdrReport {
  const revenue = { ...emptyRow('income', 'r1', '90.1', 'Выручка'), fact: zeros().map((_, i) => (i === 9 ? 1000 : 0)), factTotal: 1000 };
  return {
    year: 2026, rows: [revenue], income: { ...totals(), fact: revenue.fact, factTotal: 1000 },
    expense: totals(), profit: { ...totals(), fact: revenue.fact, factTotal: 1000 },
    factMonths: [10], factAsOf: null, factError: null,
  };
}

describe('ячейки БДР', () => {
  it('факт, план (null — не вводили) и отклонение от плана', () => {
    expect(cellValue(1000, null, 'fact')).toBe(1000);
    expect(cellValue(1000, null, 'plan')).toBeNull();
    expect(cellValue(1000, 0, 'plan')).toBe(0);
    expect(cellValue(1000, 1500, 'variance')).toBe(-500);
    expect(cellValue(1000, null, 'variance')).toBeNull();
  });

  it('доходов меньше плана — плохо, расходов меньше плана — хорошо', () => {
    expect(varianceTone('income', -500)).toBe('bad');
    expect(varianceTone('expense', -500)).toBe('good');
    expect(varianceTone('profit', 10)).toBe('good');
    expect(varianceTone('expense', 0)).toBe('none');
    expect(varianceTone('income', null)).toBe('none');
  });
});

describe('ввод плана', () => {
  it('понимает пробелы, запятую, знак рубля; пусто — стереть план', () => {
    expect(parseAmountInput('1 500 000,50')).toBe(1_500_000.5);
    expect(parseAmountInput('1500000.5 ₽')).toBe(1_500_000.5);
    expect(parseAmountInput('-200')).toBe(-200);
    expect(parseAmountInput('0')).toBe(0);
    expect(parseAmountInput('  ')).toBeNull();
  });

  it('нечисло — ошибка, а не тихий ноль', () => {
    for (const bad of ['abc', '1,2,3', '10.123', '1e5']) expect(() => parseAmountInput(bad)).toThrow();
  });

  it('правка ячейки пересчитывает строку, итог раздела и прибыль, не трогая исходный отчёт', () => {
    const before = report();
    const after = withPlanCell(before, { section: 'income', ref: 'r1', code: '90.1', title: 'Выручка', monthIndex: 9, amount: 1500 });
    expect(after.rows[0]!.plan[9]).toBe(1500);
    expect(after.rows[0]!.planTotal).toBe(1500);
    expect(after.income.planTotal).toBe(1500);
    expect(after.profit.plan[9]).toBe(1500);
    expect(before.rows[0]!.plan[9]).toBeNull();
    const withRent = withPlanCell(after, { section: 'expense', ref: 'x1', code: '26', title: 'Аренда', monthIndex: 9, amount: 400 });
    expect(withRent.rows.map((r) => r.title)).toEqual(['Выручка', 'Аренда']);
    expect(withRent.profit.plan[9]).toBe(1100);
    expect(withRent.profit.factTotal).toBe(1000);
  });
});
