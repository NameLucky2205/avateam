// COMPOSITE-поля метамодели: одно логическое поле = набор подполей с единым UI
// (идея Twenty: ADDRESS / CURRENCY / PHONES / EMAILS / FULL_NAME).
//
// Хранение — в существующем records.data (JSONB) как вложенный объект подполей,
// БЕЗ миграции схемы. Этот модуль — единый источник правды для бэкенда и фронтенда:
//   • zod-схема ЗНАЧЕНИЯ (объект подполей; все подполя опциональны),
//   • метка (рус) и описание подполей для конструктора,
//   • строковое представление значения (для списков/поиска).
//
// Имена типов выбраны без конфликта с существующими простыми типами:
//   • простой 'phone' (строка) и 'email' (строка) уже есть в FIELD_TYPES —
//     поэтому составные названы 'phone_field' и 'email_field';
//   • 'money' (число) уже есть — составная валюта называется 'currency'.

import { z } from 'zod';
import { i18n, t, type Locale } from './i18n/core.js';
import { formatNumber } from './i18n/format.js';

// ─── Ключи составных типов ───────────────────────────────────────────────────

export type CompositeFieldKey =
  | 'address'
  | 'currency'
  | 'phone_field'
  | 'email_field'
  | 'fullname';

// ─── zod-схемы значений (все подполя опциональны; ключевые — со значением по умолчанию) ─

/** Адрес: улица, город, регион, индекс, страна. */
export const addressValueSchema = z
  .object({
    street: z.string().optional(),
    city: z.string().optional(),
    region: z.string().optional(),
    postcode: z.string().optional(),
    country: z.string().optional()
  })
  .strict();

/** Деньги: сумма (число) + код валюты (ISO 4217). */
export const currencyValueSchema = z
  .object({
    amount: z.number().optional(),
    code: z.string().optional()
  })
  .strict();

/** Телефон: номер + необязательная метка. */
export const phoneValueSchema = z
  .object({
    number: z.string().optional(),
    label: z.string().optional()
  })
  .strict();

/** Email: адрес + необязательная метка. */
export const emailValueSchema = z
  .object({
    address: z.string().optional(),
    label: z.string().optional()
  })
  .strict();

/** ФИО: имя + фамилия. */
export const fullnameValueSchema = z
  .object({
    first: z.string().optional(),
    last: z.string().optional()
  })
  .strict();

// ─── Описание подполя для конструктора ───────────────────────────────────────

export interface CompositeSubfield {
  /** Ключ подполя внутри вложенного объекта значения. */
  key: string;
  /** Метка подполя (рус). */
  label: string;
  /** JS-тип значения подполя. */
  kind: 'string' | 'number';
}

export interface CompositeFieldDef {
  key: CompositeFieldKey;
  /** Метка типа поля (рус). */
  name: string;
  /** Подполя в порядке отображения. */
  subfields: CompositeSubfield[];
  /** zod-схема значения (объект подполей). */
  schema: z.ZodTypeAny;
}

// ─── Реестр составных типов ──────────────────────────────────────────────────

export const COMPOSITE_FIELDS: CompositeFieldDef[] = [
  {
    key: 'address',
    name: i18n('Адрес'),
    schema: addressValueSchema,
    subfields: [
      { key: 'street', label: i18n('Улица'), kind: 'string' },
      { key: 'city', label: i18n('Город'), kind: 'string' },
      { key: 'region', label: i18n('Регион'), kind: 'string' },
      { key: 'postcode', label: i18n('Индекс'), kind: 'string' },
      { key: 'country', label: i18n('Страна'), kind: 'string' }
    ]
  },
  {
    key: 'currency',
    name: i18n('Сумма с валютой'),
    schema: currencyValueSchema,
    subfields: [
      { key: 'amount', label: i18n('Сумма'), kind: 'number' },
      { key: 'code', label: i18n('Валюта'), kind: 'string' }
    ]
  },
  {
    key: 'phone_field',
    name: i18n('Телефон (с меткой)'),
    schema: phoneValueSchema,
    subfields: [
      { key: 'number', label: i18n('Номер'), kind: 'string' },
      { key: 'label', label: i18n('Метка'), kind: 'string' }
    ]
  },
  {
    key: 'email_field',
    name: i18n('Email (с меткой)'),
    schema: emailValueSchema,
    subfields: [
      { key: 'address', label: i18n('Адрес'), kind: 'string' },
      { key: 'label', label: i18n('Метка'), kind: 'string' }
    ]
  },
  {
    key: 'fullname',
    name: i18n('ФИО'),
    schema: fullnameValueSchema,
    subfields: [
      { key: 'first', label: i18n('Имя'), kind: 'string' },
      { key: 'last', label: i18n('Фамилия'), kind: 'string' }
    ]
  }
];

export const COMPOSITE_FIELD_BY_KEY: Record<string, CompositeFieldDef> = Object.fromEntries(
  COMPOSITE_FIELDS.map((c) => [c.key, c])
);

/** Локализованное описание составных полей и их подполей. */
export function getLocalizedCompositeFields(locale?: Locale): CompositeFieldDef[] {
  return COMPOSITE_FIELDS.map((field) => ({
    ...field,
    name: t(field.name, undefined, locale),
    subfields: field.subfields.map((sf) => ({ ...sf, label: t(sf.label, undefined, locale) })),
  }));
}

/** Локализованная подпись подполя составного типа. */
export function compositeSubfieldLabel(type: string, subfieldKey: string, locale?: Locale): string {
  const sf = COMPOSITE_FIELD_BY_KEY[type]?.subfields.find((s) => s.key === subfieldKey);
  return sf ? t(sf.label, undefined, locale) : subfieldKey;
}

/** Является ли ключ типа составным (composite). */
export function isCompositeFieldType(key: string): boolean {
  return key in COMPOSITE_FIELD_BY_KEY;
}

// ─── Строковое представление значения (для списков/поиска) ───────────────────

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

/**
 * Человекочитаемая строка значения составного поля. Пустые подполя пропускаются.
 * Возвращает '' для пустого значения (вызывающая сторона решает про «—»).
 */
export function formatCompositeValue(type: string, value: unknown): string {
  const o = obj(value);
  switch (type) {
    case 'address': {
      const parts = [o.street, o.city, o.region, o.postcode, o.country].map(str).filter(Boolean);
      return parts.join(', ');
    }
    case 'currency': {
      const amountRaw = o.amount;
      const amount = typeof amountRaw === 'number' && Number.isFinite(amountRaw) ? amountRaw : null;
      const code = str(o.code);
      if (amount == null) return code;
      const formatted = formatMoneyAmount(amount, code);
      return code ? `${formatted} ${code}` : formatted;
    }
    case 'phone_field': {
      const number = str(o.number);
      const label = str(o.label);
      if (!number) return label ? `(${label})` : '';
      return label ? `${number} (${label})` : number;
    }
    case 'email_field': {
      const address = str(o.address);
      const label = str(o.label);
      if (!address) return label ? `(${label})` : '';
      return label ? `${address} (${label})` : address;
    }
    case 'fullname': {
      const parts = [o.first, o.last].map(str).filter(Boolean);
      return parts.join(' ');
    }
    default:
      return '';
  }
}

/**
 * Форматирование числа суммы. Группировка разрядов; символ валюты добавляет
 * вызывающая сторона (formatCompositeValue) — здесь только число.
 */
function formatMoneyAmount(amount: number, _code: string): string {
  return formatNumber(amount, { maximumFractionDigits: 2 });
}
