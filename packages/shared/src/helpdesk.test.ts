import { describe, expect, it } from 'vitest';
import { formatReaction, reactionSeconds } from './helpdesk';

describe('formatReaction — время реакции для людей', () => {
  it('меньше минуты', () => {
    expect(formatReaction(0)).toBe('меньше минуты');
    expect(formatReaction(59)).toBe('меньше минуты');
  });

  it('минуты, часы и дни — без секунд и без нулевых хвостов', () => {
    expect(formatReaction(60)).toBe('1 мин');
    expect(formatReaction(12 * 60 + 40)).toBe('12 мин');
    expect(formatReaction(3600)).toBe('1 ч');
    expect(formatReaction(2 * 3600 + 5 * 60)).toBe('2 ч 5 мин');
    expect(formatReaction(86400)).toBe('1 дн');
    expect(formatReaction(3 * 86400 + 4 * 3600 + 59)).toBe('3 дн 4 ч');
  });

  it('пустое и отрицательное (часы сервера разошлись) — не время', () => {
    expect(formatReaction(null)).toBe('');
    expect(formatReaction(-5)).toBe('');
    expect(formatReaction(Number.NaN)).toBe('');
  });
});

describe('reactionSeconds — от поступления до взятия в работу', () => {
  it('считается по двум отметкам времени', () => {
    expect(reactionSeconds('2026-10-12T10:00:00Z', '2026-10-12T10:12:30Z')).toBe(750);
  });

  it('не взято — нет времени реакции', () => {
    expect(reactionSeconds('2026-10-12T10:00:00Z', null)).toBeNull();
    expect(reactionSeconds('мусор', '2026-10-12T10:00:00Z')).toBeNull();
  });
});
