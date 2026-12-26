import { describe, expect, it } from 'vitest';
import { sessionTime, sessionsWord } from './sessions-format';

describe('sessionTime', () => {
  const now = new Date(2026, 9, 20, 15, 0);
  it('сегодня — без даты, остальное — с годом', () => {
    expect(sessionTime(new Date(2026, 9, 20, 9, 5).toISOString(), now)).toBe('сегодня, 09:05');
    expect(sessionTime(new Date(2026, 9, 19, 23, 40).toISOString(), now)).toBe('19.10.2026, 23:40');
  });
  it('пусто и мусор', () => {
    expect(sessionTime(null, now)).toBe('нет данных');
    expect(sessionTime('не дата', now)).toBe('нет данных');
  });
});

describe('sessionsWord', () => {
  it('склонение', () => {
    expect([1, 2, 5, 11, 21, 22, 14].map(sessionsWord))
      .toEqual(['1 сессия', '2 сессии', '5 сессий', '11 сессий', '21 сессия', '22 сессии', '14 сессий']);
  });
});
