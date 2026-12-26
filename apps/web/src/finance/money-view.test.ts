import { describe, expect, it } from 'vitest';
import { columnLabel, monthTitle, periodLabel, periodLength, presetPeriod, shiftMonth, staleHint } from './money-view';

describe('периоды и подписи вкладки «Деньги»', () => {
  it('сдвигает месяц через границу года', () => {
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2025-12', 1)).toBe('2026-01');
    expect(shiftMonth('2026-10', -11)).toBe('2025-11');
  });

  it('подписывает месяцы и периоды по-русски', () => {
    expect(columnLabel('2026-10')).toBe('окт 26');
    expect(monthTitle('2025-11')).toBe('ноя 2025');
    expect(periodLabel({ from: '2026-01', to: '2026-10' })).toBe('янв – окт 2026');
    expect(periodLabel({ from: '2025-11', to: '2026-10' })).toBe('ноя 2025 – окт 2026');
    expect(periodLabel({ from: '2026-03', to: '2026-03' })).toBe('мар 2026');
  });

  it('готовые периоды: этот год, последние 12 месяцев, прошлый год', () => {
    const today = new Date(2026, 9, 29);
    expect(presetPeriod('year', today)).toEqual({ from: '2026-01', to: '2026-12' });
    expect(presetPeriod('last12', today)).toEqual({ from: '2025-11', to: '2026-10' });
    expect(presetPeriod('prevYear', today)).toEqual({ from: '2025-01', to: '2025-12' });
  });

  it('считает длину периода и отвергает неверный', () => {
    expect(periodLength({ from: '2025-11', to: '2026-10' })).toBe(12);
    expect(periodLength({ from: '2026-05', to: '2026-04' })).toBe(0);
    expect(periodLength({ from: '2026-5', to: '2026-06' })).toBe(0);
  });

  it('предупреждает об отставших счетах только когда период доходит до сегодня', () => {
    const period = { from: '2026-01', to: '2026-12' };
    expect(staleHint('2026-10', period, '2026-10')).toBe('');
    expect(staleHint('2026-09', period, '2026-10')).toBe('');
    expect(staleHint('2026-08', period, '2026-10')).toBe('движения нет с авг 2026');
    expect(staleHint(null, period, '2026-10')).toBe('за период движения нет');
    expect(staleHint('2025-03', { from: '2025-01', to: '2025-12' }, '2026-10')).toBe('');
  });
});
