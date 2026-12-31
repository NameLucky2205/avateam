import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  rowScope, scopeLegend, validateFormula, evalFormulaColumn, evalFormulaColumns,
} from './report-formulas';
import type { ReportPivot } from '../api';

/**
 * Вычисляемые колонки отчёта. Считаются в браузере поверх агрегата, поэтому
 * главное здесь — что имена разрешаются в нужные числа, а всё непонятное даёт
 * прочерк или внятную ошибку, а не молчаливый ноль.
 *
 *            «а»    «б»    итог
 *   строка x   2      1      3
 *   строка y   1     null    1     (сочетания y×б нет)
 *   итог кол   3      1      4
 */
const pivot: ReportPivot = {
  columns: [
    { key: 'а', label: 'а', color: null, total: 3 },
    { key: 'б', label: 'б', color: null, total: 1 },
  ],
  rows: [
    { key: 'x', label: 'x', color: null, values: [2, 1], total: 3 },
    { key: 'y', label: 'y', color: null, values: [1, null], total: 1 },
  ],
  grandTotal: 4,
  truncatedRows: 0,
  truncatedColumns: 0,
};

describe('scope вычисляемой колонки', () => {
  it('имена разрешаются в значения строки, колонок и итогов', () => {
    expect(rowScope(0, pivot)).toEqual({ total: 3, grand: 4, c1: 2, t1: 3, c2: 1, t2: 1 });
  });

  it('пустая ячейка даёт null, а не ноль', () => {
    expect(rowScope(1, pivot).c2).toBeNull();
  });

  it('подсказка называет колонки их метками', () => {
    expect(scopeLegend(pivot)).toEqual([
      'total — итог строки',
      'grand — общий итог',
      'c1 — «а», t1 — её итог',
      'c2 — «б», t2 — её итог',
    ]);
  });
});

describe('проверка выражения', () => {
  it('корректное выражение — без ошибки', () => {
    expect(validateFormula('total / grand * 100', pivot)).toBeNull();
  });

  it('незнакомое имя названо явно, а не превращается в прочерки', () => {
    // кириллица в идентификаторы движка не проходит — ловит токенайзер
    expect(validateFormula('c1 + выручка', pivot)).toContain('Недопустимый символ');
    expect(validateFormula('c1 + c9', pivot)).toBe('Неизвестные имена: c9');
  });

  it('синтаксическая ошибка возвращается текстом', () => {
    expect(validateFormula('c1 +', pivot)).toBeTruthy();
  });

  it('пустое выражение', () => {
    expect(validateFormula('   ', pivot)).toBe('Пустое выражение');
  });
});

describe('вычисление по строкам', () => {
  it('доля строки от общего итога', () => {
    expect(evalFormulaColumn('total / grand * 100', pivot)).toEqual([75, 25]);
  });

  it('разница колонок; пустая ячейка не превращается в ноль', () => {
    expect(evalFormulaColumn('c1 - c2', pivot)).toEqual([1, null]);
  });

  it('доля ячейки в итоге своей колонки', () => {
    const [x, y] = evalFormulaColumn('c1 / t1 * 100', pivot);
    expect(x).toBeCloseTo(66.667, 3);
    expect(y).toBeCloseTo(33.333, 3);
  });

  it('функции из whitelist движка доступны', () => {
    expect(evalFormulaColumn('ROUND(total / grand * 100, 1)', pivot)).toEqual([75, 25]);
    expect(evalFormulaColumn('IF(total > 2, 1, 0)', pivot)).toEqual([1, 0]);
    expect(evalFormulaColumn('COALESCE(c2, 0)', pivot)).toEqual([1, 0]);
  });

  it('деление на ноль даёт прочерк, а не бесконечность', () => {
    expect(evalFormulaColumn('total / 0', pivot)).toEqual([null, null]);
  });
});

describe('набор колонок целиком', () => {
  it('считает валидные и помечает ошибочные', () => {
    const res = evalFormulaColumns(
      [
        { name: 'Доля', expr: 'total / grand * 100' },
        { name: 'Битая', expr: 'c1 + нет' },
      ],
      pivot,
    );
    expect(res[0]).toEqual({ name: 'Доля', error: null, values: [75, 25] });
    expect(res[1]?.error).toBeTruthy();
    expect(res[1]?.values).toEqual([]);
  });

  it('без формул или без сводной — пусто', () => {
    expect(evalFormulaColumns([], pivot)).toEqual([]);
    expect(evalFormulaColumns([{ name: 'x', expr: 'total' }], undefined)).toEqual([]);
  });
});

describe('#728 — TODAY() в формулах отчёта учитывает часовой пояс', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('использует переданный часовой пояс (Asia/Yakutsk vs UTC vs America/Los_Angeles)', () => {
    const yakutskMorning = new Date('2026-12-26T16:00:00.000Z');
    expect(
      evalFormulaColumn("DAYS_BETWEEN('2026-12-26', TODAY())", pivot, {
        timeZone: 'Asia/Yakutsk',
        now: yakutskMorning,
      }),
    ).toEqual([1, 1]);
    expect(
      evalFormulaColumn("DAYS_BETWEEN('2026-12-26', TODAY())", pivot, {
        timeZone: 'UTC',
        now: yakutskMorning,
      }),
    ).toEqual([0, 0]);

    const res = evalFormulaColumns(
      [{ name: 'День', expr: 'DAY(TODAY())' }],
      pivot,
      { timeZone: 'Asia/Yakutsk', now: yakutskMorning },
    );
    expect(res[0]).toEqual({ name: 'День', error: null, values: [27, 27] });

    const laEvening = new Date('2026-12-27T02:00:00.000Z');
    expect(
      evalFormulaColumn('DAY(TODAY())', pivot, {
        timeZone: 'America/Los_Angeles',
        now: laEvening,
      }),
    ).toEqual([26, 26]);
  });

  it('без явного пояса берёт пояс браузера, а не жёсткий UTC', () => {
    const original = Intl.DateTimeFormat.prototype.resolvedOptions;
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (this: Intl.DateTimeFormat) {
      return { ...original.call(this), timeZone: 'Asia/Yakutsk' };
    });

    const yakutskMorning = new Date('2026-12-26T16:00:00.000Z');
    expect(evalFormulaColumn('DAY(TODAY())', pivot, { now: yakutskMorning })).toEqual([27, 27]);
  });
});
