// Locale-aware formatting helpers (currency, dates, numbers, sorting, plurals).
// Shared across Web and API with bounded Intl formatter caches.

import { getLocale, tp, type Locale } from './core.js';

export const CURRENCY_SYMBOLS: Readonly<Record<string, string>> = {
  RUB: '₽',
  RUR: '₽',
  USD: '$',
  EUR: '€',
  KZT: '₸',
  BYN: 'Br',
  CNY: '¥',
  GBP: '£',
};

const PREFIX_CURRENCIES = new Set(['USD', 'EUR', 'GBP']);
const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_FORMATTER_CACHE = 128;

const numberFormatterCache = new Map<string, Intl.NumberFormat>();
const dateFormatterCache = new Map<string, Intl.DateTimeFormat>();

let defaultCurrencyOverride: string | null = null;
let currencyProvider: (() => string | null) | null = null;

/** BCP-47 tag corresponding to the active (or overridden) UI locale. */
export function intlLocale(localeOverride?: Locale): 'ru-RU' | 'en-US' {
  return (localeOverride ?? getLocale()) === 'en' ? 'en-US' : 'ru-RU';
}

/** Configure process-wide fallback currency (null = derive from locale: en -> USD, ru -> RUB). */
export function setDefaultCurrency(currency: string | null): void {
  const cleaned = currency?.trim().toUpperCase() ?? '';
  defaultCurrencyOverride = cleaned || null;
}

/** Register a reactive/request-scoped currency provider (returns ISO code or null to fallback). */
export function setCurrencyProvider(fn: (() => string | null) | null): void {
  currencyProvider = fn;
}

/** Resolve default currency code for amounts without an explicit currency. */
export function defaultCurrency(localeOverride?: Locale): string {
  const provided = currencyProvider?.()?.trim().toUpperCase();
  if (provided) return provided;
  if (defaultCurrencyOverride) return defaultCurrencyOverride;
  return (localeOverride ?? getLocale()) === 'en' ? 'USD' : 'RUB';
}

function getNumberFormatter(tag: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${tag}|${JSON.stringify(options)}`;
  const cached = numberFormatterCache.get(key);
  if (cached) return cached;
  if (numberFormatterCache.size >= MAX_FORMATTER_CACHE) numberFormatterCache.clear();
  const fmt = new Intl.NumberFormat(tag, options);
  numberFormatterCache.set(key, fmt);
  return fmt;
}

function getDateFormatter(tag: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${tag}|${JSON.stringify(options)}`;
  const cached = dateFormatterCache.get(key);
  if (cached) return cached;
  if (dateFormatterCache.size >= MAX_FORMATTER_CACHE) dateFormatterCache.clear();
  const fmt = new Intl.DateTimeFormat(tag, options);
  dateFormatterCache.set(key, fmt);
  return fmt;
}

/**
 * Russian plural declension (preserved for backwards compatibility & RU tests).
 */
export function pluralRu(n: number, one: string, few: string, many: string): string {
  return tp(n, [one, few, many], [one, many], 'ru');
}

/** Alias of `tp` for readable pluralization across Web/API. */
export const pluralize = tp;

export interface FormatMoneyOptions {
  /** Currency code (defaults to defaultCurrency(): RUB in ru, USD in en), custom suffix, or null. */
  currency?: string | null;
  /** Fixed fraction digits (default: 0 for integers, 2 for fractional). */
  fractionDigits?: number;
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
  showSign?: boolean;
  compact?: boolean;
  fallback?: string;
  locale?: Locale;
}

/**
 * Format monetary amount according to the active locale:
 * - `ru-RU`: `1\u00a0250\u00a0₽` (non-breaking spaces preserved for existing tests)
 * - `en-US`: `$1,250`, `-$1,250`, `+$1,250`, `$1.2M` for USD/EUR/GBP; suffix for other codes
 */
