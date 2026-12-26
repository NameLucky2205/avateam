import { describe, expect, it } from 'vitest';
import { DEFAULT_INVOICE_PAYMENT_DAYS, invoiceDue, invoiceDueNote, parsePaymentDays } from './invoice-due';

describe('срок оплаты счёта', () => {
  it('явный «Оплата до» из 1С главный, даже если у договора свой срок', () => {
    expect(invoiceDue({ explicitDueAt: '2026-11-30', issuedAt: '2026-10-16', contractDays: 10 }))
      .toEqual({ dueAt: '2026-11-30', source: 'onec', days: null });
  });

  it('без явного срока — дата счёта + рабочие дни договора', () => {
    expect(invoiceDue({ explicitDueAt: null, issuedAt: '2026-10-16', contractDays: 10 }))
      .toEqual({ dueAt: '2026-10-30', source: 'contract', days: 10 });
    expect(invoiceDue({ explicitDueAt: null, issuedAt: '2026-10-16', contractDays: '3' }))
      .toEqual({ dueAt: '2026-10-21', source: 'contract', days: 3 });
  });

  it('без договора или без значения в поле — 5 рабочих дней по умолчанию', () => {
    expect(DEFAULT_INVOICE_PAYMENT_DAYS).toBe(5);
    expect(invoiceDue({ explicitDueAt: null, issuedAt: '2026-10-16', contractDays: null }))
      .toEqual({ dueAt: '2026-10-23', source: 'default', days: 5 });
    expect(invoiceDue({ explicitDueAt: null, issuedAt: '2026-10-16', contractDays: 'десять' }).source).toBe('default');
  });

  it('без даты счёта и явного срока срока нет', () => {
    expect(invoiceDue({ explicitDueAt: null, issuedAt: null, contractDays: 5 })).toEqual({ dueAt: null, source: null, days: null });
  });

  it('поле договора — недоверенное: только целое 0…365', () => {
    expect(parsePaymentDays(0)).toBe(0);
    expect(parsePaymentDays(365)).toBe(365);
    expect(parsePaymentDays(' 7 ')).toBe(7);
    expect(parsePaymentDays(366)).toBeNull();
    expect(parsePaymentDays(-1)).toBeNull();
    expect(parsePaymentDays(2.5)).toBeNull();
    expect(parsePaymentDays('')).toBeNull();
    expect(parsePaymentDays('5 дней')).toBeNull();
    expect(parsePaymentDays(true)).toBeNull();
  });

  it('подпись отличает вычисленный срок от явного', () => {
    expect(invoiceDueNote('contract', 10)).toBe('по договору: 10 раб. дн.');
    expect(invoiceDueNote('default', 5)).toBe('по умолчанию: 5 раб. дн.');
    expect(invoiceDueNote('onec', null)).toBeNull();
    expect(invoiceDueNote(undefined, undefined)).toBeNull();
  });
});
