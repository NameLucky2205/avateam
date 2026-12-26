import type { WorkflowHomeInvoice } from '@avateam/shared';

/** Остаток меньше полтинника — счёт оплачен: тот же порог, что у экрана и дебиторки. */
const PAID_REST = 0.5;

const isArchived = (row: { archived?: unknown; archived_at?: unknown }) => row.archived === true || row.archived_at != null;

/** Строки счетов без архивных: признак archived из запроса или сама колонка archived_at. */
export function withoutArchived<T extends { archived?: unknown; archived_at?: unknown }>(rows: readonly T[]): T[] {
  return rows.filter(row => !isArchived(row));
}

/** Уже разнесённые на архив оплаты не становятся авансом после скрытия счетов. */
export function archivePayments(rows: Record<string, unknown>[], paidOf: Map<number, number | null>) {
  const amounts = new Map<number, Array<{ currency: unknown; paid: number | null }>>();
  for (const row of rows) {
    if (!isArchived(row) || row.record_id == null) continue;
    const paid = paidOf.get(Number(row.id));
    if (paid === undefined || paid === 0) continue; // невыставленный или без оплаты
    const id = Number(row.record_id);
    const list = amounts.get(id) ?? [];
    list.push({ currency: row.currency, paid });
    amounts.set(id, list);
  }
  return (ids: number[], currency: string): number | null => {
    let total = 0;
    for (const id of ids) {
      for (const entry of amounts.get(id) ?? []) {
        if (entry.currency !== currency || entry.paid == null) return null;
        total += entry.paid;
      }
    }
    return total;
  };
}

/**
 * Неоплаченный остаток счёта или null, если оплата неизвестна: сумма без числа
 * или разнесение не дало ответа. Списанное в ERP вычитается.
 */
export function unpaidRest(invoice: Pick<WorkflowHomeInvoice, 'amount' | 'paid' | 'writtenOffAmount'>): number | null {
  if (invoice.amount == null || invoice.paid == null) return null;
  return invoice.amount - invoice.paid - (invoice.writtenOffAmount ?? 0);
}

export interface ArchiveCandidate { id: number; issuedAt: string; rest: number | null }

/**
 * Счета в архив: выставлены раньше before (YYYY-MM-DD) и не оплачены целиком
 * или оплата неизвестна. Оплаченные остаются — это история, а не долг.
 */
export function pickArchivable(invoices: readonly WorkflowHomeInvoice[], before: string): ArchiveCandidate[] {
  return invoices.flatMap(invoice => {
    if (!invoice.issuedAt || invoice.issuedAt >= before) return [];
    const rest = unpaidRest(invoice);
    if (rest !== null && rest < PAID_REST) return [];
    return [{ id: invoice.id, issuedAt: invoice.issuedAt, rest: rest === null ? null : Math.round(rest * 100) / 100 }];
  });
}

export interface ArchiveSummary {
  count: number;
  /** Сумма известных остатков, ₽. */
  rest: number;
  unknown: number;
  byYear: Record<string, { count: number; rest: number }>;
}

export function summarize(candidates: readonly ArchiveCandidate[]): ArchiveSummary {
  const byYear: Record<string, { count: number; rest: number }> = {};
  for (const item of candidates) {
    const year = item.issuedAt.slice(0, 4);
    const prev = byYear[year] ?? { count: 0, rest: 0 };
    byYear[year] = { count: prev.count + 1, rest: Math.round((prev.rest + (item.rest ?? 0)) * 100) / 100 };
  }
  const rest = candidates.reduce((sum, item) => sum + (item.rest ?? 0), 0);
  return { count: candidates.length, rest: Math.round(rest * 100) / 100,
    unknown: candidates.filter(item => item.rest === null).length, byYear };
}
