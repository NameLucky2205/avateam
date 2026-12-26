import { isLegacyOnecInvoice, type WorkflowHomeInvoice } from './document-workflows.js';
import { t } from './i18n/core.js';

/** Списание — отдельная корректировка ERP, никогда не выдаётся за оплату 1С. */
export function remainingReceivable(amount: number | null, paid: number | null, writtenOff = 0): number | null {
  if (amount == null || paid == null || !Number.isFinite(amount) || !Number.isFinite(paid) || !Number.isFinite(writtenOff)) return null;
  return Math.max(0, Math.round((amount - paid - Math.max(0, writtenOff)) * 100) / 100);
}
export function receivableAge(dueAt: string | null, today: string): number | null {
  if (!dueAt || !/^\d{4}-\d{2}-\d{2}$/.test(dueAt.slice(0, 10))) return null;
  const due = Date.parse(`${dueAt.slice(0, 10)}T00:00:00Z`); const now = Date.parse(`${today}T00:00:00Z`);
  return Number.isFinite(due) && Number.isFinite(now) ? Math.round((now - due) / 86400000) : null;
}
export function receivableAgeBucket(days: number): 'notDue' | '0–30' | '31–60' | '61–90' | '90+' {
  return days < 0 ? 'notDue' : days <= 30 ? '0–30' : days <= 60 ? '31–60' : days <= 90 ? '61–90' : '90+';
}

export interface ReceivableInvoice extends WorkflowHomeInvoice {
  responsible: { id: number; name: string } | 'multiple' | null;
  openCaseId: number | null;
}

type Band = ReturnType<typeof receivableAgeBucket>;
export interface AgingCurrency {
  currency: string;
  buckets: Record<Band, number>;
  unknown: number;
  reconcile: number;
  writtenOff: number;
}

export function receivablePosition(invoice: WorkflowHomeInvoice, today: string) {
  const currency = invoice.currency?.trim().toUpperCase() || t('Не указана');
  const rest = remainingReceivable(invoice.amount, invoice.paid, invoice.writtenOffAmount);
  const age = receivableAge(invoice.dueAt, today);
  const bucket: Band | null | 'unknown' | 'reconcile' = rest != null && rest < 0.5 ? null
    : rest == null || age == null ? 'unknown'
    : invoice.ownerClosed || isLegacyOnecInvoice(invoice) ? 'reconcile'
    : receivableAgeBucket(age);
  return { currency, rest, age, bucket } as const;
}

/** Одна классификация для сводки API, отбора по сотруднику и расшифровки в браузере. */
export function agingSummary(invoices: readonly WorkflowHomeInvoice[], today: string): AgingCurrency[] {
  const currencies = new Map<string, AgingCurrency>();
  const add = (a: number, b: number) => (Math.round(a * 100) + Math.round(b * 100)) / 100;
  for (const invoice of invoices) {
    const { currency, bucket, rest } = receivablePosition(invoice, today);
    const group = currencies.get(currency) ?? { currency, buckets: { notDue: 0, '0–30': 0, '31–60': 0, '61–90': 0, '90+': 0 }, unknown: 0, reconcile: 0, writtenOff: 0 };
    group.writtenOff = add(group.writtenOff, invoice.writtenOffAmount ?? 0);
    if (bucket === 'unknown') group.unknown++;
    else if (bucket && rest != null) {
      if (bucket === 'reconcile') group.reconcile = add(group.reconcile, rest);
      else group.buckets[bucket] = add(group.buckets[bucket], rest);
    }
    currencies.set(currency, group);
  }
  return [...currencies.values()];
}
