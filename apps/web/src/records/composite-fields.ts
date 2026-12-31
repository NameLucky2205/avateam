import { CURRENCY_SYMBOLS } from '@avateam/shared';
import { defaultCurrency, formatMoney, i18n, intlLocale, t } from '@/i18n';
// Фронтовые утилиты COMPOSITE-полей: типы значений, проверка типа, форматирование
// и пустые значения. Чистые функции без any. Источник правды по схемам/ключам —
// пакет @avateam/shared (./composite-fields там же), здесь — UI-ориентированные
// помощники для карточки записи и списков.
//
// Имена типов согласованы с shared (без конфликта с простыми 'phone'/'email'/'money'):
//   address · currency · phone_field · email_field · fullname.

// ─── Типы значений подполей ──────────────────────────────────────────────────

export interface AddressValue {
  street?: string;
  city?: string;
  region?: string;
  postcode?: string;
  country?: string;
}

export interface CurrencyValue {
  amount?: number;
  code?: string;
}

export interface PhoneValue {
  number?: string;
  label?: string;
}

export interface EmailValue {
  address?: string;
  label?: string;
}

export interface FullnameValue {
  first?: string;
  last?: string;
}

export type CompositeFieldType =
  | 'address'
  | 'currency'
  | 'phone_field'
  | 'email_field'
  | 'fullname';

export type CompositeValue =
  | AddressValue
  | CurrencyValue
  | PhoneValue
  | EmailValue
  | FullnameValue;

const COMPOSITE_TYPES: ReadonlySet<string> = new Set<CompositeFieldType>([
  'address',
  'currency',
  'phone_field',
  'email_field',
  'fullname'
]);

/** Является ли тип поля составным (composite). */
export function isCompositeType(type: string): boolean {
  return COMPOSITE_TYPES.has(type);
}

// ─── Описание подполей для рендера инпутов в карточке ─────────────────────────

export interface CompositeSubfieldUi {
  key: string;
  label: string;
  kind: 'string' | 'number';
}

const SUBFIELDS: Readonly<Record<CompositeFieldType, ReadonlyArray<CompositeSubfieldUi>>> = {
  address: [
    { key: 'street', label: i18n('Улица'), kind: 'string' },
    { key: 'city', label: i18n('Город'), kind: 'string' },
    { key: 'region', label: i18n('Регион'), kind: 'string' },
    { key: 'postcode', label: i18n('Индекс'), kind: 'string' },
    { key: 'country', label: i18n('Страна'), kind: 'string' }
  ],
  currency: [
    { key: 'amount', label: i18n('Сумма'), kind: 'number' },
    { key: 'code', label: i18n('Валюта'), kind: 'string' }
  ],
  phone_field: [
    { key: 'number', label: i18n('Номер'), kind: 'string' },
    { key: 'label', label: i18n('Метка'), kind: 'string' }
  ],
  email_field: [
    { key: 'address', label: i18n('Адрес'), kind: 'string' },
    { key: 'label', label: i18n('Метка'), kind: 'string' }
  ],
  fullname: [
    { key: 'first', label: i18n('Имя'), kind: 'string' },
    { key: 'last', label: i18n('Фамилия'), kind: 'string' }
  ]
};

/** Подполя составного типа (для рендера набора инпутов). Пустой массив для прочих. */
export function compositeSubfields(type: string): ReadonlyArray<CompositeSubfieldUi> {
  return isCompositeType(type) ? SUBFIELDS[type as CompositeFieldType].map((f) => ({ ...f, label: t(f.label) })) : [];
}

// ─── Форматирование значения в строку (для списков/read-only) ─────────────────

