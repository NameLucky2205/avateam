import { describe, expect, it } from 'vitest';
import { formatDate, formatMoney, pluralRu } from './format';

describe('pluralRu', () => {
  it('склоняет целые числа по правилам русского языка', () => {
    const f = (n: number) => pluralRu(n, 'задача', 'задачи', 'задач');
    expect(f(0)).toBe('задач');
    expect(f(1)).toBe('задача');
    expect(f(2)).toBe('задачи');
    expect(f(4)).toBe('задачи');
    expect(f(5)).toBe('задач');
    expect(f(11)).toBe('задач');
    expect(f(12)).toBe('задач');
    expect(f(14)).toBe('задач');
    expect(f(21)).toBe('задача');
    expect(f(22)).toBe('задачи');
    expect(f(25)).toBe('задач');
    expect(f(101)).toBe('задача');
    expect(f(111)).toBe('задач');
    expect(f(114)).toBe('задач');
    expect(f(121)).toBe('задача');
  });

  it('корректно обрабатывает отрицательные, дробные и невалидные числа', () => {
    expect(pluralRu(-1, 'день', 'дня', 'дней')).toBe('день');
    expect(pluralRu(-3, 'день', 'дня', 'дней')).toBe('дня');
    expect(pluralRu(-11, 'день', 'дня', 'дней')).toBe('дней');
    expect(pluralRu(1.5, 'день', 'дня', 'дней')).toBe('дня');
    expect(pluralRu(Number.NaN, 'день', 'дня', 'дней')).toBe('дней');
  });
});

describe('formatMoney', () => {
  it('форматирует целые и дробные суммы в рублях по умолчанию', () => {
    expect(formatMoney(0)).toBe('0\u00a0₽');
    expect(formatMoney(-0)).toBe('0\u00a0₽');
    expect(formatMoney(150000)).toBe('150\u00a0000\u00a0₽');
    expect(formatMoney(1234.5)).toBe('1\u00a0234,50\u00a0₽');
    expect(formatMoney(1234.56)).toBe('1\u00a0234,56\u00a0₽');
  });

  it('поддерживает currency, fractionDigits, showSign и заглушку fallback', () => {
    expect(formatMoney(1234.56, { fractionDigits: 0 })).toBe('1\u00a0235\u00a0₽');
    expect(formatMoney(1000, { fractionDigits: 2 })).toBe('1\u00a0000,00\u00a0₽');
    expect(formatMoney(250, { currency: 'USD' })).toBe('250\u00a0$');
    expect(formatMoney(250, { currency: 'EUR' })).toBe('250\u00a0€');
    expect(formatMoney(250, { currency: null })).toBe('250');
    expect(formatMoney(50, { showSign: true })).toBe('+50\u00a0₽');
    expect(formatMoney(null)).toBe('—');
    expect(formatMoney(undefined, { fallback: '0 ₽' })).toBe('0 ₽');
    expect(formatMoney(Number.NaN)).toBe('—');
  });
});

describe('formatDate', () => {
  it('форматирует дату YYYY-MM-DD без сдвига по часовому поясу', () => {
    expect(formatDate('2026-12-13')).toBe('13.12.2026');
    expect(formatDate('2026-01-05', { withYear: false })).toBe('05.01');
  });

  it('форматирует дату со временем и часовым поясом', () => {
    expect(formatDate('2026-12-13T18:05:00.000Z', { withTime: true, timeZone: 'UTC' })).toBe('13.12.2026, 18:05');
    expect(formatDate('2026-12-13T18:05:00.000Z', { withTime: true, timeZone: 'Europe/Moscow' })).toBe('13.12.2026, 21:05');
  });

  it('поддерживает текстовый месяц и возвращает fallback на невалидных значениях', () => {
    const short = formatDate('2026-12-13', { monthStyle: 'short', withYear: false });
    expect(short).toContain('13');
    expect(short.toLowerCase()).toContain('дек');

    expect(formatDate(null)).toBe('—');
    expect(formatDate('')).toBe('—');
    expect(formatDate('not-a-date')).toBe('—');
    expect(formatDate('2026-02-31')).toBe('—');
    expect(formatDate(undefined, { fallback: 'Нет даты' })).toBe('Нет даты');
  });
});
