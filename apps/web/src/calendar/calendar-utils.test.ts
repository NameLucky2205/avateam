import { describe, expect, it } from 'vitest';
import { capitalizeFirst, eventsCountLabel } from './calendar-utils';

describe('заголовок календаря (жучок №101)', () => {
  it('заглавная только первая буква: месяцы остаются строчными', () => {
    expect(capitalizeFirst('12 окт. — 18 окт. 2026 г.')).toBe('12 окт. — 18 окт. 2026 г.');
    expect(capitalizeFirst('октябрь 2026 г.')).toBe('Октябрь 2026 г.');
    expect(capitalizeFirst('пн, 12 октября')).toBe('Пн, 12 октября');
    expect(capitalizeFirst('')).toBe('');
  });
});

describe('число событий в шапке (жучок №123)', () => {
  it('слово согласуется с числом', () => {
    expect([0, 1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 101, 111].map(eventsCountLabel)).toEqual([
      '0 событий', '1 событие', '2 события', '4 события', '5 событий', '11 событий', '12 событий',
      '14 событий', '21 событие', '22 события', '25 событий', '101 событие', '111 событий',
    ]);
  });
});