function s(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Код валюты из настроек поля (`options.currency`), нормализованный в верхний регистр. */
export function fieldCurrencyCode(options: unknown): string | undefined {
  if (!options || typeof options !== 'object') return undefined;
  const raw = (options as { currency?: unknown }).currency;
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.trim().toUpperCase();
  return cleaned || undefined;
}

/** Символ или код валюты для денежного поля (настройка поля или валюта организации по умолчанию). */
export function moneyFieldCurrencySymbol(options?: unknown): string {
  const code = fieldCurrencyCode(options) ?? defaultCurrency();
  return CURRENCY_SYMBOLS[code] ?? code;
}

/** Форматирование простого денежного поля с учётом `options.currency` (или валюты организации). */
export function formatMoneyFieldValue(amount: number, options?: unknown): string {
  const rounded = Math.round(amount * 100) / 100;
  const currency = fieldCurrencyCode(options);
  return currency ? formatMoney(rounded, { currency }) : formatMoney(rounded);
}

/** Деньги по коду валюты: «1 234 ₽» / «1 234 USD» через Intl.NumberFormat. */
function formatCurrency(value: CurrencyValue, options?: unknown): string {
  const amount = typeof value.amount === 'number' && Number.isFinite(value.amount) ? value.amount : null;
  const code = s(value.code).toUpperCase() || fieldCurrencyCode(options) || '';
  if (amount == null) return code;
  const effectiveCode = code || defaultCurrency();
  try {
    return new Intl.NumberFormat(intlLocale(), {
      style: 'currency',
      currency: effectiveCode,
      maximumFractionDigits: 2
    }).format(amount);
  } catch {
    // Неизвестный код валюты — показываем число + код как есть.
    const num = new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 2 }).format(amount);
    return effectiveCode ? `${num} ${effectiveCode}` : num;
  }
}

/**
 * Человекочитаемая строка значения составного поля. Пустые подполя пропускаются.
 * Возвращает '' для пустого значения (вызывающая сторона решает про «—»).
 */
export function formatComposite(type: string, value: unknown, options?: unknown): string {
  const o = asObject(value);
  switch (type) {
    case 'address': {
      const parts = [o.street, o.city, o.region, o.postcode, o.country].map(s).filter(Boolean);
      return parts.join(', ');
    }
    case 'currency':
      return formatCurrency(o as CurrencyValue, options);
    case 'phone_field': {
      const number = s(o.number);
      const label = s(o.label);
      if (!number) return label ? `(${label})` : '';
      return label ? `${number} (${label})` : number;
    }
    case 'email_field': {
      const address = s(o.address);
      const label = s(o.label);
      if (!address) return label ? `(${label})` : '';
      return label ? `${address} (${label})` : address;
    }
    case 'fullname': {
      const parts = [o.first, o.last].map(s).filter(Boolean);
      return parts.join(' ');
    }
    default:
      return '';
  }
}

// ─── Форматирование calc-значения (read-only) ────────────────────────────────

/**
 * Человекочитаемая строка вычисляемого (calc) значения для показа.
 *   • output 'number' | 'money' | 'percentage' (или число без output) → локализованное число;
 *   • output 'date' (или ISO-строка даты) → дата 'ДД.ММ.ГГГГ';
 *   • прочее → строка как есть.
 * null/undefined/пустое → '—'.
 */
export function formatCalc(value: unknown, output?: string): string {
  if (value == null) return '—';

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '—';
    return new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 2 }).format(value);
  }

  if (typeof value === 'boolean') {
    return value ? t('Да') : t('Нет');
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return '—';

    if (output === 'date') {
      const ms = Date.parse(trimmed);
      return Number.isFinite(ms) ? new Date(ms).toLocaleDateString(intlLocale()) : trimmed;
    }

    if (output === 'number' || output === 'money' || output === 'percentage') {
      const num = Number(trimmed);
      return Number.isFinite(num)
        ? new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 2 }).format(num)
        : trimmed;
    }

    return trimmed;
  }

  return String(value);
}

// ─── Пустые значения ─────────────────────────────────────────────────────────

/** Пустое значение составного поля (объект с пустыми подполями). */
export function emptyCompositeValue(type: string, options?: unknown): CompositeValue {
  switch (type) {
    case 'address':
      return { street: '', city: '', region: '', postcode: '', country: '' };
    case 'currency':
      return { amount: undefined, code: fieldCurrencyCode(options) ?? defaultCurrency() };
    case 'phone_field':
      return { number: '', label: '' };
    case 'email_field':
      return { address: '', label: '' };
    case 'fullname':
      return { first: '', last: '' };
    default:
      return {};
  }
}
