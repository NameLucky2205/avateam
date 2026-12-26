import { beforeEach, describe, expect, it, vi } from 'vitest';
import { moneyFact, moneyPartyTitles, moneyPayments, resetMoneyCache } from './money-fact.js';
import { monthRange } from './money-periods.js';
import type { OnecMoneyParty, OnecMoneyPlace, OnecPeriod, OnecReader } from '../integrations/onec.js';

// Деньги из 1С по запросу: текущий месяц — 5 минут в кэше, прошлые — час,
// справочники — час, «Обновить из 1С» не чаще раза в 30 секунд и сбрасывает всё
// по аккаунту. Будущие месяцы не читаются. Сбой месяца, остатков или справочника
// не роняет отчёт. В 1С одновременно не больше трёх запросов.

const today = { year: 2026, month: 3 };
const ACC = 1;
const ref = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const BANK: OnecMoneyPlace = { ref: ref(1), kind: 'bank' };
const OTHER_BANK: OnecMoneyPlace = { ref: ref(2), kind: 'bank' };
const CASH: OnecMoneyPlace = { ref: ref(3), kind: 'cash' };
const CLIENT: OnecMoneyParty = { ref: ref(40), catalog: 'Catalog_Контрагенты' };
const monthOf = (p: OnecPeriod) => p.from.getUTCMonth() + 1;
const yearMonths = (year: number) => monthRange(`${year}-01`, `${year}-12`);

interface FakeOpts { failMonths?: number[]; failBalances?: boolean; failCatalogs?: boolean; newItem?: () => boolean }
function fakeReader(opts: FakeOpts = {}) {
  let inFlight = 0;
  const flight = { max: 0 };
  const track = async <T>(fn: () => Promise<T>): Promise<T> => {
    inFlight += 1; flight.max = Math.max(flight.max, inFlight);
    try { await new Promise((r) => setTimeout(r, 1)); return await fn(); } finally { inFlight -= 1; }
  };
  const moneyMovements = vi.fn((p: OnecPeriod) => track(async () => {
    if (opts.failMonths?.includes(monthOf(p))) throw new Error('1C returned HTTP 503 (x)');
    // Новая статья появляется в движении текущего месяца (март) и тогда же — в справочнике.
    const itemRef = opts.newItem?.() && monthOf(p) === 3 ? ref(11) : ref(10);
    return [{ itemRef, place: monthOf(p) === 3 ? OTHER_BANK : BANK, party: CLIENT, scenarioRef: null, income: monthOf(p) * 100, outcome: 0 }];
  }));
  const moneyRecords = vi.fn((p: OnecPeriod) => track(async () => [{
    date: `2026-0${monthOf(p)}-05T10:00:00`, document: { ref: ref(50), type: 'Document_ПоступлениеНаСчет' },
    itemRef: ref(10), place: BANK, party: CLIENT, scenarioRef: null, income: 10, outcome: 0,
  }]));
  const moneyBalances = vi.fn(() => track(async () => {
    if (opts.failBalances) throw new Error('1C returned HTTP 400 (AccumulationRegister_ДенежныеСредства)');
    return [{ place: BANK, amount: 500 }, { place: CASH, amount: 20 }];
  }));
  const catalogFail = async () => { if (opts.failCatalogs) throw new Error('1C returned HTTP 403 (Catalog)'); };
  const entry = (r: string, title: string) => ({ ref: r, title, parentRef: null, isFolder: false, predefined: null });
  const cashflowItems = vi.fn(() => track(async () => {
    await catalogFail();
    return [entry(ref(10), 'Оплата'), ...(opts.newItem?.() ? [entry(ref(11), 'Новая статья')] : [])];
  }));
  const planningScenarios = vi.fn(() => track(async () => { await catalogFail(); return []; }));
  const cashDesks = vi.fn(() => track(async () => [entry(CASH.ref!, 'Касса офиса')]));
  const bankAccountTitles = vi.fn((refs: readonly string[]) => track(async () => refs.map((r) => entry(r, `Счёт ${r.slice(-1)}`))));
  const partyTitles = vi.fn((_c: string, refs: readonly string[]) => track(async () => refs.map((r) => entry(r, 'ООО Ромашка'))));
  const reader = {
    moneyMovements, moneyRecords, moneyBalances, cashflowItems, planningScenarios, cashDesks, bankAccountTitles, partyTitles,
  } as unknown as OnecReader;
  return { reader, flight, moneyMovements, moneyRecords, moneyBalances, cashflowItems, cashDesks, bankAccountTitles, partyTitles };
}