export function formatMoney(
  value: number | null | undefined,
  opts: FormatMoneyOptions = {},
): string {
  const fallback = opts.fallback ?? '—';
  if (value == null || !Number.isFinite(value)) return fallback;

  const locale = opts.locale ?? getLocale();
  const tag = intlLocale(locale);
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

  const formatOpts: Intl.NumberFormatOptions = {
    minimumFractionDigits: minDigits,
    maximumFractionDigits: Math.max(minDigits, maxDigits),
    ...(opts.showSign ? { signDisplay: 'exceptZero' } : {}),
    ...(opts.compact ? { notation: 'compact' } : {}),
  };

  const formatter = getNumberFormatter(tag, formatOpts);
  if (opts.currency === null || opts.currency === '') {
    return formatter.format(amount);
  }

  const code = opts.currency ?? defaultCurrency(locale);
  const upper = code.toUpperCase();
  const symbol = CURRENCY_SYMBOLS[upper] ?? code;

  if (locale === 'en' && PREFIX_CURRENCIES.has(upper)) {
    const sign = amount < 0 ? '-' : opts.showSign && amount > 0 ? '+' : '';
    const absFmt = getNumberFormatter(tag, {
      minimumFractionDigits: minDigits,
      maximumFractionDigits: Math.max(minDigits, maxDigits),
      ...(opts.compact ? { notation: 'compact' } : {}),
    }).format(Math.abs(amount));
    return `${sign}${symbol}${absFmt}`;
  }

  return `${formatter.format(amount)}\u00a0${symbol}`;
}

export interface FormatDateOptions {
  withTime?: boolean;
  monthStyle?: 'numeric' | 'short' | 'long';
  withYear?: boolean;
  timeZone?: string;
  fallback?: string;
  locale?: Locale;
}

/**
 * Format ISO string, Date, or timestamp according to the active locale.
 * Pure `YYYY-MM-DD` strings are parsed without timezone shift.
 */
export function formatDate(
  iso: string | Date | number | null | undefined,
  opts: FormatDateOptions = {},
): string {
  const fallback = opts.fallback ?? '—';
  if (iso == null || iso === '') return fallback;

  let date: Date;
  const effectiveTimeZone = opts.timeZone;

  if (typeof iso === 'string') {
    const trimmed = iso.trim();
    const dateOnly = ISO_DATE_ONLY_RE.exec(trimmed);
    if (dateOnly && !opts.withTime) {
      const y = Number(dateOnly[1]);
      const m = Number(dateOnly[2]);
      const d = Number(dateOnly[3]);
      if (effectiveTimeZone) {
        date = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
        if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
          return fallback;
        }
      } else {
        date = new Date(y, m - 1, d);
        if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) {
          return fallback;
        }
      }
    } else {
      date = new Date(trimmed);
    }
  } else {
    date = iso instanceof Date ? iso : new Date(iso);
  }

  if (Number.isNaN(date.getTime())) return fallback;

  const locale = opts.locale ?? getLocale();
  const tag = intlLocale(locale);
  const monthStyle = opts.monthStyle ?? 'numeric';
  const withYear = opts.withYear ?? true;

  const formatOptions: Intl.DateTimeFormatOptions = {
    day: monthStyle === 'numeric' ? '2-digit' : 'numeric',
    month: monthStyle === 'numeric' ? '2-digit' : monthStyle,
    ...(withYear ? { year: 'numeric' } : {}),
    ...(opts.withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
    ...(effectiveTimeZone ? { timeZone: effectiveTimeZone } : {}),
  };

  return getDateFormatter(tag, formatOptions).format(date);
}

/** Format plain number according to the active locale. */
export function formatNumber(
  value: number | null | undefined,
  opts: Intl.NumberFormatOptions & { fallback?: string; locale?: Locale } = {},
): string {
  const { fallback = '—', locale, ...intlOpts } = opts;
  if (value == null || !Number.isFinite(value)) return fallback;
  return getNumberFormatter(intlLocale(locale), intlOpts).format(value);
}

/** Locale-aware string collation comparator. */
export function compareLocaleStrings(a: string, b: string, localeOverride?: Locale): number {
  return a.localeCompare(b, intlLocale(localeOverride));
}
