import { describe, it, expect } from 'vitest';

import { parseDuration, formatMinutes, localDayIso, MAX_DURATION_MINUTES } from './duration';

/**
 * Ввод длительности одной строкой.
 *
 * Два числовых поля со стрелочками («ч» и «мин») человек заполняет в четыре
 * действия: клик, число, таб, число. Строка принимает то, как о времени думают:
 * «1:30», «1ч30м», «90», «1,5ч». Парсер обязан быть предсказуемым — иначе
 * вместо экономии получится угадайка, поэтому разбор показывается в поле
 * подсказкой, а всё непонятое честно отвергается (null), а не толкуется наугад.
 *
 * Голое число — минуты. Так в Jira и Toggl, и это единственная трактовка, при
 * которой «90» не превращается в 90 часов из-за опечатки.
 */
describe('parseDuration', () => {
  it('возвращает null на пустом и мусорном вводе', () => {
    expect(parseDuration('')).toBeNull();
    expect(parseDuration('   ')).toBeNull();
    expect(parseDuration('пара часов')).toBeNull();
    expect(parseDuration('abc')).toBeNull();
    expect(parseDuration('-30')).toBeNull();
    expect(parseDuration('0')).toBeNull();
    expect(parseDuration('0ч 0м')).toBeNull();
  });

  it('голое число читает как минуты', () => {
    expect(parseDuration('90')).toBe(90);
    expect(parseDuration('45')).toBe(45);
    expect(parseDuration(' 15 ')).toBe(15);
  });

  it('часы с двоеточием', () => {
    expect(parseDuration('1:30')).toBe(90);
    expect(parseDuration('0:45')).toBe(45);
    expect(parseDuration('2:05')).toBe(125);
    expect(parseDuration('1:5')).toBe(65);
  });

  it('минуты в записи через двоеточие не выходят за 59', () => {
    expect(parseDuration('1:60')).toBeNull();
    expect(parseDuration('1:99')).toBeNull();
  });

  it('часы и минуты буквами, по-русски и по-английски', () => {
    expect(parseDuration('1ч')).toBe(60);
    expect(parseDuration('1 ч')).toBe(60);
    expect(parseDuration('1h')).toBe(60);
    expect(parseDuration('2ч 30м')).toBe(150);
    expect(parseDuration('2ч30м')).toBe(150);
    expect(parseDuration('2ч 30')).toBe(150);
    expect(parseDuration('2 часа 30 минут')).toBe(150);
    expect(parseDuration('45м')).toBe(45);
    expect(parseDuration('45 мин')).toBe(45);
    expect(parseDuration('45min')).toBe(45);
    expect(parseDuration('45m')).toBe(45);
  });

  it('не различает регистр и раскладку', () => {
    expect(parseDuration('1Ч30М')).toBe(90);
    expect(parseDuration('1H30M')).toBe(90);
  });

  it('дробные часы, точка и запятая одинаково', () => {
    expect(parseDuration('1.5ч')).toBe(90);
    expect(parseDuration('1,5ч')).toBe(90);
    expect(parseDuration('0.25ч')).toBe(15);
    expect(parseDuration('0,1ч')).toBe(6);
  });

  it('округляет до целой минуты — сервер принимает только целые', () => {
    expect(parseDuration('0,01ч')).toBe(1);
    expect(parseDuration('1,51ч')).toBe(91);
  });

  it('отвергает больше недели: столько за раз не тратят, это опечатка', () => {
    expect(parseDuration(`${MAX_DURATION_MINUTES}`)).toBe(MAX_DURATION_MINUTES);
    expect(parseDuration(`${MAX_DURATION_MINUTES + 1}`)).toBeNull();
    expect(parseDuration('200ч')).toBeNull();
  });

  it('отвергает половинчатый ввод, а не додумывает его', () => {
    expect(parseDuration('ч')).toBeNull();
    // Полторы минуты и полтора часа одинаково правдоподобны — не гадаем.
    expect(parseDuration('1.5')).toBeNull();
    expect(parseDuration('1ч 30 задача')).toBeNull();
    expect(parseDuration('1ч2ч')).toBeNull();
  });
});

/**
 * Обратная операция: минуты в человеческую запись. Нужна и итогу, и подсказке
 * под полем ввода — по ней человек сверяет, что его поняли.
 */
describe('formatMinutes', () => {
  it('часы и минуты', () => {
    expect(formatMinutes(90)).toBe('1 ч 30 мин');
    expect(formatMinutes(125)).toBe('2 ч 5 мин');
  });

  it('ровные часы без минут, минуты без часов', () => {
    expect(formatMinutes(120)).toBe('2 ч');
    expect(formatMinutes(45)).toBe('45 мин');
  });

  it('ноль и мусор не ломают вид', () => {
    expect(formatMinutes(0)).toBe('0 мин');
    expect(formatMinutes(-5)).toBe('0 мин');
    expect(formatMinutes(Number.NaN)).toBe('0 мин');
  });
});

describe('localDayIso', () => {
  it('день по местному календарю с нулями', () => {
    expect(localDayIso(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
    expect(localDayIso(new Date(2026, 9, 20, 0, 0))).toBe('2026-10-20');
  });
});
