// Канонические функции форматирования UI Kit (ru-RU):
// склонение числительных, денежные суммы и даты.

const CURRENCY_SYMBOLS: Readonly<Record<string, string>> = {
  RUB: '₽',
  RUR: '₽',
  USD: '$',
  EUR: '€',
  KZT: '₸',
  BYN: 'Br',
  CNY: '¥',
  GBP: '£',
};

const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Русское склонение существительного после числа:
 *   pluralRu(1, 'задача', 'задачи', 'задач')  -> 'задача'
 *   pluralRu(2, 'задача', 'задачи', 'задач')  -> 'задачи'
 *   pluralRu(5, 'задача', 'задачи', 'задач')  -> 'задач'
 *   pluralRu(11, 'задача', 'задачи', 'задач') -> 'задач'
 *   pluralRu(1.5, 'день', 'дня', 'дней')      -> 'дня'
 */
export function pluralRu(n: number, one: string, few: string, many: string): string {
  if (!Number.isFinite(n)) return many;
  const abs = Math.abs(n);
  if (!Number.isInteger(abs)) return few;
  const mod100 = abs % 100;
  if (mod100 >= 11 && mod100 <= 14) return many;
  const mod10 = abs % 10;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

export interface FormatMoneyOptions {
  /** Код валюты (по умолчанию 'RUB' → '₽'), произвольный суффикс или null (без валюты). */
  currency?: string | null;
  /** Фиксированное число знаков после запятой (если не задано: 0 для целых, 2 для дробных). */
  fractionDigits?: number;
  /** Минимальное число дробных знаков (имеет приоритет над fractionDigits). */
  minimumFractionDigits?: number;
  /** Максимальное число дробных знаков (имеет приоритет над fractionDigits). */
  maximumFractionDigits?: number;
  /** Показывать '+' для положительных значений. */
  showSign?: boolean;
  /** Компактная нотация ('1,2 млн ₽'). */
  compact?: boolean;
  /** Заглушка для null / undefined / NaN / Infinity (по умолчанию '—'). */
  fallback?: string;
}

/**
 * Форматирует денежную сумму по правилам русской локали.
 * Разделитель разрядов и пробел перед символом валюты — неразрывные (\u00a0).
 */
export function formatMoney(
  value: number | null | undefined,
  opts: FormatMoneyOptions = {},
): string {
  const fallback = opts.fallback ?? '—';
  if (value == null || !Number.isFinite(value)) return fallback;

  const amount = Object.is(value, -0) ? 0 : value;
  const hasExplicitDigits =
    opts.fractionDigits !== undefined ||
    opts.minimumFractionDigits !== undefined ||
    opts.maximumFractionDigits !== undefined;

  let minDigits: number;
  let maxDigits: number;
  if (opts.compact && !hasExplicitDigits) {
    minDigits = 0;
    maxDigits = 1;
  } else if (hasExplicitDigits) {
    minDigits = opts.minimumFractionDigits ?? opts.fractionDigits ?? 0;
    maxDigits = opts.maximumFractionDigits ?? opts.fractionDigits ?? Math.max(minDigits, 2);
  } else {
    const hasCents = Math.round(Math.abs(amount) * 100) % 100 !== 0;
    minDigits = hasCents ? 2 : 0;
    maxDigits = hasCents ? 2 : 0;
  }

  const formatter = new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: minDigits,
    maximumFractionDigits: Math.max(minDigits, maxDigits),
    ...(opts.showSign ? { signDisplay: 'exceptZero' } : {}),
    ...(opts.compact ? { notation: 'compact' } : {}),
  });

  const formatted = formatter.format(amount);
  if (opts.currency === null || opts.currency === '') return formatted;

  const code = opts.currency ?? 'RUB';
  const symbol = CURRENCY_SYMBOLS[code.toUpperCase()] ?? code;
  return `${formatted}\u00a0${symbol}`;
}

export interface FormatDateOptions {
  /** Добавлять время (ЧЧ:ММ). */
  withTime?: boolean;
  /** Формат месяца: 'numeric' (13.12.2026), 'short' (13 дек. 2026 г.) или 'long' (13 декабря 2026 г.). */
  monthStyle?: 'numeric' | 'short' | 'long';
  /** Показывать год (по умолчанию true). */
  withYear?: boolean;
  /** Часовой пояс IANA (например, 'Europe/Moscow', 'UTC'). */
  timeZone?: string;
  /** Заглушка для пустой или невалидной даты (по умолчанию '—'). */
  fallback?: string;
}

/**
 * Форматирует ISO-строку, Date или timestamp по правилам ru-RU.
 * Чистую дату `YYYY-MM-DD` разбирает без сдвига по часовому поясу.
 */
export function formatDate(
  iso: string | Date | number | null | undefined,
  opts: FormatDateOptions = {},
): string {
  const fallback = opts.fallback ?? '—';
  if (iso == null || iso === '') return fallback;

  let date: Date;
  let effectiveTimeZone = opts.timeZone;

  if (typeof iso === 'string') {
    const trimmed = iso.trim();
    const dateOnly = ISO_DATE_ONLY_RE.exec(trimmed);
    if (dateOnly && !opts.withTime) {
      const y = Number(dateOnly[1]);
      const m = Number(dateOnly[2]);
      const d = Number(dateOnly[3]);
      if (effectiveTimeZone) {
        date = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
        if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return fallback;
      } else {
        date = new Date(y, m - 1, d);
        if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return fallback;
      }
    } else {
      date = new Date(trimmed);
    }
  } else {
    date = iso instanceof Date ? iso : new Date(iso);
  }

  if (Number.isNaN(date.getTime())) return fallback;

  const monthStyle = opts.monthStyle ?? 'numeric';
  const withYear = opts.withYear ?? true;

  const formatOptions: Intl.DateTimeFormatOptions = {
    day: monthStyle === 'numeric' ? '2-digit' : 'numeric',
    month: monthStyle === 'numeric' ? '2-digit' : monthStyle,
    ...(withYear ? { year: 'numeric' } : {}),
    ...(opts.withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
    ...(effectiveTimeZone ? { timeZone: effectiveTimeZone } : {}),
  };

  return new Intl.DateTimeFormat('ru-RU', formatOptions).format(date);
}
