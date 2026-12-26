import { describe, expect, it } from 'vitest';
import { initialAmount, normalizeAmount } from './editor-terms';

describe('«Стоимость» в окне условий дела (GitLab #123)', () => {
  it('у дела своя сумма — она', () => {
    expect(initialAmount(15000, 12000)).toEqual({ text: '15000', fromCard: false });
  });

  it('у дела суммы нет — сумма карточки договора с пометкой «из карточки»', () => {
    expect(initialAmount(null, 12000)).toEqual({ text: '12000', fromCard: true });
  });

  it('суммы нет нигде — поле пустое', () => {
    expect(initialAmount(null, null)).toEqual({ text: '', fromCard: false });
  });
});

describe('сумма перед сохранением условий', () => {
  it.each([
    ['1700000', 1700000], [1700000, 1700000], [0, 0], ['0', 0],
    ['1700000,50', 1700000.5], ['1700000.50', 1700000.5],
    ['1 700 000,50', 1700000.5], ['1\u00a0700\u00a0000,50', 1700000.5],
    ['1\u202f700\u202f000,50', 1700000.5], [' 12 000,50 ', 12000.5],
    ['+12,5', 12.5], [',50', 0.5], ['.50', 0.5], ['12.3400', 12.34], ['0.29', 0.29],
    ['999999999999', 999999999999], ['999999999998.99', 999999999998.99], ['0'.repeat(128), 0],
  ])('%j разбирается как %s', (value, amount) => {
    expect(normalizeAmount(value)).toEqual({ amount, error: '', fromCard: false });
  });

  it.each([null, '', '   ', '\u00a0\u202f'])('%j очищает сумму, сохраняя null', value => {
    expect(normalizeAmount(value)).toEqual({ amount: null, error: '', fromCard: false });
  });

  it.each([-1, '-1', '-1 234,50'])('%j не допускает отрицательную сумму', value => {
    expect(normalizeAmount(value)).toEqual({ amount: null, error: 'Укажите сумму не меньше нуля.', fromCard: false });
  });

  it.each([
    'abc', '0x10', '0b10', '1e3', '1e309', 'Infinity', Infinity, -Infinity, NaN,
    '1 00', '12 34 567', '1234 567', '1  000', '1\t000', '1,234.50',
    '1.234,50', '1,', '1.', '--1', '1 000,5 0', '1'.repeat(129), ' '.repeat(129),
  ])('%j отклоняется без догадок о формате', value => {
    expect(normalizeAmount(value)).toEqual({ amount: null, error: 'Введите сумму числом, например 1 700 000,50.', fromCard: false });
  });

  it.each(['0.001', '12,345', '12.00000000000000001', 0.001, 1e-7])('не округляет дробные копейки %j', value => {
    expect(normalizeAmount(value)).toEqual({ amount: null, error: 'Укажите сумму с точностью до копеек.', fromCard: false });
  });

  it.each(['999999999999.01', '1000000000000', 1e21])('соблюдает серверный максимум для %j', value => {
    expect(normalizeAmount(value)).toEqual({ amount: null, error: 'Укажите сумму не больше 999 999 999 999.', fromCard: false });
  });

  it.each([12000, '12 000,00'])('не создаёт собственную сумму из неизменённой суммы карточки %j', value => {
    expect(normalizeAmount(value, 12000)).toEqual({ amount: null, error: '', fromCard: true });
  });

  it.each([1e21, 1e-7])('не переписывает исходную legacy сумму карточки %j', value => {
    expect(normalizeAmount(value, value)).toEqual({ amount: null, error: '', fromCard: true });
  });

  it('не принимает округлённое совпадение строки с суммой карточки', () => {
    expect(normalizeAmount('12.00000000000000001', 12).error).toBe('Укажите сумму с точностью до копеек.');
    expect(normalizeAmount('1000000000000000000001', 1e21).error).toBe('Укажите сумму не больше 999 999 999 999.');
  });
});
