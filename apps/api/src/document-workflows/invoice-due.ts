/**
 * Срок оплаты счетов 1С — на лету (задача #60690).
 *
 * Явный «Оплата до» из 1С главный; без него срок = дата счёта + рабочие дни из
 * поля договора ERP (payment_days, миграция 0144), без договора — 5 рабочих
 * дней. Расчёт — invoiceDue из @avateam/shared, здесь только чтение договоров.
 *
 * Почему не хранится: счёт знает свой договор ERP (record_id), а поле договора
 * правят в карточке, и срок обязан меняться вместе с ним без пересчёта всех
 * счетов. Чтение — один запрос по первичному ключу на все договоры выдачи:
 * на проде у счетов 178 привязок к договорам (16.10.2026), запрос — доли мс.
 */
import { INVOICE_PAYMENT_DAYS_FIELD, invoiceDue, type InvoiceDueSource } from '@avateam/shared';
import type { QueryResultRow } from 'pg';
import { pool, type Db } from '../db.js';

export interface InvoiceDueColumns {
  /** Действующий срок: явный из 1С или вычисленный. */
  due_at: string | null;
  due_source: InvoiceDueSource | null;
  due_days: number | null;
}

// pg возвращает DATE как местную полночь. При переводе в UTC календарный день меняется.
export const dateOnly = (value: unknown): string | null => {
  if (value == null || value === '') return null;
  if (typeof value === 'string') return value.slice(0, 10);
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return null;
  return [String(date.getFullYear()).padStart(4, '0'), String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')].join('-');
};

/**
 * Значение поля «Срок оплаты счёта, рабочих дней» у договоров ERP — сырое,
 * разбирает parsePaymentDays. Удалённый договор и карточка другого типа
 * (счёт привязан к сделке) поля не дают — у их счетов срок по умолчанию.
 */
export async function contractPaymentDays(recordIds: number[], db: Db = pool): Promise<Map<number, unknown>> {
  if (!recordIds.length) return new Map();
  const rows = (await db.query(`SELECT r.id,r.data->$2::text AS days FROM records r
    JOIN object_types ot ON ot.id=r.object_type_id AND ot.key='contract'
    WHERE r.id=ANY($1::bigint[]) AND r.deleted_at IS NULL`, [recordIds, INVOICE_PAYMENT_DAYS_FIELD])).rows;
  return new Map(rows.map(row => [Number(row.id), row.days]));
}

/**
 * Строки счетов (issued_at, due_at, record_id) — новыми строками с действующим
 * сроком в due_at и его источником. Исходные строки не меняются.
 */
export async function withInvoiceDue<T extends QueryResultRow>(rows: T[], db: Db = pool): Promise<Array<T & InvoiceDueColumns>> {
  const ids = [...new Set(rows.filter(row => row.record_id != null).map(row => Number(row.record_id)))];
  const days = await contractPaymentDays(ids, db);
  return rows.map(row => {
    const due = invoiceDue({ explicitDueAt: dateOnly(row.due_at), issuedAt: dateOnly(row.issued_at),
      contractDays: row.record_id == null ? null : days.get(Number(row.record_id)) });
    return { ...row, due_at: due.dueAt, due_source: due.source, due_days: due.days };
  });
}
