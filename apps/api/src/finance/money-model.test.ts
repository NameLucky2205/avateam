import { describe, expect, it } from 'vitest';
import { buildMoneyReport, isTransferItem, type BuildMoneyInput } from './money-model.js';
import { factScenarioRefs } from './scenarios.js';
import type { OnecCatalogItem, OnecMoneyMovement, OnecMoneyParty, OnecMoneyPlace } from '../integrations/onec.js';

// Деньги из 1С: колонки — месяцы периода (и через границу года); приход — в
// поступления, расход — в выплаты, переводы между своими счетами — отдельно,
// плановые сценарии в факт не попадают. Разрез «по контрагентам» даёт те же
// итоги, что и «по статьям», а переводов в нём нет — это свои счета.

const ref = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const item = (n: number, title: string, parent: number | null = null, predefined: string | null = null): OnecCatalogItem =>
  ({ ref: ref(n), title, parentRef: parent ? ref(parent) : null, isFolder: false, predefined });
const SALES = item(1, 'Оплата от покупателей', 9);
const PAYROLL = item(2, 'Заработная плата', 10);
const TRANSFER = item(3, 'Перемещение денежных средств');
const INCOME_GROUP = { ...item(9, 'Поступления'), isFolder: true };
const OUTCOME_GROUP = { ...item(10, 'Выплаты'), isFolder: true };
const items = new Map([SALES, PAYROLL, TRANSFER, INCOME_GROUP, OUTCOME_GROUP].map((i) => [i.ref, i]));
const FACT = item(20, 'Фактический', null, 'Фактический');
const BUDGET = item(21, 'Бюджет 2026');
const SBER: OnecMoneyPlace = { ref: ref(30), kind: 'bank' };
const TBANK: OnecMoneyPlace = { ref: ref(31), kind: 'bank' };
const CASH: OnecMoneyPlace = { ref: ref(32), kind: 'cash' };
const CLIENT: OnecMoneyParty = { ref: ref(40), catalog: 'Catalog_Контрагенты' };
const IVANOV: OnecMoneyParty = { ref: ref(41), catalog: 'Catalog_Сотрудники' };
const OWN: OnecMoneyParty = { ref: ref(31), catalog: 'Catalog_БанковскиеСчета' };
const NOBODY: OnecMoneyParty = { ref: null, catalog: null };
const mv = (itemRef: string | null, place: OnecMoneyPlace, party: OnecMoneyParty, income: number, outcome: number, scenarioRef: string | null = null): OnecMoneyMovement =>
  ({ itemRef, place, party, scenarioRef, income, outcome });

function input(overrides: Partial<BuildMoneyInput> = {}): BuildMoneyInput {
  return {
    columns: ['2025-12', '2026-01', '2026-02'],
    by: 'item',
    months: [
      { key: '2026-01', fetchedAt: '2026-10-28T10:00:00.000Z', movements: [
        mv(SALES.ref, SBER, CLIENT, 1000, 0), mv(PAYROLL.ref, SBER, IVANOV, 0, 400, FACT.ref),
        mv(TRANSFER.ref, SBER, OWN, 0, 300), mv(TRANSFER.ref, TBANK, OWN, 300, 0),
        mv(PAYROLL.ref, SBER, IVANOV, 0, 9999, BUDGET.ref),
      ] },
      { key: '2026-02', fetchedAt: '2026-10-28T10:05:00.000Z', movements: [
        mv(SALES.ref, TBANK, CLIENT, 500.555, 20), mv(null, CASH, NOBODY, 0, 10),
      ] },
      // Месяц вне колонок периода в отчёт не попадает.
      { key: '2025-06', fetchedAt: '2026-10-28T09:00:00.000Z', movements: [mv(SALES.ref, SBER, CLIENT, 77, 0)] },
    ],
    items,
    scenarios: [FACT, BUDGET],
    balances: [{ place: SBER, amount: 5000 }, { place: TBANK, amount: 700 }, { place: { ref: ref(33), kind: 'bank' }, amount: 0 }],
    placeTitles: new Map([[SBER.ref!, 'Сбербанк'], [TBANK.ref!, 'ТБанк']]),
    partyTitles: new Map([[CLIENT.ref!, 'ООО Ромашка'], [IVANOV.ref!, 'Иванов И. И.']]),
    error: null,
    ...overrides,
  };
}