describe('money fact from 1C', () => {
  beforeEach(() => resetMoneyCache());

  it('reads only elapsed months of the period, balances and titles of own accounts', async () => {
    const f = fakeReader();
    const r = await moneyFact(ACC, yearMonths(2026), today, { readerFor: () => f.reader, now: () => 0 });
    expect(r.error).toBeNull();
    expect(r.months.map((m) => [m.key, m.movements[0]?.income])).toEqual([['2026-01', 100], ['2026-02', 200], ['2026-03', 300]]);
    expect(r.balances).toHaveLength(2);
    expect(f.bankAccountTitles).toHaveBeenCalledWith([BANK.ref, OTHER_BANK.ref]);
    expect(Object.fromEntries(r.reference.placeTitles)).toEqual({ [CASH.ref!]: 'Касса офиса', [BANK.ref!]: 'Счёт 1', [OTHER_BANK.ref!]: 'Счёт 2' });
    expect(f.partyTitles).not.toHaveBeenCalled();
  });

  it('reads counterparty titles only for the counterparty cut', async () => {
    const f = fakeReader();
    const r = await moneyFact(ACC, monthRange('2026-01', '2026-01'), today, { readerFor: () => f.reader, now: () => 0, parties: true });
    expect(f.partyTitles).toHaveBeenCalledWith('Catalog_Контрагенты', [CLIENT.ref]);
    expect(r.reference.partyTitles.get(CLIENT.ref!)).toBe('ООО Ромашка');
  });

  it('keeps past months for an hour and the current month for five minutes, across year boundary keys', async () => {
    const f = fakeReader();
    const run = (t: number) => moneyFact(ACC, monthRange('2025-12', '2026-03'), today, { readerFor: () => f.reader, now: () => t });
    await run(0);
    expect(f.moneyMovements).toHaveBeenCalledTimes(4);
    await run(4 * 60_000);
    expect(f.moneyMovements).toHaveBeenCalledTimes(4);
    await run(6 * 60_000);
    expect(f.moneyMovements).toHaveBeenCalledTimes(5);
    expect(f.moneyBalances).toHaveBeenCalledTimes(2);
    expect(f.cashflowItems).toHaveBeenCalledTimes(1);
  });

  it('refresh drops everything of the account, but goes to 1C at most every 30 seconds', async () => {
    const f = fakeReader();
    const run = (t: number, fresh: boolean) => moneyFact(ACC, yearMonths(2026), today, { readerFor: () => f.reader, now: () => t, fresh });
    await run(0, false);
    await run(40_000, true);
    expect([f.moneyMovements.mock.calls.length, f.moneyBalances.mock.calls.length, f.cashflowItems.mock.calls.length, f.cashDesks.mock.calls.length])
      .toEqual([6, 2, 2, 2]);
    await run(50_000, true);
    expect(f.moneyMovements).toHaveBeenCalledTimes(6);
  });

  it('re-reads the item catalog when a movement names an item it does not know yet', async () => {
    let added = false;
    const f = fakeReader({ newItem: () => added });
    const run = (t: number) => moneyFact(ACC, yearMonths(2026), today, { readerFor: () => f.reader, now: () => t });
    await run(0);
    added = true;
    const r = await run(10 * 60_000);
    expect(f.cashflowItems).toHaveBeenCalledTimes(2);
    expect(r.reference.items.get(ref(11))?.title).toBe('Новая статья');
  });

  it('never sends more than three requests to 1C at once', async () => {
    const f = fakeReader();
    await moneyFact(ACC, yearMonths(2026), { year: 2026, month: 10 }, { readerFor: () => f.reader, now: () => 0, parties: true });
    expect(f.moneyMovements).toHaveBeenCalledTimes(10);
    expect(f.flight.max).toBeLessThanOrEqual(3);
  });

  it('returns what it got and says what failed', async () => {
    const f = fakeReader({ failMonths: [2], failBalances: true, failCatalogs: true });
    const r = await moneyFact(ACC, yearMonths(2026), today, { readerFor: () => f.reader, now: () => 0 });
    expect(r.months.map((m) => m.key)).toEqual(['2026-01', '2026-03']);
    expect(r.balances).toBeNull();
    expect(r.error).toBe('Не получены месяцы из 1С — 02.2026: 1C returned HTTP 503 (x). '
      + 'Остатки денег из 1С не получены: 1C returned HTTP 400 (AccumulationRegister_ДенежныеСредства). '
      + 'Статьи ДДС и сценарии из 1С не получены: 1C returned HTTP 403 (Catalog)');
  });

  it('reports a missing 1C connection instead of failing', async () => {
    const r = await moneyFact(ACC, yearMonths(2026), today, { readerFor: () => { throw new Error('нет настроек'); } });
    expect(r).toMatchObject({ months: [], balances: null, error: 'Подключение к 1С не настроено: нет настроек' });
    expect(await moneyPartyTitles(ACC, [CLIENT], { readerFor: () => { throw new Error('нет настроек'); } }))
      .toEqual({ titles: new Map(), error: 'Подключение к 1С не настроено: нет настроек' });
  });

  it('reads titles of new counterparties at once, without waiting for the 30-second guard', async () => {
    const f = fakeReader();
    const B: OnecMoneyParty = { ref: ref(41), catalog: 'Catalog_Контрагенты' };
    await moneyPartyTitles(ACC, [CLIENT], { readerFor: () => f.reader, now: () => 0 });
    const second = await moneyPartyTitles(ACC, [CLIENT, B], { readerFor: () => f.reader, now: () => 10_000 });
    expect(second.titles.has(B.ref!)).toBe(true);
    expect(f.partyTitles).toHaveBeenLastCalledWith('Catalog_Контрагенты', [B.ref]);
    // Уже прочитанное и битая ссылка (1С её не вернула) повторно не запрашиваются.
    await moneyPartyTitles(ACC, [CLIENT, B], { readerFor: () => f.reader, now: () => 20_000 });
    expect(f.partyTitles).toHaveBeenCalledTimes(2);
  });

  it('reads payments per month with the month key and caches them like movements', async () => {
    const f = fakeReader();
    const run = (t: number) => moneyPayments(ACC, monthRange('2026-02', '2026-03'), today, { readerFor: () => f.reader, now: () => t });
    const r = await run(0);
    expect(r.records.map((x) => [x.key, x.date])).toEqual([['2026-02', '2026-02-05T10:00:00'], ['2026-03', '2026-03-05T10:00:00']]);
    await run(60_000);
    expect(f.moneyRecords).toHaveBeenCalledTimes(2);
    expect(f.partyTitles).not.toHaveBeenCalled();
  });
});

