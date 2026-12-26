// GitLab #110 (жучок №214): «весь день» — дата, а не момент. Событие «весь
// день 20.10», созданное в Якутске, после смены пояса на Москву показывалось
// 19.10: 20.10 00:00 Якутска = 19.10 18:00 МСК.
import { describe, expect, it } from 'vitest';
import { zonedParts } from '@avateam/shared';
import { allDayContainer, allDayDate, allDayLocalStart, localizeAllDay } from '../calendar/all-day.js';

/** Как сохранялось до исправления: 20.10.2026 00:00 по Якутску. */
const YAKUTSK_MIDNIGHT = '2026-10-19T15:00:00.000Z';

describe('дата all-day из хранимого момента', () => {
  it('прежняя «местная полночь» любого пояса от −12 до +12 — своя дата', () => {
    expect(allDayDate(YAKUTSK_MIDNIGHT)).toEqual({ year: 2026, month: 10, day: 20 });
    expect(allDayDate('2026-10-20T04:00:00.000Z')).toEqual({ year: 2026, month: 10, day: 20 }); // Нью-Йорк
    expect(allDayDate('2026-10-19T12:00:00.000Z')).toEqual({ year: 2026, month: 10, day: 20 }); // Камчатка +12
    expect(allDayDate('2026-10-20T00:00:00.000Z')).toEqual({ year: 2026, month: 10, day: 20 }); // контейнер
  });
  it('мусор — null', () => {
    expect(allDayDate('не дата')).toBeNull();
  });
});

describe('что хранить', () => {
  it('полночь UTC даты, выбранной в календаре', () => {
    expect(allDayContainer(YAKUTSK_MIDNIGHT, 'Asia/Yakutsk')).toBe('2026-10-20T00:00:00.000Z');
    expect(allDayContainer('2026-10-20T04:00:00.000Z', 'America/New_York')).toBe('2026-10-20T00:00:00.000Z');
  });
  it('пояс сервера разошёлся с календарём клиента — дата всё равно та, что выбрана', () => {
    expect(allDayContainer(YAKUTSK_MIDNIGHT, 'UTC')).toBe('2026-10-20T00:00:00.000Z');
  });
  it('+13 (Тонга) — точнее округления: дата по поясу', () => {
    expect(allDayContainer('2026-10-19T11:00:00.000Z', 'Pacific/Tongatapu')).toBe('2026-10-20T00:00:00.000Z');
  });
});

describe('что показать', () => {
  it('сменили пояс Якутск → Москва: событие остаётся 20.10 (было 19.10)', () => {
    const shown = allDayLocalStart(YAKUTSK_MIDNIGHT, 'Europe/Moscow');
    expect(zonedParts(new Date(shown), 'Europe/Moscow')).toMatchObject({ year: 2026, month: 10, day: 20, hour: 0, minute: 0 });
    expect(allDayLocalStart('2026-10-20T00:00:00.000Z', 'Asia/Yakutsk')).toBe(YAKUTSK_MIDNIGHT);
  });
  it('встречу со временем не трогаем; конец all-day — тоже датой', () => {
    const timed = { startAt: YAKUTSK_MIDNIGHT, endAt: null, allDay: false };
    expect(localizeAllDay(timed, 'Europe/Moscow')).toBe(timed);
    expect(localizeAllDay({ startAt: '2026-10-20T00:00:00.000Z', endAt: '2026-10-21T00:00:00.000Z', allDay: true }, 'Asia/Yakutsk'))
      .toEqual({ startAt: '2026-10-19T15:00:00.000Z', endAt: '2026-10-20T15:00:00.000Z', allDay: true });
  });
  it('сутки, которых в поясе нет (Apia 30.12.2011), — как хранится, без исключения', () => {
    expect(allDayLocalStart('2011-12-30T00:00:00.000Z', 'Pacific/Apia')).toBe('2011-12-30T00:00:00.000Z');
  });
});
