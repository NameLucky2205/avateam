import { describe, it, expect } from 'vitest';
import { evaluateFormula, FormulaError } from '../index';

describe('evaluateFormula — арифметика и приоритеты', () => {
  it('умножение раньше сложения', () => {
    expect(evaluateFormula('2 + 3 * 4', {})).toBe(14);
  });

  it('скобки меняют приоритет', () => {
    expect(evaluateFormula('(2 + 3) * 4', {})).toBe(20);
  });

  it('деление и остаток', () => {
    expect(evaluateFormula('10 / 4', {})).toBe(2.5);
    expect(evaluateFormula('10 % 3', {})).toBe(1);
  });

  it('пример из спеки: quantity * unit_price * (1 - discount)', () => {
    const scope = { quantity: 5, unit_price: 1000, discount: 0.1 };
    expect(evaluateFormula('quantity * unit_price * (1 - discount)', scope)).toBe(4500);
  });

  it('дробные числа и .5 литерал', () => {
    expect(evaluateFormula('3.14 + .5', {})).toBeCloseTo(3.64, 5);
  });
});

describe('evaluateFormula — унарный минус и !', () => {
  it('унарный минус', () => {
    expect(evaluateFormula('-5 + 3', {})).toBe(-2);
    expect(evaluateFormula('-(2 * 3)', {})).toBe(-6);
    expect(evaluateFormula('- -7', {})).toBe(7);
  });

  it('логическое отрицание', () => {
    expect(evaluateFormula('!true', {})).toBe(false);
    expect(evaluateFormula('!false', {})).toBe(true);
    expect(evaluateFormula('!(1 > 2)', {})).toBe(true);
  });
});

describe('evaluateFormula — сравнения и логика', () => {
  it('операторы сравнения', () => {
    expect(evaluateFormula('5 > 3', {})).toBe(true);
    expect(evaluateFormula('5 >= 5', {})).toBe(true);
    expect(evaluateFormula('5 < 3', {})).toBe(false);
    expect(evaluateFormula('3 <= 3', {})).toBe(true);
    expect(evaluateFormula('5 == 5', {})).toBe(true);
    expect(evaluateFormula('5 != 4', {})).toBe(true);
  });

  it('равенство строк', () => {
    expect(evaluateFormula("status == 'оплачен'", { status: 'оплачен' })).toBe(true);
    expect(evaluateFormula("status == 'оплачен'", { status: 'новый' })).toBe(false);
  });

  it('&& и || с коротким замыканием', () => {
    expect(evaluateFormula('true && false', {})).toBe(false);
    expect(evaluateFormula('false || true', {})).toBe(true);
    expect(evaluateFormula('(1 > 0) && (2 > 1)', {})).toBe(true);
  });
});

describe('evaluateFormula — устойчивость к ошибкам вычисления', () => {
  it('неизвестный идентификатор → null', () => {
    expect(evaluateFormula('unknown_field', {})).toBeNull();
    expect(evaluateFormula('a + b', { a: 5 })).toBeNull();
  });

  it('деление на ноль → null', () => {
    expect(evaluateFormula('10 / 0', {})).toBeNull();
    expect(evaluateFormula('10 % 0', {})).toBeNull();
  });

  it('арифметика с нечисловой строкой → null', () => {
    expect(evaluateFormula("'abc' * 2", {})).toBeNull();
  });

  it('строковое сложение (конкатенация) когда один операнд строка', () => {
    expect(evaluateFormula("'сумма: ' + 100", {})).toBe('сумма: 100');
    expect(evaluateFormula("100 + ' руб'", {})).toBe('100 руб');
  });

  it('булев литерал и null литерал', () => {
    expect(evaluateFormula('true', {})).toBe(true);
    expect(evaluateFormula('null', {})).toBeNull();
  });
});

describe('evaluateFormula — синтаксические ошибки и лимиты', () => {
  it('бросает FormulaError при синтаксической ошибке', () => {
    expect(() => evaluateFormula('2 +', {})).toThrow(FormulaError);
    expect(() => evaluateFormula('(2 + 3', {})).toThrow(FormulaError);
    expect(() => evaluateFormula('2 3', {})).toThrow(FormulaError);
  });

  it('бросает FormulaError при недопустимом символе', () => {
    expect(() => evaluateFormula('2 @ 3', {})).toThrow(FormulaError);
  });

  it('бросает FormulaError при незакрытой строке', () => {
    expect(() => evaluateFormula("'abc", {})).toThrow(FormulaError);
  });

  it('бросает FormulaError на слишком длинную формулу (>2000)', () => {
    const long = '1' + ' + 1'.repeat(600); // > 2000 символов
    expect(long.length).toBeGreaterThan(2000);
    expect(() => evaluateFormula(long, {})).toThrow(FormulaError);
  });
});
