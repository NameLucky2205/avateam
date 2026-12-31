import { describe, it, expect } from 'vitest';
import { evaluateFormula } from '../index';

describe('функции — IF / AND / OR / NOT (регистронезависимы)', () => {
  it('IF выбирает ветку', () => {
    expect(evaluateFormula('IF(amount > 100000, amount * 0.9, amount)', { amount: 200000 })).toBe(
      180000
    );
    expect(evaluateFormula('IF(amount > 100000, amount * 0.9, amount)', { amount: 50000 })).toBe(
      50000
    );
  });

  it('имена функций регистронезависимы', () => {
    expect(evaluateFormula('if(true, 1, 2)', {})).toBe(1);
    expect(evaluateFormula('If(false, 1, 2)', {})).toBe(2);
  });

  it('AND / OR с несколькими аргументами', () => {
    expect(evaluateFormula('AND(true, true, 1 > 0)', {})).toBe(true);
    expect(evaluateFormula('AND(true, false)', {})).toBe(false);
    expect(evaluateFormula('OR(false, false, 1 > 0)', {})).toBe(true);
    expect(evaluateFormula('OR(false, false)', {})).toBe(false);
  });

  it('NOT', () => {
    expect(evaluateFormula('NOT(true)', {})).toBe(false);
    expect(evaluateFormula('NOT(0)', {})).toBe(true);
  });
});

describe('функции — числовые', () => {
  it('MIN / MAX', () => {
    expect(evaluateFormula('MIN(3, 1, 2)', {})).toBe(1);
    expect(evaluateFormula('MAX(3, 1, 2)', {})).toBe(3);
  });

  it('MIN/MAX с нечисловым аргументом → null', () => {
    expect(evaluateFormula("MIN(3, 'abc')", {})).toBeNull();
  });

  it('ABS', () => {
    expect(evaluateFormula('ABS(-5)', {})).toBe(5);
    expect(evaluateFormula('ABS(5)', {})).toBe(5);
  });

  it('ROUND с n и без n', () => {
    expect(evaluateFormula('ROUND(3.14159)', {})).toBe(3);
    expect(evaluateFormula('ROUND(3.14159, 2)', {})).toBe(3.14);
    expect(evaluateFormula('ROUND(3.15159, 1)', {})).toBe(3.2);
  });

  it('CEIL / FLOOR', () => {
    expect(evaluateFormula('CEIL(3.1)', {})).toBe(4);
    expect(evaluateFormula('FLOOR(3.9)', {})).toBe(3);
  });

  it('COALESCE возвращает первый не-null', () => {
    expect(evaluateFormula('COALESCE(missing, 0)', {})).toBe(0);
    expect(evaluateFormula('COALESCE(a, b, 42)', { b: 7 })).toBe(7);
    expect(evaluateFormula('COALESCE(missing1, missing2)', {})).toBeNull();
  });
});

