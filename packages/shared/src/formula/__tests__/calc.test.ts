import { describe, it, expect } from 'vitest';
import {
  coerceOutput,
  extractIdentifiers,
  topoSortCalc,
  computeCalcValues
} from '../index';

describe('extractIdentifiers', () => {
  it('возвращает уникальные ссылки, без имён функций', () => {
    const ids = extractIdentifiers('IF(amount > limit, amount * rate, amount)');
    expect(new Set(ids)).toEqual(new Set(['amount', 'limit', 'rate']));
  });

  it('возвращает полные точечные пути', () => {
    const ids = extractIdentifiers('dataTag.smeta.total + quantity');
    expect(new Set(ids)).toEqual(new Set(['dataTag.smeta.total', 'quantity']));
  });

  it('литералы true/false/null не считаются ссылками', () => {
    expect(extractIdentifiers('IF(true, 1, null)')).toEqual([]);
  });
});

describe('coerceOutput', () => {
  it('number / money / percentage → число или null', () => {
    expect(coerceOutput(42, 'number')).toBe(42);
    expect(coerceOutput('42', 'money')).toBe(42);
    expect(coerceOutput(0.5, 'percentage')).toBe(0.5);
    expect(coerceOutput('не число', 'number')).toBeNull();
    expect(coerceOutput(null, 'money')).toBeNull();
  });

  it('text → строка', () => {
    expect(coerceOutput(42, 'text')).toBe('42');
    expect(coerceOutput(true, 'text')).toBe('true');
    expect(coerceOutput(null, 'text')).toBeNull();
  });

  it('date → ISO-дата YYYY-MM-DD или null', () => {
    expect(coerceOutput('2026-06-28T10:00:00Z', 'date')).toBe('2026-06-28');
    expect(coerceOutput('не дата', 'date')).toBeNull();
    expect(coerceOutput(null, 'date')).toBeNull();
  });

  it('неизвестный output → строка', () => {
    expect(coerceOutput(42, 'whatever')).toBe('42');
  });

  it('output undefined → строка (или null для null)', () => {
    expect(coerceOutput(42, undefined)).toBe('42');
    expect(coerceOutput(null, undefined)).toBeNull();
  });
});

describe('topoSortCalc', () => {
  it('сортирует зависимости раньше зависимых', () => {
    const { order, cycle } = topoSortCalc([
      { key: 'total', formula: 'subtotal + tax' },
      { key: 'subtotal', formula: 'price * qty' },
      { key: 'tax', formula: 'subtotal * 0.2' }
    ]);
    expect(cycle).toBeNull();
    // subtotal раньше tax и total; tax раньше total.
    expect(order.indexOf('subtotal')).toBeLessThan(order.indexOf('tax'));
    expect(order.indexOf('subtotal')).toBeLessThan(order.indexOf('total'));
    expect(order.indexOf('tax')).toBeLessThan(order.indexOf('total'));
  });

  it('поля без зависимостей сохраняют исходный порядок', () => {
    const { order, cycle } = topoSortCalc([
      { key: 'a', formula: '1 + 1' },
      { key: 'b', formula: '2 + 2' }
    ]);
    expect(cycle).toBeNull();
    expect(order).toEqual(['a', 'b']);
  });

  it('детектирует цикл A → B → A', () => {
    const { order, cycle } = topoSortCalc([
      { key: 'a', formula: 'b + 1' },
      { key: 'b', formula: 'a + 1' }
    ]);
    expect(cycle).not.toBeNull();
    expect(new Set(cycle)).toEqual(new Set(['a', 'b']));
    expect(order).toEqual([]); // оба в цикле
  });

  it('частичный order при цикле среди части полей', () => {
    const { order, cycle } = topoSortCalc([
      { key: 'independent', formula: '5' },
      { key: 'a', formula: 'b' },
      { key: 'b', formula: 'a' }
    ]);
    expect(order).toContain('independent');
    expect(new Set(cycle)).toEqual(new Set(['a', 'b']));
  });

  it('некорректная формула не образует зависимостей (не бросает)', () => {
    const { cycle } = topoSortCalc([
      { key: 'a', formula: '2 +' }, // синтаксически невалидна
      { key: 'b', formula: '1' }
    ]);
    expect(cycle).toBeNull();
  });
});

describe('computeCalcValues', () => {
  it('зависимый calc видит предшественника', () => {
    const result = computeCalcValues(
      [
        { key: 'subtotal', formula: 'price * qty', output: 'number' },
        { key: 'total', formula: 'subtotal * 1.2', output: 'number' }
      ],
      { price: 100, qty: 3 }
    );
    expect(result.subtotal).toBe(300);
    expect(result.total).toBe(360);
  });

  it('приводит результат к output', () => {
    const result = computeCalcValues(
      [{ key: 'label', formula: 'price * qty', output: 'text' }],
      { price: 2, qty: 5 }
    );
    expect(result.label).toBe('10');
  });

  it('циклические поля → null (устойчивость, не бросает)', () => {
    const result = computeCalcValues(
      [
        { key: 'a', formula: 'b + 1', output: 'number' },
        { key: 'b', formula: 'a + 1', output: 'number' }
      ],
      {}
    );
    expect(result.a).toBeNull();
    expect(result.b).toBeNull();
  });

  it('падающее поле (деление на ноль) → null, не ломает остальные', () => {
    const result = computeCalcValues(
      [
        { key: 'bad', formula: '1 / 0', output: 'number' },
        { key: 'good', formula: '2 + 2', output: 'number' }
      ],
      {}
    );
    expect(result.bad).toBeNull();
    expect(result.good).toBe(4);
  });

  it('не мутирует входной scope', () => {
    const base = { price: 10, qty: 2 };
    computeCalcValues([{ key: 'total', formula: 'price * qty' }], base);
    expect(base).toEqual({ price: 10, qty: 2 });
    expect('total' in base).toBe(false);
  });

  it('цепочка из трёх зависимых полей', () => {
    const result = computeCalcValues(
      [
        { key: 'c', formula: 'b + 1', output: 'number' },
        { key: 'a', formula: '10', output: 'number' },
        { key: 'b', formula: 'a * 2', output: 'number' }
      ],
      {}
    );
    expect(result.a).toBe(10);
    expect(result.b).toBe(20);
    expect(result.c).toBe(21);
  });

  it('передаёт часовой пояс и момент now в TODAY() при пакетном расчёте (#728)', () => {
    const now = new Date('2026-12-26T16:00:00.000Z'); // 01:00 27.12 в Якутске (UTC+9)
    const result = computeCalcValues(
      [
        { key: 'today', formula: 'TODAY()', output: 'date' },
        { key: 'overdue', formula: 'DAYS_BETWEEN(due, TODAY())', output: 'number' },
        { key: 'next', formula: 'ADD_DAYS(TODAY(), 3)', output: 'date' },
      ],
      { due: '2026-12-26' },
      { timeZone: 'Asia/Yakutsk', now },
    );
    expect(result).toEqual({
      today: '2026-12-27',
      overdue: 1,
      next: '2026-12-30',
    });
  });
});
