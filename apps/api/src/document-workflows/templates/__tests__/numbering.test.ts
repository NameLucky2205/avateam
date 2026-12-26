import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NUMBER_RULE, LEGACY_DEFAULT_NUMBER_RULE, checkNumberRule, counterYear, formatContractNumber, maxExistingSeq,
  parseContractNumber, ruleNeedsSeries, workingNumberRule,
} from '../numbering.js';

/** Правило с серией: «У-015/26». До 16.10.2026 оно было правилом по умолчанию. */
const SERIES_RULE = LEGACY_DEFAULT_NUMBER_RULE;

/**
 * Номер договора — то, по чему его ищут годами, и то, по чему 1С связывает
 * с ним счета. Повтор номера хуже пропуска, поэтому счётчик стартует после
 * максимального уже существующего номера серии, а разбор существующих
 * номеров прощает пробелы, регистр и «длинное» тире, набранные руками.
 */
describe('правило номера', () => {
  it('по умолчанию — без серии: номер из трёх цифр и год двумя, работает сразу', () => {
    expect(ruleNeedsSeries(DEFAULT_NUMBER_RULE)).toBe(false);
    expect(formatContractNumber(DEFAULT_NUMBER_RULE, { series: '', seq: 15, year: 2026 })).toBe('015/26');
  });

  it('прежнее правило по умолчанию без серии читается как новое; набранное руками — как есть', () => {
    expect(workingNumberRule('', LEGACY_DEFAULT_NUMBER_RULE)).toBe(DEFAULT_NUMBER_RULE);
    expect(workingNumberRule('У', LEGACY_DEFAULT_NUMBER_RULE)).toBe(LEGACY_DEFAULT_NUMBER_RULE);
    expect(workingNumberRule('', '{серия}/{seq}')).toBe('{серия}/{seq}');
  });

  it('с серией — серия, номер из трёх цифр и год двумя', () => {
    expect(formatContractNumber(SERIES_RULE, { series: 'У', seq: 15, year: 2026 })).toBe('У-015/26');
  });

  it('номер длиннее ширины не обрезается', () => {
    expect(formatContractNumber(SERIES_RULE, { series: 'У', seq: 1234, year: 2026 })).toBe('У-1234/26');
  });

  it('понимает год четырьмя цифрами и номер без ширины', () => {
    expect(formatContractNumber('{серия}{seq:4}-{yyyy}', { series: 'Д', seq: 15, year: 2026 })).toBe('Д0015-2026');
    expect(formatContractNumber('{seq}', { series: '', seq: 7, year: 2026 })).toBe('7');
    expect(formatContractNumber('{series}/{seq:2}', { series: 'ЛЦ', seq: 3, year: 2026 })).toBe('ЛЦ/03');
  });

  it('без серии правило с серией номер не выдаёт', () => {
    expect(() => formatContractNumber(SERIES_RULE, { series: '', seq: 1, year: 2026 })).toThrow(/серию/);
  });

  it('правило без номера, с двумя номерами или с незнакомой частью — отклоняется по-человечески', () => {
    expect(checkNumberRule(SERIES_RULE)).toEqual({ ok: true });
    expect(checkNumberRule('{серия}-{yy}')).toEqual({ ok: false, message: expect.stringContaining('{seq') });
    expect(checkNumberRule('{seq}-{seq}')).toEqual({ ok: false, message: expect.stringContaining('один раз') });
    expect(checkNumberRule('{серия}-{nope}')).toEqual({ ok: false, message: expect.stringContaining('{nope}') });
    expect(checkNumberRule('{seq:0}')).toEqual({ ok: false, message: expect.stringContaining('{seq:0}') });
    expect(checkNumberRule('a{b')).toEqual({ ok: false, message: expect.stringContaining('скобк') });
    expect(checkNumberRule('{seq}'.padEnd(80, 'x')).ok).toBe(false);
  });

  it('счётчик по году — только если год есть в номере, иначе номера повторились бы', () => {
    expect(counterYear(SERIES_RULE, 2026)).toBe(2026);
    expect(counterYear('{серия}-{seq:3}', 2026)).toBe(0);
  });
});

describe('разбор существующих номеров', () => {
  it('разбирает номер по правилу', () => {
    expect(parseContractNumber(SERIES_RULE, 'У', 'У-015/26')).toEqual({ seq: 15, year: 2026 });
    expect(parseContractNumber('{серия}{seq:4}-{yyyy}', 'Д', 'Д0015-2026')).toEqual({ seq: 15, year: 2026 });
    expect(parseContractNumber('{серия}-{seq:3}', 'У', 'У-7')).toEqual({ seq: 7, year: null });
  });

  it('прощает регистр, пробелы, длинное тире и неразрывный пробел', () => {
    expect(parseContractNumber(SERIES_RULE, 'У', 'у-15/26')).toEqual({ seq: 15, year: 2026 });
    expect(parseContractNumber(SERIES_RULE, 'У', ' У – 015 / 26 ')).toEqual({ seq: 15, year: 2026 });
    expect(parseContractNumber(SERIES_RULE, 'У', 'У — 015/26')).toEqual({ seq: 15, year: 2026 });
  });

  it('чужая серия и мусор не разбираются', () => {
    expect(parseContractNumber(SERIES_RULE, 'У', 'Д-015/26')).toBeNull();
    expect(parseContractNumber(SERIES_RULE, 'У', 'договор от 12.10')).toBeNull();
    expect(parseContractNumber(SERIES_RULE, 'У', 'У-015/2026')).toBeNull();
  });

  it('серия со спецсимволами регэкспа не ломает разбор', () => {
    expect(parseContractNumber('{серия}-{seq}', 'A.B', 'A.B-5')).toEqual({ seq: 5, year: null });
    expect(parseContractNumber('{серия}-{seq}', 'A.B', 'AxB-5')).toBeNull();
  });

  it('старт счётчика — после максимального номера своей серии и года', () => {
    const numbers = ['У-015/26', 'У-007/26', 'У-120/25', 'мусор', 'Д-500/26', null, 'у-16/26'];
    expect(maxExistingSeq(SERIES_RULE, 'У', 2026, numbers)).toBe(16);
    expect(maxExistingSeq(SERIES_RULE, 'У', 2027, numbers)).toBe(0);
    expect(maxExistingSeq('{серия}-{seq}', 'У', 2026, ['У-3', 'У-9'])).toBe(9);
  });
});
