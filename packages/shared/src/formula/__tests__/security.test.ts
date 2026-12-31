import { describe, it, expect } from 'vitest';
import { evaluateFormula, extractIdentifiers, FormulaError, MAX_FORMULA_STRING_LEN } from '../index';

// Главный инвариант: НИЧЕГО не исполняется в JS-рантайме.
// Любой опасный ввод даёт либо FormulaError, либо безопасный null.

describe('security — доступ к прототипной цепочке заблокирован', () => {
  it('constructor → null', () => {
    expect(evaluateFormula('constructor', {})).toBeNull();
    expect(evaluateFormula('x.constructor', { x: {} })).toBeNull();
  });

  it('__proto__ → null', () => {
    expect(evaluateFormula('__proto__', {})).toBeNull();
    expect(evaluateFormula('x.__proto__', { x: {} })).toBeNull();
    expect(evaluateFormula('x.__proto__.constructor', { x: {} })).toBeNull();
  });

  it('prototype → null', () => {
    expect(evaluateFormula('x.prototype', { x: {} })).toBeNull();
  });

  it('обращение к наследуемым ключам (toString/hasOwnProperty) → null', () => {
    // toString есть в Object.prototype, но не является собственным ключом scope.
    expect(evaluateFormula('toString', {})).toBeNull();
    expect(evaluateFormula('hasOwnProperty', {})).toBeNull();
  });
});

describe('security — глобалы и рантайм недоступны', () => {
  it('this / process / globalThis → null (как обычные ссылки)', () => {
    expect(evaluateFormula('this', {})).toBeNull();
    expect(evaluateFormula('process', {})).toBeNull();
    expect(evaluateFormula('globalThis', {})).toBeNull();
    // Даже если кто-то подсунет process в scope — выпустится только при наличии
    // собственного ключа, а его внутренности не являются примитивом → null.
    expect(evaluateFormula('process.env', { process: { env: {} } })).toBeNull();
  });

  it('process реально не трогается (нет утечки переменных окружения)', () => {
    // process.env.PATH обычно есть в Node, но формула не имеет к нему доступа.
    expect(evaluateFormula('process.env.PATH', {})).toBeNull();
  });
});

describe('security — попытки инъекции кода', () => {
  it("require('fs') не исполняется", () => {
    // require — обычный идентификатор; вызов неизвестной функции → null.
    expect(evaluateFormula("require('fs')", {})).toBeNull();
  });

  it('IIFE-синтаксис не парсится как код', () => {
    // (function(){})() — function здесь идентификатор, но «function(){}» невалидно.
    expect(() => evaluateFormula('(function(){})()', {})).toThrow(FormulaError);
  });

  it('SQL-подобный ввод 1;DROP TABLE отвергается синтаксически', () => {
    expect(() => evaluateFormula('1;DROP TABLE', {})).toThrow(FormulaError);
  });

  it('точка с запятой / фигурные скобки — недопустимые символы', () => {
    expect(() => evaluateFormula('1; 2', {})).toThrow(FormulaError);
    expect(() => evaluateFormula('{}', {})).toThrow(FormulaError);
    expect(() => evaluateFormula('a = 5', {})).toThrow(FormulaError);
  });

  it('очень длинная строка (>2000) → FormulaError, ничего не исполняется', () => {
    const huge = "'" + 'a'.repeat(2100) + "'";
    expect(huge.length).toBeGreaterThan(2000);
    expect(() => evaluateFormula(huge, {})).toThrow(FormulaError);
  });

  it('extractIdentifiers тоже не исполняет опасный ввод', () => {
    expect(extractIdentifiers('__proto__.constructor')).toEqual(['__proto__.constructor']);
    expect(() => extractIdentifiers('1;DROP TABLE')).toThrow(FormulaError);
  });
});

describe('security — патологическая вложенность отвергается', () => {
  it('слишком глубокие скобки → FormulaError', () => {
    const deep = '('.repeat(200) + '1' + ')'.repeat(200);
    expect(() => evaluateFormula(deep, {})).toThrow(FormulaError);
  });
});

describe('security — ограничение длины строк (защита от string-bomb OOM)', () => {
  it('вложенный REPLACE не может выделить > MAX_FORMULA_STRING_LEN символов и возвращает null', () => {
    // 10 → 100 → 1_000 → 10_000 → 100_000 (уже > 10_000 → null) → далее остаётся null.
    let expr = "'aaaaaaaaaa'";
    for (let i = 0; i < 12; i++) {
      expr = `REPLACE(${expr}, 'a', 'aaaaaaaaaa')`;
    }
    const result = evaluateFormula(expr, {});
    expect(result).toBeNull();
  });

  it('REPLACE пропускает ровно MAX_FORMULA_STRING_LEN символов и режет MAX_FORMULA_STRING_LEN + 1', () => {
    const exact = evaluateFormula("REPLACE(s, 'a', r)", {
      s: 'a'.repeat(100),
      r: 'b'.repeat(MAX_FORMULA_STRING_LEN / 100),
    });
    expect(typeof exact).toBe('string');
    expect((exact as string).length).toBe(MAX_FORMULA_STRING_LEN);

    const overflow = evaluateFormula("REPLACE(s, 'a', r)", {
      s: 'a'.repeat(100) + 'x',
      r: 'b'.repeat(MAX_FORMULA_STRING_LEN / 100),
    });
    expect(overflow).toBeNull();

    // search === '' при слишком длинной входной строке тоже режется.
    expect(evaluateFormula("REPLACE(s, '', 'x')", { s: 'a'.repeat(MAX_FORMULA_STRING_LEN + 1) })).toBeNull();
  });

  it('CONCAT и строковый "+" ограничивают длину результата MAX_FORMULA_STRING_LEN', () => {
    const half = 'x'.repeat(MAX_FORMULA_STRING_LEN / 2);
    expect((evaluateFormula('CONCAT(a, b)', { a: half, b: half }) as string).length).toBe(MAX_FORMULA_STRING_LEN);
    expect(evaluateFormula("CONCAT(a, b, '!')", { a: half, b: half })).toBeNull();

    expect((evaluateFormula('a + b', { a: half, b: half }) as string).length).toBe(MAX_FORMULA_STRING_LEN);
    expect(evaluateFormula("a + b + '!'", { a: half, b: half })).toBeNull();
  });
});
