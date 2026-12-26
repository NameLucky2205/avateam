import { describe, expect, it } from 'vitest';
import { isDueOverdue } from './board-colors';

/** Полдень местного дня: тест не зависит от пояса машины. */
const at = (y: number, m: number, d: number, h = 12): Date => new Date(y, m - 1, d, h, 0, 0);

describe('красный срок на карточке (GitLab #152)', () => {
  const now = at(2026, 10, 21);

  it('у выполненной или отменённой задачи срок не красный, как бы давно он ни прошёл', () => {
    expect(isDueOverdue(at(2026, 5, 19).toISOString(), true, now)).toBe(false);
  });

  it('у открытой задачи с прошедшим днём срока — красный', () => {
    expect(isDueOverdue(at(2026, 10, 20, 18).toISOString(), false, now)).toBe(true);
  });

  it('в сам день срока — ещё не красный, даже если час срока прошёл', () => {
    // Счётчик «N дней» молчит до следующего дня — дата должна вести себя так же.
    expect(isDueOverdue(at(2026, 10, 21, 9).toISOString(), false, at(2026, 10, 21, 18))).toBe(false);
  });

  it('без срока и с битым сроком — не красный', () => {
    expect(isDueOverdue(null, false, now)).toBe(false);
    expect(isDueOverdue('не дата', false, now)).toBe(false);
  });
});
