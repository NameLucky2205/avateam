import { describe, expect, it } from 'vitest';
import { monthYearLabel } from './month-label';

/**
 * Жучок №211, п. 2: мини-календарь писал «Октября 2026 г.» — родительный падеж
 * от Intl в части браузеров. Заголовок месяца — именительный: «Октябрь 2026».
 */
describe('monthYearLabel', () => {
  it('месяц в именительном падеже с заглавной и годом', () => {
    expect(monthYearLabel(new Date(2026, 9, 19))).toBe('Октябрь 2026');
    expect(monthYearLabel(new Date(2027, 0, 1))).toBe('Январь 2027');
  });

  it('без года — только месяц', () => {
    expect(monthYearLabel(new Date(2026, 4, 9), false)).toBe('Май');
  });
});
