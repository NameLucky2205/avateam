import { afterEach, describe, expect, it } from 'vitest';
import {
  MONEY_DEFAULT_MAX, decimalOrNull, formatDecimalPlain, numberFieldBounds, numberFieldError, parseDecimal,
} from './decimal';
import { setDefaultLocale } from './i18n/core';

afterEach(() => {
  setDefaultLocale('ru');
});

const money = (options: Record<string, unknown> = {}) => ({ key: 'amount', name: 'Сумма сделки', type: 'money', options });
const number = (options: Record<string, unknown> = {}) => ({ key: 'n', name: 'Вероятность, %', type: 'number', options });

describe('parseDecimal: запись числа по-русски', () => {
  it('«1 234,50» — тысяча двести тридцать четыре с половиной, а не 123 450 (GitLab #98)', () => {
    expect(decimalOrNull('1 234,50')).toBe(1234.5);
    expect(decimalOrNull('1 234,50')).toBe(1234.5);
    expect(decimalOrNull('1 234,5')).toBe(1234.5);
    expect(decimalOrNull('1234.5')).toBe(1234.5);
    expect(decimalOrNull(' 42 ')).toBe(42);
    expect(decimalOrNull('−500')).toBe(-500);
  });

  it('экспонента, hex, бесконечность и два разделителя — не числа (GitLab #92)', () => {
    for (const raw of ['1e5', '1E5', '0x1F', 'Infinity', '-Infinity', 'NaN', '1.234,50', '1,234.50', '12abc', '+5', ',5', '5,', '--1']) {
      expect(parseDecimal(raw), raw).toEqual({ ok: false, error: 'format' });
    }
    expect(parseDecimal(Number.POSITIVE_INFINITY)).toEqual({ ok: false, error: 'format' });
    expect(parseDecimal({})).toEqual({ ok: false, error: 'format' });
  });

  it('больше 15 цифр до запятой или 6 после — как в агрегатах (amount-sql.ts)', () => {
    expect(parseDecimal('1234567890123456')).toEqual({ ok: false, error: 'too_long' });
    expect(parseDecimal(1234567890123456)).toEqual({ ok: false, error: 'too_long' });
    expect(parseDecimal('123456789012345')).toMatchObject({ ok: true, value: 123456789012345 });
    expect(parseDecimal('1,1234567')).toEqual({ ok: false, error: 'fraction' });
    expect(parseDecimal(0.1 + 0.2)).toEqual({ ok: false, error: 'fraction' });
    expect(parseDecimal(1e-7)).toEqual({ ok: false, error: 'fraction' });
  });

  it('пусто — не ошибка, а очистка', () => {
    expect(parseDecimal(null)).toBeNull();
    expect(parseDecimal(undefined)).toBeNull();
    expect(parseDecimal('   ')).toBeNull();
  });
});

describe('numberFieldBounds', () => {
  it('у денег по умолчанию от 0 до триллиона и копейки (GitLab #93)', () => {
    expect(numberFieldBounds('money', { currency: 'RUB' })).toEqual({ min: 0, max: MONEY_DEFAULT_MAX, integer: false, decimals: 2 });
  });
  it('границы поля главнее умолчаний; у числа умолчаний нет', () => {
    expect(numberFieldBounds('money', { min: -100, max: 50, decimals: 0 })).toEqual({ min: -100, max: 50, integer: false, decimals: 0 });
    expect(numberFieldBounds('number', {})).toEqual({ min: null, max: null, integer: false, decimals: 6 });
    expect(numberFieldBounds('number', { integer: true, min: 0, max: 365 })).toMatchObject({ integer: true, decimals: 0 });
  });
});

describe('numberFieldError: один текст для формы и сервера', () => {
  it('«1e5» и «0x1F» отклоняются с подсказкой формата', () => {
    expect(numberFieldError(money(), '1e5')).toMatch(/^Поле «Сумма сделки» должно быть числом: цифры, пробелы/);
    expect(numberFieldError(money(), '0x1F')).toMatch(/должно быть числом/);
  });

  it('16-значная сумма упирается в верхний предел, отрицательная — в нижний', () => {
    expect(numberFieldError(money(), '1234567890123456')).toBe('Поле «Сумма сделки» не может быть больше 1 000 000 000 000');
    expect(numberFieldError(money(), 1_000_000_000_001)).toBe('Поле «Сумма сделки» не может быть больше 1 000 000 000 000');
    expect(numberFieldError(money(), -1)).toBe('Поле «Сумма сделки» не может быть меньше 0');
    expect(numberFieldError(money(), '-1234567890123456')).toBe('Поле «Сумма сделки» не может быть меньше 0');
    expect(numberFieldError(number(), '1234567890123456')).toMatch(/слишком большое число/);
  });

  it('копейки — не больше двух знаков, у целого поля — ни одного', () => {
    expect(numberFieldError(money(), '10,505')).toBe('Поле «Сумма сделки»: не больше 2 знаков после запятой');
    expect(numberFieldError(money(), '10,50')).toBeNull();
    expect(numberFieldError(number({ integer: true }), '2,5')).toBe('Поле «Вероятность, %» должно быть целым числом');
    expect(numberFieldError(number({ decimals: 0 }), '2,5')).toBe('Поле «Вероятность, %» должно быть целым числом');
  });

  it('годное и пустое — без ошибки; не числовые поля не проверяет', () => {
    expect(numberFieldError(money(), '1 234,50')).toBeNull();
    expect(numberFieldError(money(), MONEY_DEFAULT_MAX)).toBeNull();
    expect(numberFieldError(number({ min: 0, max: 100 }), '')).toBeNull();
    expect(numberFieldError(number({ min: 0, max: 100 }), 101)).toBe('Поле «Вероятность, %» не может быть больше 100');
    expect(numberFieldError({ key: 's', type: 'string' }, '1e5')).toBeNull();
  });
});

