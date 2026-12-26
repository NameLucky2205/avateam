import { describe, expect, it } from 'vitest';
import { reportWindows, reportChange } from '@avateam/shared';

describe('период отчёта и сравнение (#60757)', () => {
  it('включает последний день пользовательского периода в поясе организации', () => {
    expect(reportWindows({ preset: 'custom', from: '2026-10-01', to: '2026-10-31', compare: true }, 'Asia/Yakutsk')).toEqual({
      current: { dateFrom: '2026-09-30T15:00:00.000Z', dateTo: '2026-10-31T15:00:00.000Z' },
      previous: { dateFrom: '2026-08-30T15:00:00.000Z', dateTo: '2026-09-30T15:00:00.000Z' },
    });
  });
  it('сравнивает месяц с календарным предыдущим месяцем', () => {
    const windows = reportWindows({ preset: 'month', compare: true }, 'UTC', new Date('2026-03-15T12:00:00Z'));
    expect(windows.previous).toEqual({ dateFrom: '2026-02-01T00:00:00.000Z', dateTo: '2026-03-01T00:00:00.000Z' });
  });
  it('сохраняет календарный день при переводе часов', () => {
    const windows = reportWindows({ preset: 'custom', from: '2026-03-08', to: '2026-03-08' }, 'America/New_York');
    expect(windows.current).toEqual({ dateFrom: '2026-03-08T05:00:00.000Z', dateTo: '2026-03-09T04:00:00.000Z' });
  });
  it('отклоняет несуществующую дату и обратный диапазон', () => {
    expect(() => reportWindows({ preset: 'custom', from: '2026-02-30', to: '2026-03-01' }, 'UTC')).toThrow();
    expect(() => reportWindows({ preset: 'custom', from: '2026-03-02', to: '2026-03-01' }, 'UTC')).toThrow();
  });
  it('не выдаёт бесконечный процент при нуле в предыдущем периоде', () => {
    expect(reportChange(10, 0)).toEqual({ delta: 10, percent: null });
    expect(reportChange(120, 100)).toEqual({ delta: 20, percent: 20 });
  });
});
