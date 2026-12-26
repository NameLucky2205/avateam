import { describe, expect, it } from 'vitest';
import { rangeForPeriod } from './overview-range';

// Жучок №170: период «Сегодня» давал пустое окно [день; день), и графики не видели сделок за сегодня.
describe('окно графиков «Обзора»', () => {
  const now = new Date(2026, 9, 17, 19, 2); // 17.10.2026 19:02 по местному времени (суббота)
  const local = (y: number, m: number, d: number) => new Date(y, m, d).toISOString();

  it('«Сегодня» — от полуночи до полуночи следующего дня, конец исключительно', () => {
    expect(rangeForPeriod('today', now)).toEqual({ dateFrom: local(2026, 9, 17), dateTo: local(2026, 9, 18) });
    const { dateFrom, dateTo } = rangeForPeriod('today', now);
    expect(Date.parse(dateFrom) <= now.getTime() && now.getTime() < Date.parse(dateTo)).toBe(true);
  });

  it('неделя с понедельника — воскресенье входит целиком', () => {
    expect(rangeForPeriod('week', now)).toEqual({ dateFrom: local(2026, 9, 12), dateTo: local(2026, 9, 19) });
  });

  it('месяц и квартал — до первого дня следующего', () => {
    expect(rangeForPeriod('month', now)).toEqual({ dateFrom: local(2026, 9, 1), dateTo: local(2026, 10, 1) });
    expect(rangeForPeriod('quarter', now)).toEqual({ dateFrom: local(2026, 9, 1), dateTo: local(2027, 0, 1) });
  });
});
