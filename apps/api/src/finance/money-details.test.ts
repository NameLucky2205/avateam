import { describe, expect, it, vi } from 'vitest';
import { documentLabel, moneyDetails, selectPayments, type DetailsFilter } from './money-details.js';
import { resetMoneyCache } from './money-fact.js';
import { monthRange } from './money-periods.js';
import type { OnecCatalogItem, OnecMoneyParty, OnecMoneyPlace, OnecMoneyRecord, OnecPeriod, OnecReader } from '../integrations/onec.js';

// Расшифровка строки до платежа отбирает ровно то, из чего сложена ячейка
// таблицы: тот же раздел, та же статья или тот же контрагент, только факт.

const ref = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const item = (n: number, title: string, predefined: string | null = null): OnecCatalogItem =>
  ({ ref: ref(n), title, parentRef: null, isFolder: false, predefined });
const SALES = item(1, 'Оплата от покупателей');
const TRANSFER = item(3, 'Перемещение денежных средств');
const FACT = item(20, 'Фактический', 'Фактический');
const BUDGET = item(21, 'Бюджет');
const reference = { items: new Map([SALES, TRANSFER].map((i) => [i.ref, i])), scenarios: [FACT, BUDGET] };
const BANK: OnecMoneyPlace = { ref: ref(30), kind: 'bank' };
const CLIENT: OnecMoneyParty = { ref: ref(40), catalog: 'Catalog_Контрагенты' };
const OTHER: OnecMoneyParty = { ref: ref(41), catalog: 'Catalog_Контрагенты' };
const rec = (key: string, itemRef: string | null, party: OnecMoneyParty, income: number, outcome: number, scenarioRef: string | null = null):
  OnecMoneyRecord & { key: string } =>
  ({ key, date: `${key}-10T09:00:00`, document: { ref: ref(60), type: 'Document_ПоступлениеНаСчет' }, itemRef, place: BANK, party, scenarioRef, income, outcome });
const records = [
  rec('2026-01', SALES.ref, CLIENT, 100, 0), rec('2026-02', SALES.ref, CLIENT, 50, 5), rec('2026-02', SALES.ref, OTHER, 7, 0),
  rec('2026-02', SALES.ref, CLIENT, 999, 0, BUDGET.ref), rec('2026-02', TRANSFER.ref, CLIENT, 300, 0),
];
const filter = (f: Partial<DetailsFilter>): DetailsFilter => ({ section: 'income', by: 'item', ref: SALES.ref, catalog: null, month: null, ...f });
const amounts = (f: Partial<DetailsFilter>) => selectPayments(records, reference, filter(f)).map((x) => [x.record.key, x.amount]);

describe('money details down to a payment', () => {
  it('by item: receipts of the item, plan and transfers left out', () => {
    expect(amounts({})).toEqual([['2026-01', 100], ['2026-02', 50], ['2026-02', 7]]);
    expect(amounts({ section: 'outcome' })).toEqual([['2026-02', 5]]);
    expect(amounts({ month: '2026-02' })).toEqual([['2026-02', 50], ['2026-02', 7]]);
  });

  it('by party: payments of that counterparty only, without transfers', () => {
    expect(amounts({ by: 'party', ref: CLIENT.ref, catalog: 'Catalog_Контрагенты' })).toEqual([['2026-01', 100], ['2026-02', 50]]);
    expect(amounts({ by: 'party', ref: CLIENT.ref, catalog: 'Catalog_Сотрудники' })).toEqual([]);
  });

  it('transfers: signed amount of the transfer item', () => {
    expect(amounts({ section: 'transfer', ref: TRANSFER.ref })).toEqual([['2026-02', 300]]);
  });

  it('a cell click reads only its month, names the counterparty and counts every payment', async () => {
    resetMoneyCache();
    const moneyRecords = vi.fn(async (p: OnecPeriod) => records.filter((r) => r.key === `2026-0${p.from.getUTCMonth() + 1}`));
    const reader = {
      moneyRecords, cashflowItems: async () => [SALES, TRANSFER], planningScenarios: async () => [FACT, BUDGET],
      cashDesks: async () => [], bankAccountTitles: async () => [{ ref: BANK.ref!, title: 'Сбербанк', parentRef: null, isFolder: false, predefined: null }],
      partyTitles: async (_c: string, refs: readonly string[]) => refs.map((r) => ({ ref: r, title: r === CLIENT.ref ? 'ООО Ромашка' : 'ИП Петров', parentRef: null, isFolder: false, predefined: null })),
    } as unknown as OnecReader;
    const d = await moneyDetails(1, monthRange('2026-01', '2026-03'), { year: 2026, month: 3 }, filter({ month: '2026-02' }), { readerFor: () => reader, now: () => 0 });
    expect(moneyRecords).toHaveBeenCalledTimes(1);
    expect(d).toMatchObject({ count: 2, total: 57, truncated: false, error: null });
    expect(d.payments.map((p) => [p.date, p.party, p.account, p.item, p.document, p.amount])).toEqual([
      ['2026-02-10', 'ООО Ромашка', 'Сбербанк', 'Оплата от покупателей', 'Поступление на счет', 50],
      ['2026-02-10', 'ИП Петров', 'Сбербанк', 'Оплата от покупателей', 'Поступление на счет', 7],
    ]);
  });

  it('names documents the way 1C shows them', () => {
    expect(documentLabel('Document_ПоступлениеНаСчет')).toBe('Поступление на счет');
    expect(documentLabel('Document_РасходИзКассы')).toBe('Расход из кассы');
    expect(documentLabel('')).toBe('Документ');
  });
});