describe('cash-basis income and expenses (кассовый метод)', () => {
  it('reads the cash method register instead of money movements and caches it apart', async () => {
    const f = fakeReader();
    const cashMethodTurnovers = vi.fn(async () => [{ itemRef: ref(10), income: 70, outcome: 20 }]);
    const reader = { ...f.reader, cashMethodTurnovers } as unknown as OnecReader;
    const opts = { readerFor: () => reader, now: () => 1_000_000 };
    const months = monthRange('2026-01', '2026-02');
    const cash = await moneyFact(ACC, months, today, { ...opts, source: 'cash' });
    expect(cash.months.map((m) => m.movements)).toEqual([
      [{ itemRef: ref(10), place: { ref: null, kind: 'other' }, party: { ref: null, catalog: null }, scenarioRef: null, income: 70, outcome: 20 }],
      [{ itemRef: ref(10), place: { ref: null, kind: 'other' }, party: { ref: null, catalog: null }, scenarioRef: null, income: 70, outcome: 20 }],
    ]);
    expect(f.reader.moneyMovements).not.toHaveBeenCalled();
    // Движение денег за те же месяцы — своим кэшем, а не кассовым методом.
    const money = await moneyFact(ACC, months, today, opts);
    expect(money.months[0]?.movements[0]?.income).toBe(100);
    expect(cashMethodTurnovers).toHaveBeenCalledTimes(2);
  });
});
