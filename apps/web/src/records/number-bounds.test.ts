import { describe, expect, it } from 'vitest';
import { coerceFieldValue, numberBoundsError, numberInputAttrs, numberInputValue } from './record-detail';
import type { FieldRow } from '../api';

/**
 * Жучок №205: отрицательная «Сумма сделки» молча не сохранялась — в поле
 * оставалось «-2000», после F5 прежнее значение, и человек думал, что сохранил.
 * Границы поля (min/max/integer) проверяем до отправки и называем ошибку тем же
 * текстом, что сервер (field-validate.ts).
 */
const field = (options: Record<string, unknown>, type = 'money'): FieldRow =>
  ({ id: 1, key: 'amount', name: 'Сумма сделки', type, options } as unknown as FieldRow);

describe('numberBoundsError', () => {
  it('меньше минимума — та же фраза, что у сервера', () => {
    expect(numberBoundsError(field({ min: 0 }), -2000)).toBe('Поле «Сумма сделки» не может быть меньше 0');
  });

  it('больше максимума', () => {
    expect(numberBoundsError(field({ min: 0, max: 100 }, 'number'), 151))
      .toBe('Поле «Сумма сделки» не может быть больше 100');
  });

  it('дробное в целочисленном поле', () => {
    expect(numberBoundsError(field({ integer: true }, 'number'), 2.5)).toBe('Поле «Сумма сделки» должно быть целым числом');
  });

  it('в границах, очистка и поле без границ — без ошибки', () => {
    expect(numberBoundsError(field({ min: 0 }), 500)).toBeNull();
    expect(numberBoundsError(field({ min: 0 }), null)).toBeNull();
    expect(numberBoundsError(field({}, 'number'), -5)).toBeNull();
  });

  it('не число — тоже ошибка, а не NaN в базе', () => {
    expect(numberBoundsError(field({}), Number.NaN)).toMatch(/^Поле «Сумма сделки» должно быть числом/);
  });

  it('поле другого типа не проверяем', () => {
    expect(numberBoundsError(field({ min: 0 }, 'string'), 'abc')).toBeNull();
  });
});

// GitLab #92, #93, #98: форма разбирает и проверяет число тем же правилом, что сервер.
describe('ввод числа в форме', () => {
  it('«1 234,50» — 1 234,5, а не 123 450', () => {
    expect(coerceFieldValue(field({}), '1 234,50')).toBe(1234.5);
    expect(numberBoundsError(field({}), '1 234,50')).toBeNull();
  });

  it('«1e5» и «0x1F» — ошибка с подсказкой, а не 100 000 и 31', () => {
    expect(coerceFieldValue(field({}), '1e5')).toBe('1e5');
    expect(numberBoundsError(field({}), '1e5')).toMatch(/^Поле «Сумма сделки» должно быть числом: цифры/);
    expect(numberBoundsError(field({}), '0x1F')).toMatch(/должно быть числом/);
  });

  it('у денег без своих границ — от 0 до триллиона', () => {
    expect(numberBoundsError(field({}), -1)).toBe('Поле «Сумма сделки» не может быть меньше 0');
    expect(numberBoundsError(field({}), '1234567890123456')).toMatch(/не может быть больше 1\u00a0000\u00a0000\u00a0000\u00a0000/);
  });

  it('пустое и пробелы — очистка', () => {
    expect(coerceFieldValue(field({}), '  ')).toBeNull();
    expect(coerceFieldValue(field({}), '')).toBeNull();
  });

  it('поле ввода — текст с цифровой клавиатурой, значение с разрядами', () => {
    expect(numberInputAttrs(field({}))).toEqual({ placeholder: '1 234,50', inputmode: 'decimal' });
    expect(numberInputAttrs(field({ integer: true, placeholder: '5 — по умолчанию' }, 'number')))
      .toEqual({ placeholder: '5 — по умолчанию', inputmode: 'numeric' });
    expect(numberInputValue(1234.5)).toBe('1\u00a0234,5');
    expect(numberInputValue(null)).toBe('');
    expect(numberInputValue('abc')).toBe('abc');
  });
});
