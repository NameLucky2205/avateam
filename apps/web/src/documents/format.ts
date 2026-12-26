/** Null denotes unavailable accounting evidence, never a zero receipt. */
export function money(value: number | null | undefined, currency = 'RUB'): string {
  if (value == null || !Number.isFinite(value)) return 'Нет данных';
  try {
    return new Intl.NumberFormat('ru-RU', { style: 'currency', currency, maximumFractionDigits: 2 }).format(value);
  } catch {
    return `${new Intl.NumberFormat('ru-RU').format(value)} ${currency}`;
  }
}

export function dateLabel(value: string | null | undefined, timeZone?: string): string {
  if (!value) return 'Не указан';
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const instant = new Date(dateOnly ? `${value}T12:00:00Z` : value);
  if (!Number.isFinite(instant.getTime())) return value;
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric', month: 'short', year: 'numeric',
    ...(!dateOnly ? { hour: '2-digit', minute: '2-digit', timeZone } : { timeZone: 'UTC' }),
  }).format(instant);
}

export function fieldText(data: Record<string, unknown> | undefined | null, key: string): string {
  const value = data?.[key];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Не удалось загрузить данные. Повторите попытку.';
}

export function invoiceMoney(value: number | null, currency: string | null): string {
  if (value == null) return 'Нет данных';
  if (!currency) return `${new Intl.NumberFormat('ru-RU').format(value)} · валюта не указана`;
  return money(value, currency);
}

const INVOICE_STATES: Record<string, string> = {
  posted: 'Проведён', draft: 'Не проведён', not_in_latest_sync: 'Удалён в 1С', unknown: 'Неизвестно',
};

export function invoiceStateLabel(state: string): string {
  return INVOICE_STATES[state] ?? state;
}

/** Сумма счёта 1С: валюта в УНФ — ссылка на справочник, код мы не угадываем. */
export function invoiceAmount(value: number | null, currency: string | null): string {
  if (value == null) return 'Нет данных';
  return currency ? money(value, currency) : new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value);
}
