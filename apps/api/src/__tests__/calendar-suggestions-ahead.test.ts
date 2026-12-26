import { describe, expect, it } from 'vitest';
import { stillAhead } from '../calendar/suggestions.js';

/** Жучок №209: прошедшая встреча в «Предложения» не попадает. */
describe('stillAhead', () => {
  const now = new Date('2026-10-19T08:00:00.000Z');

  it('будущая и сегодняшняя (в пределах полусуток назад) — предлагаем', () => {
    expect(stillAhead({ startAt: '2026-10-20T14:00:00.000Z', endAt: null }, now)).toBe(true);
    expect(stillAhead({ startAt: '2026-10-19T00:00:00.000Z', endAt: null }, now)).toBe(true);
  });

  it('прошедшая — нет; идущая сейчас (конец впереди) — да', () => {
    expect(stillAhead({ startAt: '2026-10-15T10:32:00.000Z', endAt: null }, now)).toBe(false);
    expect(stillAhead({ startAt: '2026-10-18T10:00:00.000Z', endAt: '2026-10-19T09:00:00.000Z' }, now)).toBe(true);
  });

  it('сегодняшнее событие на весь день без конца не пропадает после полудня', () => {
    const afternoon = new Date('2026-10-19T15:00:00.000Z');
    expect(stillAhead({ startAt: '2026-10-19T00:00:00.000Z', endAt: null, allDay: true }, afternoon)).toBe(true);
    expect(stillAhead({ startAt: '2026-10-17T00:00:00.000Z', endAt: null, allDay: true }, afternoon)).toBe(false);
  });

  it('без времени (только ссылка на площадку) — решает человек', () => {
    expect(stillAhead({ startAt: null, endAt: null }, now)).toBe(true);
  });
});