describe('formatDecimalPlain', () => {
  it('разряды неразрывным пробелом, дробь запятой', () => {
    expect(formatDecimalPlain(1234567.5)).toBe('1 234 567,5');
    expect(formatDecimalPlain(-1000)).toBe('-1 000');
    expect(formatDecimalPlain(0)).toBe('0');
  });

  it('в локали en разделяет тысячи запятой и дробь точкой', () => {
    setDefaultLocale('en');
    expect(formatDecimalPlain(1234)).toBe('1,234');
    expect(formatDecimalPlain(1234567.89)).toBe('1,234,567.89');
    expect(formatDecimalPlain(-5234)).toBe('-5,234');
  });
});

describe('EN locale thousands-separator parsing (#755)', () => {
  it('в локали en «5,234» разбирается как 5234 (а не 5.234), а «1,234,567.89» — как 1234567.89', () => {
    setDefaultLocale('en');
    expect(parseDecimal('5,234')).toEqual({ ok: true, value: 5234, fractionDigits: 0 });
    expect(decimalOrNull('5,234')).toBe(5234);
    expect(decimalOrNull('-5,234')).toBe(-5234);
    expect(decimalOrNull('−5,234')).toBe(-5234);
    expect(decimalOrNull(' 5,234 ')).toBe(5234);
    expect(parseDecimal('1,234,567')).toEqual({ ok: true, value: 1234567, fractionDigits: 0 });
    expect(parseDecimal('1,234,567.89')).toEqual({ ok: true, value: 1234567.89, fractionDigits: 2 });
    expect(parseDecimal('1,234.5')).toEqual({ ok: true, value: 1234.5, fractionDigits: 1 });
    expect(parseDecimal('1,000,000,000,000')).toEqual({ ok: true, value: 1_000_000_000_000, fractionDigits: 0 });

    // Round-trip formatDecimalPlain → parseDecimal в локали en
    for (const n of [0, 42, 1234, 5234, -1234.5, 1234567.89, 1_000_000_000_000]) {
      expect(decimalOrNull(formatDecimalPlain(n))).toBe(n);
    }
  });

  it('в локали en проходит numberFieldError для money и number с запятыми тысяч', () => {
    setDefaultLocale('en');
    expect(numberFieldError(money(), '5,234')).toBeNull();
    expect(numberFieldError(money(), '1,234,567.89')).toBeNull();
    expect(numberFieldError(money(), '1,234.50')).toBeNull();
    expect(numberFieldError(money(), '1,234.567')).toMatch(/2/);
    expect(numberFieldError(number(), '5,234')).toBeNull();
    expect(numberFieldError(number({ integer: true }), '5,234')).toBeNull();
    expect(parseDecimal('1,234,567,890,123,456')).toEqual({ ok: false, error: 'too_long' });
    expect(parseDecimal('1,234.1234567')).toEqual({ ok: false, error: 'fraction' });
  });

  it('в локали en отклоняет оборванную группировку и ведущий ноль перед запятой, не искажая порядок', () => {
    setDefaultLocale('en');
    for (const raw of ['5,25', '5,00', '0,234', '00,234', '12,34.50', '1.234,50', '1 234,567.89']) {
      expect(parseDecimal(raw), raw).toEqual({ ok: false, error: 'format' });
    }
    // Явная русская запись с пробелом между разрядами остаётся понятной при вставке
    expect(decimalOrNull('1 234,56')).toBe(1234.56);
    expect(decimalOrNull('1 234.56')).toBe(1234.56);
  });

  it('в локали ru сохраняет разбор «1 234,56» и «5,25» и «5,234» как десятичной дроби', () => {
    setDefaultLocale('ru');
    expect(decimalOrNull('1 234,56')).toBe(1234.56);
    expect(decimalOrNull('5,25')).toBe(5.25);
    expect(decimalOrNull('5,234')).toBe(5.234);
    expect(parseDecimal('1,234.50')).toEqual({ ok: false, error: 'format' });
  });
});
