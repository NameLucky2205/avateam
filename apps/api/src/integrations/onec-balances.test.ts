import { afterEach, describe, expect, it, vi } from 'vitest';
import { pool } from '../db.js';
import { balancesByInn, onecReconciliation, reconcileBalancesByCurrency, type OnecReconciliationCurrencySide } from './onec-balances.js';

afterEach(() => vi.restoreAllMocks());

describe('сальдо 1С по ИНН', () => {
  const inn = new Map([['a', '7700000016'], ['b', '7700000016'], ['c', '7700000023']]);
  it('ссылки одного ИНН (филиалы, дубли в 1С) складываются, долг и аванс раздельно', () => {
    expect(balancesByInn([
      { partyRef: 'a', kind: 'debt', amount: 1000 }, { partyRef: 'b', kind: 'debt', amount: 500 },
      { partyRef: 'a', kind: 'advance', amount: -300 }, { partyRef: 'c', kind: 'advance', amount: -10 },
    ], inn)).toEqual([
      { inn: '7700000016', debt: 1500, advance: -300 },
      { inn: '7700000023', debt: 0, advance: -10 },
    ]);
  });
  it('контрагент 1С без ИНН не сверяется', () => {
    expect(balancesByInn([{ partyRef: 'x', kind: 'debt', amount: 5 }], inn)).toEqual([]);
  });
});

describe('сверка с 1С с разделением по валютам (#582)', () => {
  const side = (patch: Partial<OnecReconciliationCurrencySide>): OnecReconciliationCurrencySide => ({
    inn: '7700000016', partyId: 10, title: 'ООО «Альфа»', currency: 'RUB',
    erpInvoiced: 0, erpPaid: 0, onecDebt: 0, onecAdvance: 0, ...patch,
  });

  it('не смешивает RUB и USD по одному ИНН и не скрывает расхождение', () => {
    // Было: 1000 RUB + 100 USD складывались в 1100 и совпали с 1100 RUB в 1С (расхождение скрывалось).
    const res = reconcileBalancesByCurrency([
      side({ currency: 'RUB', erpInvoiced: 1000, erpPaid: 0, onecDebt: 1100, onecAdvance: 0 }),
      side({ currency: 'USD', erpInvoiced: 100, erpPaid: 0, onecDebt: 0, onecAdvance: 0 }),
    ], '2026-12-27T10:00:00.000Z');

    expect(res.matched).toBe(0);
    expect(res.rows).toHaveLength(2);
    const rub = res.rows.find(r => r.currency === 'RUB')!;
    const usd = res.rows.find(r => r.currency === 'USD')!;
    expect(rub).toMatchObject({ erpDebt: 1000, onecBalance: 1100, difference: -100, comparableWithOnec: true, hasOtherCurrencies: true });
    expect(usd).toMatchObject({ erpDebt: 100, onecBalance: 0, difference: 100, comparableWithOnec: false, hasOtherCurrencies: true });
    // Итог в рублях не включает USD.
    expect(res.totals).toEqual({ erpDebt: 1000, onecBalance: 1100, difference: -100 });
    expect(res.totalsByCurrency).toEqual([
      { currency: 'RUB', erpDebt: 1000, onecBalance: 1100, difference: -100 },
      { currency: 'USD', erpDebt: 100, onecBalance: null, difference: null },
    ]);
  });

  it('валютные документы с неизвестной валютой (null) не приравниваются к рублям', () => {
    const res = reconcileBalancesByCurrency([
      side({ inn: '7700000023', currency: 'RUB', erpInvoiced: 0, erpPaid: 0, onecDebt: 500, onecAdvance: 0 }),
      side({ inn: '7700000023', currency: null, erpInvoiced: 500, erpPaid: 0, onecDebt: 0, onecAdvance: 0 }),
      side({ inn: '7700000030', currency: 'RUB', erpInvoiced: 200, erpPaid: 50, onecDebt: 150, onecAdvance: 0 }),
    ], null);

    expect(res.matched).toBe(1);
    expect(res.rows.map(r => [r.inn, r.currency, r.difference, r.comparableWithOnec])).toEqual([
      ['7700000023', 'RUB', -500, true],
      ['7700000023', null, 500, false],
    ]);
    expect(res.totals).toEqual({ erpDebt: 150, onecBalance: 650, difference: -500 });
  });

  it('SQL onecReconciliation группирует документы ERP по (inn, currency) и соединяет с 1С только RUB', async () => {
    const querySpy = vi.spyOn(pool, 'query').mockResolvedValueOnce({
      rows: [
        { inn: '7700000016', party_id: 1, title: 'ООО «Альфа»', currency: 'RUB', invoiced: '1000', paid: '0', debt: '1100', advance: '0', synced_at: new Date('2026-12-27T10:00:00Z') },
        { inn: '7700000016', party_id: 1, title: 'ООО «Альфа»', currency: 'USD', invoiced: '100', paid: '0', debt: '0', advance: '0', synced_at: new Date('2026-12-27T10:00:00Z') },
      ],
    } as never);

    const res = await onecReconciliation(1, 'a'.repeat(64));
    const sql = String(querySpy.mock.calls[0]![0]);
    expect(sql).toContain('GROUP BY 1, 2');
    expect(sql).toContain("ON o.inn = e.inn AND e.currency = 'RUB'");
    expect(res.rows).toHaveLength(2);
    expect(res.rows.map(r => r.currency).sort()).toEqual(['RUB', 'USD']);
  });
});
