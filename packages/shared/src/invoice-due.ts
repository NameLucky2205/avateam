/**
 * Срок оплаты счёта (задача #60690, решение владельца 16.10.2026).
 *
 * Было: срок брался только из «Оплата до» документа 1С, а он заполнен у
 * 513 счетов из 4 327 — остальные никогда не становились просроченными.
 * Стало: явный срок из 1С главный; без него — дата счёта + N рабочих дней,
 * где N — поле договора ERP «Срок оплаты счёта, рабочих дней», а без договора
 * или без значения в поле — 5 рабочих дней («по стандарту»).
 */
import { t } from './i18n/core.js';
import { addWorkingDays } from './work-calendar.js';

/** Ключ поля договора ERP с числом рабочих дней на оплату (миграция 0144). */
export const INVOICE_PAYMENT_DAYS_FIELD = 'payment_days';
/** По стандарту у счёта пять рабочих дней на оплату. */
export const DEFAULT_INVOICE_PAYMENT_DAYS = 5;
/** Больше года отсрочки не бывает; такое значение — опечатка. */
export const MAX_INVOICE_PAYMENT_DAYS = 365;

/** onec — «Оплата до» из 1С; contract — по полю договора; default — по умолчанию. */
export type InvoiceDueSource = 'onec' | 'contract' | 'default';

export interface InvoiceDue {
  dueAt: string | null;
  source: InvoiceDueSource | null;
  /** Рабочих дней, по которым вычислен срок; у явного срока из 1С — null. */
  days: number | null;
}

/**
 * Значение поля договора — недоверенное: число или строка из цифр, целое,
 * 0…365. Всё прочее (пусто, дробь, текст) — «не задано», то есть по умолчанию.
 */
export function parsePaymentDays(raw: unknown): number | null {
  const value = typeof raw === 'number' ? raw
    : typeof raw === 'string' && /^\s*\d+\s*$/.test(raw) ? Number(raw) : NaN;
  return Number.isInteger(value) && value >= 0 && value <= MAX_INVOICE_PAYMENT_DAYS ? value : null;
}

/**
 * Срок оплаты: явный из 1С, иначе дата счёта + рабочие дни договора, иначе +5.
 * Даты — ГГГГ-ММ-ДД. Без даты счёта и без явного срока вычислять не от чего.
 */
export function invoiceDue(input: { explicitDueAt: string | null; issuedAt: string | null; contractDays: unknown }): InvoiceDue {
  if (input.explicitDueAt) return { dueAt: input.explicitDueAt, source: 'onec', days: null };
  if (!input.issuedAt) return { dueAt: null, source: null, days: null };
  const own = parsePaymentDays(input.contractDays);
  const days = own ?? DEFAULT_INVOICE_PAYMENT_DAYS;
  return { dueAt: addWorkingDays(input.issuedAt, days), source: own == null ? 'default' : 'contract', days };
}

/**
 * Подпись вычисленного срока для интерфейса: «по договору: 5 раб. дн.»,
 * «по умолчанию: 5 раб. дн.». Явный срок из 1С подписи не требует — null.
 * Сокращение «раб. дн.» не склоняется, поэтому годится для любого числа.
 */
export function invoiceDueNote(source: InvoiceDueSource | null | undefined, days: number | null | undefined): string | null {
  if (source !== 'contract' && source !== 'default') return null;
  const count = days ?? DEFAULT_INVOICE_PAYMENT_DAYS;
  return source === 'contract'
    ? t('по договору: {days} раб. дн.', { days: count })
    : t('по умолчанию: {days} раб. дн.', { days: count });
}