describe('money from 1C', () => {
  it('recognises transfer items and fact scenarios', () => {
    expect(isTransferItem(TRANSFER)).toBe(true);
    expect(isTransferItem(item(4, 'Снятие наличных в банке'))).toBe(true);
    expect(isTransferItem(item(5, 'Прочее', null, 'ПеремещениеДенежныхСредств'))).toBe(true);
    expect(isTransferItem(item(6, 'Инкассация выручки'))).toBe(true);
    // Банковские расходы, похожие на перевод по словам, — это выплаты.
    expect(isTransferItem(item(7, 'Комиссия за снятие наличных'))).toBe(false);
    expect(isTransferItem(item(8, 'Услуги инкассации'))).toBe(false);
    expect(isTransferItem(SALES)).toBe(false);
    expect(isTransferItem(undefined)).toBe(false);
    expect([...factScenarioRefs([FACT, BUDGET, item(22, 'Факт'), item(23, 'Факт + прогноз'), item(24, 'Факт', null, 'Бюджет')])]).toEqual([FACT.ref, ref(22)]);
  });

  it('by item: receipts and payments by cash flow item over the period columns, transfers apart, plan dropped', () => {
    const r = buildMoneyReport(input());
    expect(r.columns).toEqual(['2025-12', '2026-01', '2026-02']);
    expect(r.months).toEqual(['2026-01', '2026-02']);
    expect(r.rows.map((x) => [x.section, x.title, x.group, x.byMonth, x.total])).toEqual([
      ['income', 'Оплата от покупателей', 'Поступления', [0, 1000, 500.56], 1500.56],
      ['outcome', 'Заработная плата', 'Выплаты', [0, 400, 0], 400],
      ['outcome', 'Оплата от покупателей', 'Поступления', [0, 0, 20], 20],
      ['outcome', 'Без статьи', null, [0, 0, 10], 10],
      ['transfer', 'Перемещение денежных средств', null, [0, 0, 0], 0],
    ]);
    expect([r.income, r.outcome, r.net]).toEqual([[0, 1000, 500.56], [0, 400, 30], [0, 600, 470.56]]);
    expect(r.transfers).toEqual([0, 0, 0]);
    expect(r.planExcluded).toEqual([{ title: 'Бюджет 2026', amount: 9999 }]);
    expect(r.asOf).toBe('2026-10-28T10:00:00.000Z');
  });

  it('by party: the same totals, rows are who the money came from or went to, no transfers', () => {
    const byItem = buildMoneyReport(input());
    const r = buildMoneyReport(input({ by: 'party' }));
    expect(r.rows.map((x) => [x.section, x.title, x.group, x.catalog, x.total])).toEqual([
      ['income', 'ООО Ромашка', 'Контрагент', 'Catalog_Контрагенты', 1500.56],
      ['outcome', 'Иванов И. И.', 'Сотрудник', 'Catalog_Сотрудники', 400],
      ['outcome', 'ООО Ромашка', 'Контрагент', 'Catalog_Контрагенты', 20],
      ['outcome', 'Без контрагента', null, null, 10],
      ['transfer', 'Перемещение денежных средств', null, null, 0],
    ]);
    expect([r.income, r.outcome]).toEqual([byItem.income, byItem.outcome]);
    expect(buildMoneyReport(input({ by: 'party', partyTitles: new Map() })).rows[0]?.title).toBe('Контрагент без названия');
  });

  it('lists accounts with balance, per-column movement and the last month with movement', () => {
    const r = buildMoneyReport(input());
    expect(r.accounts.map((a) => [a.title, a.balance, a.lastMonth, a.income, a.outcome])).toEqual([
      ['Сбербанк', 5000, '2026-01', [0, 1000, 0], [0, 700, 0]],
      ['ТБанк', 700, '2026-02', [0, 300, 500.56], [0, 0, 20]],
      ['Касса без названия', 0, '2026-02', [0, 0, 0], [0, 0, 10]],
      ['Счёт без названия', 0, null, [0, 0, 0], [0, 0, 0]],
    ]);
    expect(r.balanceTotal).toBe(5700);
  });

  it('shows unknown balances as unknown, not as zero', () => {
    const r = buildMoneyReport(input({ balances: null }));
    expect(r.balanceTotal).toBeNull();
    expect(r.accounts.every((a) => a.balance === null)).toBe(true);
  });

  it('without a fact scenario only accepts untagged movements and warns', () => {
    const r = buildMoneyReport(input({ scenarios: [BUDGET] }));
    expect(r.planExcluded.map((v) => v.amount)).toEqual([400, 9999]);
    expect(r.income[1]).toBe(1000);
    expect(r.outcome[1]).toBe(0);
    expect(r.error).toBe('Движения 1С со сценарием исключены из факта — нет справочника сценариев или в нём нет «Фактического»');
  });

  it('does not pretend the totals are right without the item catalog', () => {
    const r = buildMoneyReport(input({ items: new Map(), error: 'Статьи ДДС не получены' }));
    expect(r.error).toContain('Статьи ДДС не получены');
    expect(r.error).toContain('2026-01, 2026-02');
    expect(r.income).toEqual([0, null, null]);
    expect(r.outcome).toEqual([0, null, null]);
  });

  it.each(['item', 'party'] as const)('при пропаже статьи перевода скрывает валовые суммы, сохраняет поток и счета (%s)', (by) => {
    const partial = new Map(items);
    partial.delete(TRANSFER.ref);
    const r = buildMoneyReport(input({ by, items: partial }));
    expect(r.error).toContain('2026-01');
    expect(r.incompleteMonths).toEqual(['2026-01']);
    expect(r.income).toEqual([0, null, 500.56]);
    expect(r.outcome).toEqual([0, null, 30]);
    expect(r.net).toEqual([0, 600, 470.56]);
    expect(r.rows.every((row) => row.byMonth[1] === null && row.total === null)).toBe(true);
    expect(r.accounts).toEqual(buildMoneyReport(input()).accounts);
  });

  it('не блокирует факт без статьи, движение плана и потерянную статью вне периода', () => {
    const r = buildMoneyReport(input({ months: [
      { key: '2026-01', fetchedAt: 'x', movements: [mv(null, CASH, NOBODY, 40, 0), mv(ref(80), TBANK, OWN, 99, 0, BUDGET.ref)] },
      { key: '2026-03', fetchedAt: 'x', movements: [mv(ref(80), TBANK, OWN, 99, 0)] },
    ] }));
    expect(r.income).toEqual([0, 40, 0]);
    expect(r.error).toBeNull();
    expect(r.planExcluded).toEqual([{ title: 'Бюджет 2026', amount: 99 }]);
  });

  it.each(['item', 'party'] as const)('если распознана только одна сторона перевода, поток неизвестен до сверки (%s)', (by) => {
    const other = item(81, 'Перевод между счетами');
    const months = [
      { key: '2025-12', fetchedAt: 'x', movements: [mv(SALES.ref, SBER, CLIENT, 50, 0)] },
      { key: '2026-01', fetchedAt: 'x', movements: [
        mv(TRANSFER.ref, SBER, OWN, 0, 300), mv(other.ref, TBANK, OWN, 300, 0),
      ] },
      { key: '2026-02', fetchedAt: 'x', movements: [
        mv(TRANSFER.ref, SBER, OWN, 300, 0), mv(other.ref, TBANK, OWN, 0, 300),
      ] },
    ];
    const partial = buildMoneyReport(input({ by, months }));
    expect(partial.transfers).toEqual([0, -300, 300]);
    expect(partial.net).toEqual([50, null, null]);
    expect(partial.error).toContain('Чистый поток');
    const full = buildMoneyReport(input({ by, months, items: new Map(items).set(other.ref, other) }));
    expect(full.net).toEqual([50, 0, 0]);
    expect(full.transfers).toEqual([0, 0, 0]);
    expect(full.accounts).toEqual(partial.accounts);
    expect(full.error).toBeNull();
  });

  it.each(['item', 'party'] as const)('не взаимозачитывает пропавшие статьи между месяцами и друг с другом (%s)', (by) => {
    const other = item(81, 'Перевод между счетами');
    const months = [
      { key: '2025-12', fetchedAt: 'x', movements: [
        mv(TRANSFER.ref, SBER, OWN, 0, 300), mv(other.ref, TBANK, OWN, 300, 0),
      ] },
      { key: '2026-01', fetchedAt: 'x', movements: [mv(TRANSFER.ref, SBER, OWN, 0, 300)] },
      { key: '2026-02', fetchedAt: 'x', movements: [mv(TRANSFER.ref, TBANK, OWN, 300, 0)] },
    ];
    const partial = buildMoneyReport(input({ by, months, items: new Map() }));
    expect(partial.transfers).toEqual([0, 0, 0]);
    expect(partial.net).toEqual([null, null, null]);
    expect(partial.error).toContain('Чистый поток за 2025-12, 2026-01, 2026-02');
    const full = buildMoneyReport(input({ by, months, items: new Map(items).set(other.ref, other) }));
    expect(full.net).toEqual([0, 0, 0]);
    expect(full.accounts).toEqual(partial.accounts);
  });

  it('при расхождении известных переводов скрывает поток даже при нулевом балансе пропавшей статьи', () => {
    const r = buildMoneyReport(input({ months: [
      { key: '2026-01', fetchedAt: 'x', movements: [
        mv(TRANSFER.ref, SBER, OWN, 0, 300), mv(ref(81), TBANK, OWN, 30, 0), mv(ref(81), SBER, OWN, 0, 30),
      ] },
    ] }));
    expect(r.transfers).toEqual([0, -300, 0]);
    expect(r.net).toEqual([0, null, 0]);
  });

  it('shows an unbalanced transfer and survives empty input', () => {
    const lopsided = input({ months: [{ key: '2026-02', fetchedAt: 'x', movements: [mv(TRANSFER.ref, SBER, OWN, 0, 300)] }] });
    expect(buildMoneyReport(lopsided).error).toContain('Переводы между своими счетами требуют сверки');
    expect(buildMoneyReport(lopsided).transfers).toEqual([0, 0, -300]);
    const empty = buildMoneyReport(input({ months: [], balances: [], error: 'нет связи' }));
    expect(empty).toMatchObject({ months: [], asOf: null, accounts: [], rows: [], balanceTotal: 0, error: 'нет связи' });
    expect(empty.income).toEqual([0, 0, 0]);
  });
});
