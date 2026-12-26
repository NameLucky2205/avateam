import { describe, expect, it } from 'vitest';
import {
  MAX_TIME_NOTE, assertDayTotal, assertNotFutureDay, formatDay, formatHours, validateTimeNote, zonedToday,
} from './time-rules.js';

/**
 * Учёт времени (QA 19.10.2026): GitLab #84 — 30 ч на день через неделю
 * принимались молча; GitLab #85 — POST без предела примечания, PATCH ≤ 500.
 */
describe('правила учёта времени', () => {
  it('будущий день — отказ с датой и подсказкой, сегодня и прошлое — можно', () => {
    expect(() => assertNotFutureDay('2026-10-26', '2026-10-19')).toThrow(/26\.10\.2026.*ещё не наступил/);
    expect(() => assertNotFutureDay('2026-10-19', '2026-10-19')).not.toThrow();
    expect(() => assertNotFutureDay('2026-10-01', '2026-10-19')).not.toThrow();
  });

  it('больше суток за день — отказ: сколько уже записано и сколько ещё можно', () => {
    expect(() => assertDayTotal(20 * 60, 10 * 60, '2026-10-26'))
      .toThrow('За 26.10.2026 уже записано 20 ч; с этой записью было бы 30 ч — больше суток. Можно добавить не больше 4 ч или выбрать другой день.');
    expect(() => assertDayTotal(24 * 60, 5, '2026-10-26')).toThrow(/Выберите другой день/);
  });

  it('ровно сутки за день — можно', () => {
    expect(() => assertDayTotal(14 * 60, 10 * 60, '2026-10-26')).not.toThrow();
  });

  it('отказ — 400, а не 500', () => {
    try { assertDayTotal(0, 25 * 60, '2026-10-26'); } catch (e) {
      expect((e as { status?: number }).status).toBe(400);
    }
  });

  it('примечание: предел один, длиннее — отказ, а не обрезка', () => {
    expect(validateTimeNote('  за ревью  ')).toBe('за ревью');
    expect(validateTimeNote(undefined)).toBe('');
    expect(validateTimeNote('я'.repeat(MAX_TIME_NOTE))).toHaveLength(MAX_TIME_NOTE);
    expect(() => validateTimeNote('я'.repeat(600))).toThrow(/не длиннее 500 символов, сейчас 600/);
  });

  it('«сегодня» — в поясе: в Якутске 19.10 наступает, когда в UTC ещё 18.10', () => {
    const at = new Date('2026-10-18T16:00:00.000Z');
    expect(zonedToday(at, 'Asia/Yakutsk')).toBe('2026-10-19');
    expect(zonedToday(at, 'UTC')).toBe('2026-10-18');
  });

  it('подписи: дата с годом, часы и минуты', () => {
    expect(formatDay('2026-10-26')).toBe('26.10.2026');
    expect(formatHours(90)).toBe('1 ч 30 мин');
    expect(formatHours(45)).toBe('45 мин');
    expect(formatHours(120)).toBe('2 ч');
  });
});
