import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OnecInvoiceKind, OnecReader, OnecSettlementKind } from '../integrations/onec.js';
import { resetMoneyCache } from './money-fact.js';
import { debtsFact, invoicesFact, resetSettlementsCache } from './settlements-fact.js';

// Расчёты и счета из 1С по запросу: снимок 5 минут в кэше, «Обновить» не чаще
// раза в 30 с, сбой регистра не роняет отчёт и не кэшируется, в 1С не больше
// трёх запросов сразу. Названия — только тех, у кого есть долг.

const ref = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ACC = 1;

function fakeReader(opts: { failKind?: OnecSettlementKind; failInvoices?: OnecInvoiceKind } = {}) {
  let inFlight = 0;
  const flight = { max: 0 };
  const track = async <T>(fn: () => T): Promise<T> => {
    inFlight += 1; flight.max = Math.max(flight.max, inFlight);
    try { await new Promise((r) => setTimeout(r, 1)); return fn(); } finally { inFlight -= 1; }
  };
  const reader = {
    settlementBalances: vi.fn((kind: OnecSettlementKind) => track(() => {
      if (kind === opts.failKind) throw new Error('1C returned HTTP 503 (x)');
      return [{ partyRef: ref(kind === 'customers' ? 1 : 2), amount: 100 }, { partyRef: ref(9), amount: 0.2 }];
    })),
    settlementRecords: vi.fn((_kind: OnecSettlementKind, _since: Date) => track(() => [])),
    invoiceRests: vi.fn(() => track(() => [
      { ref: ref(10), kind: 'customer' as const, rest: 50 }, { ref: ref(11), kind: 'supplier' as const, rest: 30 },
      { ref: ref(12), kind: 'customer' as const, rest: 0.1 },
    ])),
    invoiceDocuments: vi.fn((kind: OnecInvoiceKind, refs: readonly string[]) => track(() => {
      if (kind === opts.failInvoices) throw new Error('1C returned HTTP 500 (y)');
      return refs.map((r) => ({
        ref: r, kind, number: r.slice(-2), date: '2026-10-01', partyRef: ref(3), dueDate: null, posted: true, deleted: false, total: 0, stages: [],
      }));
    })),
    partyTitles: vi.fn((_catalog: string, refs: readonly string[]) => track(() =>
      refs.map((r) => ({ ref: r, title: `Контрагент ${r.slice(-1)}`, parentRef: null, isFolder: false, predefined: null })))),
  };
  return { reader, flight, readerFor: () => reader as unknown as OnecReader };
}

beforeEach(() => { resetSettlementsCache(); resetMoneyCache(); });

