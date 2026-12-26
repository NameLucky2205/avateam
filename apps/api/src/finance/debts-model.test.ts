import { describe, expect, it } from 'vitest';
import type { OnecSettlementRecord } from '../integrations/onec.js';
import { ageBuckets, buildDebts } from './debts-model.js';

const A = 'aaaaaaaa-0000-4000-8000-000000000001', B = 'aaaaaaaa-0000-4000-8000-000000000002';
const C = 'aaaaaaaa-0000-4000-8000-000000000003';
const TODAY = '2026-10-29';
const rec = (date: string, amount: number, receipt: boolean, type: OnecSettlementRecord['type'], partyRef = A): OnecSettlementRecord =>
  ({ date, partyRef, receipt, type, amount });

describe('debt aging', () => {
  it('assigns the open amount to the latest accruals first, the rest is older than a year', () => {
    const accruals = [{ date: '2026-10-20', amount: 30 }, { date: '2026-08-01', amount: 50 }, { date: '2026-01-10', amount: 100 }];
    // 30 — 9 дней, 50 — 89 дней, оставшиеся 35 — из январского акта; что не покрыто записями — старше года.
    expect(ageBuckets(115, accruals, TODAY)).toEqual([30, 50, 35, 0]);
    expect(ageBuckets(200, accruals, TODAY)).toEqual([30, 50, 100, 20]);
    expect(ageBuckets(10, [], TODAY)).toEqual([0, 0, 0, 10]);
    expect(ageBuckets(5, [{ date: '2026-11-03', amount: 9 }], TODAY)).toEqual([5, 0, 0, 0]);
  });
});

describe('debts report', () => {
  const titles = new Map([[A, 'ООО Альфа'], [B, 'ООО Бета']]);

  it('puts customer debts and supplier advances into «owed to us», supplier debts and customer advances into «we owe»', () => {
    const r = buildDebts({
      today: TODAY, asOf: '2026-10-29T10:00:00.000Z', titles, error: null,
      settlements: {
        customers: {
          balances: [{ partyRef: A, amount: 100 }, { partyRef: B, amount: -40 }, { partyRef: C, amount: 0.4 }],
          records: [rec('2026-10-01', 60, true, 'debt'), rec('2026-10-02', 99, true, 'advance'), rec('2026-09-01', 40, false, 'advance', B)],
        },
        suppliers: { balances: [{ partyRef: A, amount: 70 }, { partyRef: B, amount: -25 }], records: [rec('2025-01-01', 70, true, 'debt')] },
        other: { balances: [{ partyRef: C, amount: 12 }, { partyRef: null, amount: -3 }], records: [rec('2026-10-28', 12, true, null, C)] },
      },
    });
    expect(r.rows.map((x) => [x.side, x.group, x.title, x.amount])).toEqual([
      ['receivable', 'customers', 'ООО Альфа', 100], ['receivable', 'suppliers', 'ООО Бета', 25],
      ['receivable', 'other', 'Без названия в 1С', 12],
      ['payable', 'suppliers', 'ООО Альфа', 70], ['payable', 'customers', 'ООО Бета', 40], ['payable', 'other', 'Контрагент не указан', 3],
    ]);
    // 60 — свежий акт, 40 — старше записей; аванс по типу «Аванс» в давность долга не идёт.
    expect(r.rows[0]?.byAge).toEqual([60, 0, 0, 40]);
    expect(r.rows[3]?.byAge).toEqual([0, 0, 0, 70]);
    expect(r.rows[4]?.byAge).toEqual([0, 40, 0, 0]);
    expect(r.receivable).toEqual({ amount: 137, byAge: [72, 0, 0, 65], byGroup: { customers: 100, suppliers: 25, other: 12 }, count: 3 });
    expect(r.payable.amount).toBe(113);
    expect(r.payable.byGroup).toEqual({ customers: 40, suppliers: 70, other: 3 });
    expect(r.missing).toEqual([]);
  });

  it('names registers that were not read instead of showing zero debts', () => {
    const r = buildDebts({
      today: TODAY, asOf: null, titles, error: 'Расчёты с поставщиками из 1С не получены',
      settlements: { customers: { balances: [{ partyRef: A, amount: 10 }], records: [] } },
    });
    expect(r.missing).toEqual(['suppliers', 'other']);
    expect(r.receivable.amount).toBe(10);
    expect(r.rows[0]?.byAge).toEqual([0, 0, 0, 10]);
    expect(r.error).toBe('Расчёты с поставщиками из 1С не получены');
  });
});
