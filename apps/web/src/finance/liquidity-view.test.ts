import { describe, expect, it } from 'vitest';
import { issuesText, percent, tone } from './liquidity-view';

describe('«Хватит ли денег» labels', () => {
  it('shows ratios as percents and compares them with the usual norm', () => {
    expect([percent(0.28), percent(2.7), percent(null)]).toEqual(['28%', '270%', '—']);
    expect([tone(0.28, 0.2), tone(0.1, 0.2), tone(null, 0.2)]).toEqual(['ok', 'low', 'none']);
  });
  it('turns the not-closed list into a message for the accountant', () => {
    const text = issuesText([
      { key: 'payrollPaid', title: 'Зарплата выплачена без начислений', amount: 69572000, action: 'Провести начисления зарплаты' },
    ], '2026-10-29', (v) => String(Math.round(v)));
    expect(text).toBe('Что не закрыто в 1С на 29.10.2026:\n1. Зарплата выплачена без начислений — 69572000 ₽. Провести начисления зарплаты.');
  });
});