describe('debts from 1C', () => {
  it('reads three registers at most three at a time, with a year of records, and caches for 5 minutes', async () => {
    const f = fakeReader();
    let t = 1_000_000;
    const opts = { readerFor: f.readerFor, now: () => t };
    const got = await debtsFact(ACC, '2026-10-29', opts);
    expect(Object.keys(got.snapshot.settlements).sort()).toEqual(['customers', 'other', 'suppliers']);
    expect(f.reader.settlementRecords.mock.calls[0]?.[1].toISOString()).toBe('2025-10-24T00:00:00.000Z');
    expect(f.flight.max).toBeLessThanOrEqual(3);
    // Названия — только с долгом от рубля: копеечный остаток названия не тянет.
    expect(f.reader.partyTitles.mock.calls.flatMap((c) => c[1])).toEqual([ref(1), ref(2)]);
    expect(got.titles.get(ref(1))).toBe('Контрагент 1');
    expect(got.error).toBeNull();
    t += 4 * 60_000;
    await debtsFact(ACC, '2026-10-29', opts);
    expect(f.reader.settlementBalances).toHaveBeenCalledTimes(3);
    t += 2 * 60_000;
    await debtsFact(ACC, '2026-10-29', opts);
    expect(f.reader.settlementBalances).toHaveBeenCalledTimes(6);
  });

  it('keeps what was read when a register fails, says which, and retries the gap after 30 seconds', async () => {
    const f = fakeReader({ failKind: 'suppliers' });
    let t = 1_000_000;
    const opts = { readerFor: f.readerFor, now: () => t };
    const got = await debtsFact(ACC, '2026-10-29', opts);
    expect(Object.keys(got.snapshot.settlements).sort()).toEqual(['customers', 'other']);
    expect(got.error).toContain('Расчёты с поставщиками из 1С не получены');
    t += 10_000;
    expect((await debtsFact(ACC, '2026-10-29', opts)).error).toContain('Расчёты с поставщиками из 1С не получены');
    expect(f.reader.settlementBalances).toHaveBeenCalledTimes(3);
    t += 25_000;
    await debtsFact(ACC, '2026-10-29', opts);
    expect(f.reader.settlementBalances).toHaveBeenCalledTimes(6);
  });

  it('refreshes on demand, but not more often than every 30 seconds', async () => {
    const f = fakeReader();
    let t = 1_000_000;
    const opts = { readerFor: f.readerFor, now: () => t };
    await debtsFact(ACC, '2026-10-29', opts);
    await debtsFact(ACC, '2026-10-29', { ...opts, fresh: true });
    expect(f.reader.settlementBalances).toHaveBeenCalledTimes(6);
    t += 10_000;
    await debtsFact(ACC, '2026-10-29', { ...opts, fresh: true });
    expect(f.reader.settlementBalances).toHaveBeenCalledTimes(6);
  });

  it('reports a missing connection instead of throwing', async () => {
    const got = await debtsFact(ACC, '2026-10-29', { readerFor: () => { throw new Error('ONEC_BASE_URL не задан'); } });
    expect(got.error).toContain('Подключение к 1С не настроено');
    expect(got.snapshot.settlements).toEqual({});
  });
});

describe('open invoices from 1C', () => {
  it('потеря названий не влияет на полноту расчёта, а недостающий документ влияет', async () => {
    const f = fakeReader();
    f.reader.partyTitles.mockRejectedValueOnce(new Error('Нет названий'));
    const opts = { readerFor: f.readerFor, now: () => 1_000_000 };
    const titled = await invoicesFact(ACC, opts);
    expect(titled.error).toContain('Названия контрагентов');
    expect(titled.incomplete).toBe(false);
    resetSettlementsCache();
    f.reader.invoiceDocuments.mockResolvedValueOnce([]);
    const partial = await invoicesFact(ACC, opts);
    expect(partial.incomplete).toBe(true);
    expect(partial.error).toContain('Счета покупателям');
    expect(partial.snapshot.invoices.map((i) => i.doc.kind)).toEqual(['supplier']);
    expect((await invoicesFact(ACC, opts)).incomplete).toBe(true);
  });

  it('различает покупателя и поставщика с одинаковым идентификатором документа', async () => {
    const f = fakeReader();
    f.reader.invoiceRests.mockResolvedValueOnce([
      { kind: 'customer', ref: ref(10), rest: 50 }, { kind: 'supplier', ref: ref(10), rest: 30 },
    ]);
    const got = await invoicesFact(ACC, { readerFor: f.readerFor });
    expect(got.incomplete).toBe(false);
    expect(got.snapshot.invoices.map((i) => i.rest)).toEqual([50, 30]);
  });

  it('reads documents only for invoices with something left to pay', async () => {
    const f = fakeReader();
    const got = await invoicesFact(ACC, { readerFor: f.readerFor, now: () => 1_000_000 });
    expect(got.snapshot.invoices.map((i) => [i.doc.ref, i.doc.kind, i.rest])).toEqual([
      [ref(10), 'customer', 50], [ref(11), 'supplier', 30],
    ]);
    expect(f.reader.invoiceDocuments.mock.calls.map((c) => [c[0], c[1]])).toEqual([['customer', [ref(10)]], ['supplier', [ref(11)]]]);
    expect(got.titles.get(ref(3))).toBe('Контрагент 3');
  });

  it('keeps customer invoices when supplier invoices fail', async () => {
    const f = fakeReader({ failInvoices: 'supplier' });
    const got = await invoicesFact(ACC, { readerFor: f.readerFor, now: () => 1_000_000 });
    expect(got.snapshot.invoices.map((i) => i.doc.kind)).toEqual(['customer']);
    expect(got.error).toContain('Счета поставщиков из 1С не получены');
  });
});
