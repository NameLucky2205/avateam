import { describe, it, expect } from 'vitest';
import { hasDateOnly, isDateOnlyDue, normalizeRecordDate, withZonedDates } from '../record-dates.js';

/**
 * Дата без времени — день в поясе организации, а не полночь UTC.
 * Жучок №137: срок «2026-09-09» показывался в Якутске как «09.09 09:00»;
 * жучок №184: быстрое создание без даты ставило «сегодня 09:00» — и задача
 * становилась просроченной в девять утра.
 */
describe('дата записи без времени', () => {
  it('срок — 23:59 этого дня в поясе организации', () => {
    expect(normalizeRecordDate('2026-09-09', 'due', 'Asia/Yakutsk')).toBe('2026-09-09T14:59:00.000Z');
    expect(normalizeRecordDate('2026-09-09', 'due', 'Europe/Moscow')).toBe('2026-09-09T20:59:00.000Z');
  });
  it('начало — 00:00 этого дня в поясе организации', () => {
    expect(normalizeRecordDate('2026-09-09', 'start', 'Asia/Yakutsk')).toBe('2026-09-08T15:00:00.000Z');
  });
  it('время, выбранное человеком, не трогаем', () => {
    expect(normalizeRecordDate('2026-10-18T09:00:00+09:00', 'due', 'Asia/Yakutsk')).toBe('2026-10-18T09:00:00+09:00');
    expect(normalizeRecordDate('2026-10-18T00:00:00.000Z', 'due', 'Asia/Yakutsk')).toBe('2026-10-18T00:00:00.000Z');
  });
  it('очистка и «не передано» проходят как есть', () => {
    expect(normalizeRecordDate(null, 'due', 'Asia/Yakutsk')).toBeNull();
    expect(normalizeRecordDate(undefined, 'due', 'Asia/Yakutsk')).toBeUndefined();
    expect(normalizeRecordDate('', 'due', 'Asia/Yakutsk')).toBe('');
  });
  it('пояс нужен, только когда есть дата без времени', () => {
    expect(hasDateOnly({ dueAt: '2026-10-18' })).toBe(true);
    expect(hasDateOnly({ startAt: ' 2026-10-18 ', dueAt: null })).toBe(true);
    expect(hasDateOnly({ dueAt: '2026-10-18T09:00:00+09:00' })).toBe(false);
    expect(hasDateOnly({})).toBe(false);
  });
  it('копия ввода: остальные поля и отсутствующие даты не меняются', () => {
    const input = { title: 'Задача', dueAt: '2026-10-18' };
    const out = withZonedDates(input, 'Asia/Yakutsk');
    expect(out).toEqual({ title: 'Задача', dueAt: '2026-10-18T14:59:00.000Z' });
    expect(out).not.toBe(input);
    expect(input.dueAt).toBe('2026-10-18');
    expect('startAt' in out).toBe(false);
    const untouched: { title: string; dueAt?: string | null } = { title: 'Без дат' };
    expect(withZonedDates(untouched, 'Asia/Yakutsk')).toBe(untouched);
  });
});

describe('isDateOnlyDue — срок датой без времени (GitLab #117, #328)', () => {
  it('только 23:59 в поясе смотрящего — «весь день»', () => {
    const dueEnd = normalizeRecordDate('2026-10-19', 'due', 'Asia/Yakutsk') as string;
    expect(isDateOnlyDue(dueEnd, 'Asia/Yakutsk')).toBe(true);
    expect(isDateOnlyDue(new Date(dueEnd), 'Asia/Yakutsk')).toBe(true);
  });
  it('21:00 Якутск (12:00 UTC), 00:00 местного времени и любое другое выбранное время — не «весь день»', () => {
    // 12:00 UTC = 21:00 Asia/Yakutsk — реальный вечерний дедлайн, не «весь день»
    expect(isDateOnlyDue('2026-10-21T12:00:00.000Z', 'Asia/Yakutsk')).toBe(false);
    // 00:00 местного времени можно явно выбрать в datetime-local — не «весь день»
    expect(isDateOnlyDue('2026-10-20T15:00:00.000Z', 'Asia/Yakutsk')).toBe(false); // 21.10 00:00 Якутск
    expect(isDateOnlyDue('2026-10-19T00:00:00.000Z', 'Asia/Yakutsk')).toBe(false); // 09:00 Якутск
    expect(isDateOnlyDue('2026-10-19T14:58:00.000Z', 'Asia/Yakutsk')).toBe(false); // 23:58
    expect(isDateOnlyDue('2026-10-20T15:01:00.000Z', 'Asia/Yakutsk')).toBe(false); // 00:01 Якутск
  });
  it('23:59 считается в поясе того, кто смотрит, и мусор — не дата', () => {
    expect(isDateOnlyDue('2026-10-19T14:59:00.000Z', 'Europe/Moscow')).toBe(false); // 17:59 МСК
    expect(isDateOnlyDue('2026-10-19T20:59:00.000Z', 'Europe/Moscow')).toBe(true); // 23:59 МСК
    expect(isDateOnlyDue('не дата', 'Asia/Yakutsk')).toBe(false);
  });
});
