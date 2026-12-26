import { describe, expect, it } from 'vitest';
import type { WorkflowHomeInvoice } from '@avateam/shared';
import { pickArchivable, summarize, unpaidRest, withoutArchived } from './invoice-archive-rule.js';

function inv(id: number, patch: Partial<WorkflowHomeInvoice> = {}): WorkflowHomeInvoice {
  return { id, number: String(id), writtenOffAmount: 0, issuedAt: '2025-06-01', dueAt: '2025-06-10', dueSource: 'default', dueDays: 5,
    amount: 100, paid: 0, currency: 'RUB', partyId: 1, caseId: null, onecContract: null, onecParty: null, ownerClosed: false,
    ...patch } as WorkflowHomeInvoice;
}

describe('архив счетов: отбор', () => {
  const before = '2026-01-01';

  it('берёт неоплаченный и частично оплаченный счёт до даты отсечения', () => {
    const picked = pickArchivable([inv(1), inv(2, { paid: 40 })], before);
    expect(picked).toEqual([{ id: 1, issuedAt: '2025-06-01', rest: 100 }, { id: 2, issuedAt: '2025-06-01', rest: 60 }]);
  });

  it('берёт счёт с неизвестной оплатой или суммой', () => {
    expect(pickArchivable([inv(1, { paid: null }), inv(2, { amount: null })], before).map(i => i.rest)).toEqual([null, null]);
  });

  it('не трогает оплаченный (остаток меньше 0,5 ₽) и списанный целиком', () => {
    expect(pickArchivable([inv(1, { paid: 99.6 }), inv(2, { paid: 30, writtenOffAmount: 70 })], before)).toEqual([]);
  });

  it('не трогает счёт, выставленный в день отсечения и позже, и счёт без даты', () => {
    expect(pickArchivable([inv(1, { issuedAt: '2026-01-01' }), inv(2, { issuedAt: '2026-03-05' }), inv(3, { issuedAt: null })], before)).toEqual([]);
  });

  it('31 декабря — ещё до отсечения', () => {
    expect(pickArchivable([inv(1, { issuedAt: '2025-12-31' })], before).map(i => i.id)).toEqual([1]);
  });
});

describe('архив счетов: сводка и помощники', () => {
  it('считает по годам, неизвестные — отдельно и без суммы', () => {
    const s = summarize([{ id: 1, issuedAt: '2019-01-09', rest: 14080 }, { id: 2, issuedAt: '2019-05-01', rest: 0.5 },
      { id: 3, issuedAt: '2024-02-02', rest: null }]);
    expect(s).toEqual({ count: 3, rest: 14080.5, unknown: 1,
      byYear: { 2019: { count: 2, rest: 14080.5 }, 2024: { count: 1, rest: 0 } } });
  });

  it('unpaidRest вычитает списанное', () => {
    expect(unpaidRest({ amount: 100, paid: 20, writtenOffAmount: 30 })).toBe(50);
  });

  it('withoutArchived убирает только помеченные', () => {
    expect(withoutArchived([{ id: 1, archived: true }, { id: 2, archived: false }, { id: 3 }]).map(r => r.id)).toEqual([2, 3]);
    expect(withoutArchived([{ id: 1, archived_at: new Date() }, { id: 2, archived_at: null }]).map(r => r.id)).toEqual([2]);
  });
});