describe('функции — строковые и датовые', () => {
  it('CONCAT конкатенирует', () => {
    expect(evaluateFormula("CONCAT('Заявка №', 42)", {})).toBe('Заявка №42');
    expect(evaluateFormula("CONCAT(first, ' ', last)", { first: 'Иван', last: 'Петров' })).toBe(
      'Иван Петров'
    );
  });

  it('DAYS_BETWEEN разница в днях', () => {
    expect(evaluateFormula("DAYS_BETWEEN('2026-01-01', '2026-01-11')", {})).toBe(10);
    expect(evaluateFormula("DAYS_BETWEEN('2026-01-11', '2026-01-01')", {})).toBe(-10);
  });

  it('DAYS_BETWEEN с невалидной датой → null', () => {
    expect(evaluateFormula("DAYS_BETWEEN('не дата', '2026-01-01')", {})).toBeNull();
  });

  it('TODAY возвращает ISO-дату YYYY-MM-DD', () => {
    const today = evaluateFormula('TODAY()', {});
    expect(typeof today).toBe('string');
    expect(today as string).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('TODAY учитывает часовой пояс контекста (#728)', () => {
    // 2026-12-26 16:00 UTC = 2026-12-27 01:00 в Asia/Yakutsk (UTC+9).
    const yakutskMorning = new Date('2026-12-26T16:00:00.000Z');
    expect(evaluateFormula('TODAY()', {}, { timeZone: 'Asia/Yakutsk', now: yakutskMorning })).toBe('2026-12-27');
    expect(evaluateFormula('TODAY()', {}, { timeZone: 'UTC', now: yakutskMorning })).toBe('2026-12-26');
    expect(evaluateFormula('DAYS_BETWEEN(due, TODAY())', { due: '2026-12-26' }, { timeZone: 'Asia/Yakutsk', now: yakutskMorning })).toBe(1);
    expect(evaluateFormula('ADD_DAYS(TODAY(), 3)', {}, { timeZone: 'Asia/Yakutsk', now: yakutskMorning })).toBe('2026-12-30');

    // Ровно полночь 00:00:00 в Asia/Yakutsk (en-US Intl может отдавать hour=24).
    const yakutskMidnight = new Date('2026-12-26T15:00:00.000Z');
    expect(evaluateFormula('TODAY()', {}, { timeZone: 'Asia/Yakutsk', now: yakutskMidnight })).toBe('2026-12-27');

    // Западный пояс: 2026-12-27 02:00 UTC = 2026-12-26 18:00 в America/Los_Angeles (UTC-8).
    const laEvening = new Date('2026-12-27T02:00:00.000Z');
    expect(evaluateFormula('TODAY()', {}, { timeZone: 'America/Los_Angeles', now: laEvening })).toBe('2026-12-26');

    // Некорректный пояс безопасно откатывается на UTC.
    expect(evaluateFormula('TODAY()', {}, { timeZone: 'Invalid/Zone', now: yakutskMorning })).toBe('2026-12-26');
  });

  it('NOW возвращает ISO datetime и уважает options.now', () => {
    const now = evaluateFormula('NOW()', {});
    expect(typeof now).toBe('string');
    expect(now as string).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    const fixed = new Date('2026-12-26T16:00:00.000Z');
    expect(evaluateFormula('NOW()', {}, { now: fixed })).toBe('2026-12-26T16:00:00.000Z');
  });

  it('неизвестная функция → null (не бросает)', () => {
    expect(evaluateFormula('UNKNOWN_FN(1, 2)', {})).toBeNull();
  });
});

describe('точечные ссылки на dataTag', () => {
  it('разрешает dataTag.smeta.total', () => {
    const scope = { dataTag: { smeta: { total: 5000 } } };
    expect(evaluateFormula('dataTag.smeta.total + 100', scope)).toBe(5100);
  });

  it('отсутствующий вложенный путь → null', () => {
    const scope = { dataTag: { smeta: {} } };
    expect(evaluateFormula('dataTag.smeta.total', scope)).toBeNull();
    expect(evaluateFormula('dataTag.missing.total', scope)).toBeNull();
  });
});

describe('функции — математика/строки/даты (расширение)', () => {
  it('математика: SUM/AVG/POWER/SQRT/MOD/SIGN', () => {
    expect(evaluateFormula('SUM(a, b, c)', { a: 1, b: 2, c: 3 })).toBe(6);
    expect(evaluateFormula('AVG(a, b, c)', { a: 1, b: 2, c: 3 })).toBe(2);
    expect(evaluateFormula('POWER(a, b)', { a: 2, b: 10 })).toBe(1024);
    expect(evaluateFormula('SQRT(a)', { a: 16 })).toBe(4);
    expect(evaluateFormula('SQRT(a)', { a: -1 })).toBeNull();
    expect(evaluateFormula('MOD(a, b)', { a: 10, b: 3 })).toBe(1);
    expect(evaluateFormula('MOD(a, b)', { a: 10, b: 0 })).toBeNull();
    expect(evaluateFormula('SIGN(a)', { a: -5 })).toBe(-1);
  });
  it('строки: UPPER/LOWER/TRIM/LEN/LEFT/RIGHT/MID/REPLACE/CONTAINS/ISBLANK', () => {
    expect(evaluateFormula('UPPER(s)', { s: 'abc' })).toBe('ABC');
    expect(evaluateFormula('LOWER(s)', { s: 'ABC' })).toBe('abc');
    expect(evaluateFormula('TRIM(s)', { s: '  x  ' })).toBe('x');
    expect(evaluateFormula('LEN(s)', { s: 'hello' })).toBe(5);
    expect(evaluateFormula('LEFT(s, n)', { s: 'hello', n: 2 })).toBe('he');
    expect(evaluateFormula('RIGHT(s, n)', { s: 'hello', n: 2 })).toBe('lo');
    expect(evaluateFormula('MID(s, a, b)', { s: 'hello', a: 2, b: 3 })).toBe('ell');
    expect(evaluateFormula('REPLACE(s, a, b)', { s: 'a-b-c', a: '-', b: '+' })).toBe('a+b+c');
    expect(evaluateFormula('CONTAINS(s, sub)', { s: 'hello', sub: 'ell' })).toBe(true);
    expect(evaluateFormula('CONTAINS(s, sub)', { s: 'hello', sub: 'zzz' })).toBe(false);
    expect(evaluateFormula('ISBLANK(s)', { s: '' })).toBe(true);
    expect(evaluateFormula('ISBLANK(s)', { s: 'x' })).toBe(false);
  });
  it('даты: YEAR/MONTH/DAY/ADD_DAYS', () => {
    expect(evaluateFormula('YEAR(d)', { d: '2026-06-28' })).toBe(2026);
    expect(evaluateFormula('MONTH(d)', { d: '2026-06-28' })).toBe(6);
    expect(evaluateFormula('DAY(d)', { d: '2026-06-28' })).toBe(28);
    expect(evaluateFormula('ADD_DAYS(d, n)', { d: '2026-01-30', n: 5 })).toBe('2026-02-04');
  });
});
