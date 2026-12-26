import { i18n, intlLocale, t } from '@/i18n';
/** Null denotes unavailable accounting evidence, never a zero receipt. */
export function money(value: number | null | undefined, currency = 'RUB'): string {
  if (value == null || !Number.isFinite(value)) return t('Нет данных');
  try {
    return new Intl.NumberFormat(intlLocale(), { style: 'currency', currency, maximumFractionDigits: 2 }).format(value);
  } catch {
    return `${new Intl.NumberFormat(intlLocale()).format(value)} ${currency}`;
  }
}

export function dateLabel(value: string | null | undefined, timeZone?: string): string {
  if (!value) return t('Не указан');
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const instant = new Date(dateOnly ? `${value}T12:00:00Z` : value);
  if (!Number.isFinite(instant.getTime())) return value;
  return new Intl.DateTimeFormat(intlLocale(), {
    day: 'numeric', month: 'short', year: 'numeric',
    ...(!dateOnly ? { hour: '2-digit', minute: '2-digit', timeZone } : { timeZone: 'UTC' }),
  }).format(instant);
}

export function fieldText(data: Record<string, unknown> | undefined | null, key: string): string {
  const value = data?.[key];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : t('Не удалось загрузить данные. Повторите попытку.');
}

export function invoiceMoney(value: number | null, currency: string | null): string {
  if (value == null) return t('Нет данных');
  if (!currency) return t('{v0} · валюта не указана', { v0: new Intl.NumberFormat(intlLocale()).format(value) });
  return money(value, currency);
}

const INVOICE_STATES: Record<string, string> = {
  posted: i18n('Проведён'), draft: i18n('Не проведён'), not_in_latest_sync: i18n('Удалён в 1С'), unknown: i18n('Неизвестно'),
};

export function invoiceStateLabel(state: string): string {
  const raw = INVOICE_STATES[state];
  return raw ? t(raw) : state;
}

/** Сумма счёта 1С: валюта в УНФ — ссылка на справочник, код мы не угадываем. */
export function invoiceAmount(value: number | null, currency: string | null): string {
  if (value == null) return t('Нет данных');
  return currency ? money(value, currency) : new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 2 }).format(value);
}
