// GitLab #109: встреча через полночь нужна и окну следующих суток. Окно
// календаря брало события только по началу — 21.10 не видел встречу,
// начавшуюся 20.10 в 23:30.
import { describe, expect, it } from 'vitest';
import { overlapsWindow } from '../calendar/model.js';

/** Сутки 21.10.2026 по Якутску. */
const FROM = new Date('2026-10-20T15:00:00.000Z');
const TO = new Date('2026-10-21T15:00:00.000Z');

describe('событие задевает окно', () => {
  it('начато вчера в 23:30 и идёт до 00:30 — в окне следующих суток', () => {
    expect(overlapsWindow({ startAt: '2026-10-20T14:30:00.000Z', endAt: '2026-10-20T15:30:00.000Z' }, FROM, TO)).toBe(true);
  });
  it('началось в окне — в окне; началось после — нет', () => {
    expect(overlapsWindow({ startAt: '2026-10-21T01:00:00.000Z', endAt: null }, FROM, TO)).toBe(true);
    expect(overlapsWindow({ startAt: TO.toISOString(), endAt: null }, FROM, TO)).toBe(false);
  });
  it('кончилось ровно в начале окна или раньше, или без конца — нет', () => {
    expect(overlapsWindow({ startAt: '2026-10-20T14:00:00.000Z', endAt: FROM.toISOString() }, FROM, TO)).toBe(false);
    expect(overlapsWindow({ startAt: '2026-10-20T14:00:00.000Z', endAt: null }, FROM, TO)).toBe(false);
    expect(overlapsWindow({ startAt: 'не дата', endAt: null }, FROM, TO)).toBe(false);
  });
});
