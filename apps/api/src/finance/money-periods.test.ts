import { describe, expect, it } from 'vitest';
import { isElapsed, lastMonths, monthRange, parseMonth } from './money-periods.js';

describe('money report periods', () => {
  it('lists months across the year boundary', () => {
    expect(monthRange('2025-11', '2026-02').map((m) => m.key)).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
    expect(monthRange('2026-03', '2026-03')).toEqual([{ year: 2026, month: 3, key: '2026-03' }]);
  });

  it('rejects bad formats, reversed ranges and more than two years', () => {
    expect(() => monthRange('2026-13', '2026-12')).toThrow('ГГГГ-ММ');
    expect(() => monthRange('2026-1', '2026-12')).toThrow('ГГГГ-ММ');
    expect(() => monthRange('2026-05', '2026-04')).toThrow('Конец периода раньше начала');
    expect(() => monthRange('2024-01', '2026-01')).toThrow('длиннее 24');
    // Годы до 2000: Date.UTC сделал бы из 0050 — 1950.
    expect(() => monthRange('0050-01', '0050-12')).toThrow('ГГГГ-ММ');
    expect(() => monthRange('2101-01', '2101-02')).toThrow('ГГГГ-ММ');
    expect(monthRange('2024-02', '2026-01')).toHaveLength(24);
    expect(parseMonth('2026-10')).toEqual({ year: 2026, month: 10 });
  });

  it('gives the last twelve months ending with the current one, and knows which have come', () => {
    expect(lastMonths({ year: 2026, month: 10 }, 12).map((m) => m.key)[0]).toBe('2025-11');
    expect(lastMonths({ year: 2026, month: 1 }, 12).map((m) => m.key)).toEqual([
      '2025-02', '2025-03', '2025-04', '2025-05', '2025-06', '2025-07', '2025-08', '2025-09', '2025-10', '2025-11', '2025-12', '2026-01',
    ]);
    expect(isElapsed({ year: 2026, month: 10 }, { year: 2026, month: 10 })).toBe(true);
    expect(isElapsed({ year: 2026, month: 11 }, { year: 2026, month: 10 })).toBe(false);
  });
});
