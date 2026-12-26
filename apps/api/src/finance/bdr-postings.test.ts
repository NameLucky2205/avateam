import { describe, expect, it } from 'vitest';
import { accountClass, classifyChart, factFromPostings } from './bdr-postings.js';
import type { OnecPosting } from '../integrations/onec.js';

// Факт БДР из проводок управленческого учёта 1С: затрата — расход в тот момент,
// когда она пришла на 20, 25, 26 или расходный субсчёт 90/91 извне. Закрытие
// месяца переносит её между этими счетами и итог не меняет — двойного счёта нет.

const ref = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const chartRows: Array<[string, string, string | null]> = [
  ['20', '20', null], ['25', '25', null], ['26', '26', null], ['41', '41', null],
  ['51', '51', null], ['60', '60', null], ['62', '62', null], ['68.04', '68.04', null], ['68.12', '68.12', null],
  ['69', '69', null], ['70', '70', null], ['84', '84', null],
  ['90', '90', null], ['90.01', '90.01', '90'], ['90.02', '90.02', '90'], ['90.08', '90.08', '90'],
  ['90.09', '90.09', '90'], ['91', '91', null], ['91.02', '91.02', '91'],
  ['99', '99', null], ['99.01', '99.01', '99'], ['99.02', '99.02', '99'],
  ['00', '00', null], ['fx', '', '91.02'], ['rent', 'Аренда', '26'],
];
const keys = new Map(chartRows.map(([key], i) => [key, ref(i + 1)]));
const R = (key: string) => keys.get(key) as string;
const chart = new Map(chartRows.map(([key, code, parent]) => [R(key), { code, parentRef: parent ? R(parent) : null }]));
const classes = classifyChart(chart);
const p = (dr: string, cr: string, amount: number): OnecPosting => ({ dr: keys.get(dr) ?? dr, cr: keys.get(cr) ?? cr, scenario: null, amount });
const fact = (postings: OnecPosting[]) => factFromPostings(postings, classes);

describe('счета БДР по коду', () => {
  it('доходы — 90.01 и 91.01, расходы — 20, 25, 26, 44 и прочие субсчета 90 и 91, 99 — profit_loss, 68 — tax_payable, внутренние — 90.09, 91.09, 00', () => {
    const got = Object.fromEntries(
      ['90.01', '91.01.1', '90.02', '90.08', '91.03', '20', '25.01', '26', '44', '90.09', '91.09', '99.01', '68.04', '90', '00',
        '51', '41', '97', '200', '9', '']
        .map((code) => [code, accountClass(code)]),
    );
    expect(got).toEqual({
      '90.01': 'income', '91.01.1': 'income', '90.02': 'expense', '90.08': 'expense', '91.03': 'expense',
      '20': 'expense', '25.01': 'expense', '26': 'expense', '44': 'expense', '90.09': 'internal', '91.09': 'internal',
      '99.01': 'profit_loss', '68.04': 'tax_payable', '90': 'internal', '00': 'internal',
      '51': 'other', '41': 'other', '97': 'other', '200': 'other', '9': 'other', '': 'other',
    });
  });

  it('«90.1» и «90.01» — один счёт: части кода сравниваются как числа', () => {
    expect([' 90.1 ', '90.9', '91.1', '90.2'].map(accountClass)).toEqual(['income', 'internal', 'income', 'expense']);
  });

  it('субсчёт без кода или с кодом не по шаблону берёт класс у ближайшего родителя', () => {
    expect([classes.get(R('fx')), classes.get(R('rent'))]).toEqual(['expense', 'expense']);
  });
});

describe('факт БДР из проводок', () => {
  it('зарплата и взносы на 20, услуги на 26 — расход в месяце начисления, без закрытия месяца', () => {
    expect(fact([p('20', '70', 100_000), p('20', '69', 30_000), p('26', '60', 5_000)])).toEqual([
      { accountRef: R('20'), income: 0, expense: 130_000 },
      { accountRef: R('26'), income: 0, expense: 5_000 },
    ]);
  });

  it('закрытие месяца не меняет факт: 25→20→90.02, 26→90.08 и закрытие 90 на 99 — внутренние переносы', () => {
    const before = [p('25', '70', 40_000), p('20', '70', 100_000), p('26', '60', 5_000), p('62', '90.01', 300_000)];
    const closing = [
      p('20', '25', 40_000), p('90.02', '20', 140_000), p('90.08', '26', 5_000),
      p('90.01', '90.09', 300_000), p('90.09', '90.02', 140_000), p('90.09', '90.08', 5_000), p('90.09', '99', 155_000),
    ];
    expect(fact([...before, ...closing])).toEqual(fact(before));
    expect(fact(before).reduce((s, r) => s + r.expense, 0)).toBe(145_000);
  });

  it('продукция на складе — ещё не расход; себестоимость товара — расход при продаже', () => {
    expect(fact([p('20', '70', 1_000), p('41', '20', 1_000)])).toEqual([]);
    expect(fact([p('41', '60', 500), p('90.02', '41', 1_500)])).toEqual([
      { accountRef: R('90.02'), income: 0, expense: 1_500 },
    ]);
  });

  it('выручка за вычетом возврата; деньги и расчёты (51, 60, 62) в БДР не попадают', () => {
    expect(fact([p('62', '90.01', 1_000), p('90.01', '62', 100), p('51', '62', 900), p('60', '51', 300)])).toEqual([
      { accountRef: R('90.01'), income: 900, expense: 0 },
    ]);
  });

  it('ввод начальных остатков через 00 — не расход месяца', () => {
    expect(fact([p('20', '00', 50_000), p('26', '00', 7_000), p('00', '90.01', 1_000)])).toEqual([]);
  });

  it('счёт, которого нет в плане счетов, считается внешним; копейки округляются', () => {
    const unknown = ref(999);
    expect(fact([p('fx', unknown, 0.1), p('fx', unknown, 0.2)])).toEqual([
      { accountRef: R('fx'), income: 0, expense: 0.3 },
    ]);
  });

  it('начисление налога на прибыль / УСН (99.* ↔ 68.*) попадает в расходы БДР, а реформация 99 → 84 — нет', () => {
    expect(fact([
      p('99.02', '68.04', 25_000),
      p('99.01', '68.12', 12_000),
      p('68.12', '99.01', 2_000),
      p('99', '84', 100_000),
      p('26', '68.04', 1_500),
    ])).toEqual([
      { accountRef: R('99.02'), income: 0, expense: 25_000 },
      { accountRef: R('99.01'), income: 0, expense: 10_000 },
      { accountRef: R('26'), income: 0, expense: 1_500 },
    ]);
  });
});
