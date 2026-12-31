// Значения полей шаблона из обычных данных карточек.
//
// Одна чистая функция на все случаи: её результат человек видит в таблице
// «поле — значение — откуда» перед формированием, его же получает договор и
// его же кладём в снимок редакции, чтобы потом понять, что изменилось. Если
// бы предпросмотр и формирование считали каждый по-своему, «зелёная» таблица
// давала бы договор с пустым ИНН.
//
// Загрузка карточек, права на поля и пояс аккаунта — забота вызывающего:
// сюда приходят уже разрешённые к показу данные и даты в виде YYYY-MM-DD.

import { TEMPLATE_FIELDS, templateFieldByKey, t } from '@avateam/shared';
import type { TemplateTag } from './fields.js';
import {
  amountFull, amountInWords, formatDate, formatDateQuoted, formatDateText, formatMoney, toCents, vatText,
} from './ru-format.js';

/** Карточка стороны или контактного лица: название и данные полей. */
export interface PartySource {
  readonly title: string | null;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface TemplateSource {
  readonly doc: { number: string | null; edition: number; date: string; city: string | null };
  readonly contract: {
    title: string | null; kind: string | null; subject: string | null; paymentTerms: string | null;
    /** Сумма как пришла из базы: число или NUMERIC-строка. */
    amount: unknown; monthly: unknown; currency: string;
    /** Ставка НДС: число — процент, null — «не облагается», undefined — не настроена. */
    vatRate?: number | null;
    startDate: string | null; endDate: string | null; dueDate: string | null;
    /** NDA: лица с доступом — по одному в строке «ФИО email». */
    accessPersons?: string | null;
    /** NDA: партнёрское соглашение, на которое ссылается п. 6 (номер и дата YYYY-MM-DD). */
    relatedNumber?: string | null; relatedDate?: string | null;
  };
  readonly party: PartySource | null;
  readonly contact: PartySource | null;
  readonly manager: { name: string | null; email: string | null } | null;
  readonly our: PartySource | null;
}

export type FieldValues = ReadonlyMap<string, string | null>;

/** Скаляр из данных карточки; объект или массив значением поля не считается. */
function scalar(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

const REQUISITE_KEYS = ['legal_name', 'inn', 'kpp', 'ogrn', 'legal_address', 'bank_name', 'bank_bik',
  'bank_account', 'bank_corr', 'ceo', 'ceo_post', 'signer', 'email', 'phone'] as const;

/**
 * «Иванова Елена Петровна» → «Иванова Е.П.» — так подпись стоит под
 * договором. Одно слово (название вместо ФИО) остаётся как есть; лишние слова
 * («оглы», двойное отчество) в инициалы не идут — берём первые два после фамилии.
 */
export function shortPersonName(full: string | null): string | null {
  const parts = (full ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return parts[0] ?? null;
  const initials = parts.slice(1, 3).map((part) => `${part.charAt(0).toUpperCase()}.`).join('');
  return `${parts[0]} ${initials}`;
}

/**
 * «ИНН …, КПП …, ОГРН …, адрес: …, р/с … в …, БИК …, к/с …» — только
 * заполненные части. Пусто всё — null («не заполнено»), а не пустая строка.
 */
export function requisitesLine(get: (key: string) => string | null): string | null {
  const account = get('bank_account');
  const bank = get('bank_name');
  const parts = [
    get('inn') && `ИНН ${get('inn')}`,
    get('kpp') && `КПП ${get('kpp')}`,
    get('ogrn') && `ОГРН ${get('ogrn')}`,
    get('legal_address') && `адрес: ${get('legal_address')}`,
    account ? `р/с ${account}${bank ? ` в ${bank}` : ''}` : bank && `банк: ${bank}`,
    get('bank_bik') && `БИК ${get('bank_bik')}`,
    get('bank_corr') && `к/с ${get('bank_corr')}`,
  ].filter((part): part is string => !!part);
  return parts.length ? parts.join(', ') : null;
}

function partyValues(group: 'party' | 'our', party: PartySource | null): Array<[string, string | null]> {
  const data = party?.data ?? {};
  const own = (key: string): unknown => (Object.hasOwn(data, key) ? data[key] : undefined);
  const entries: Array<[string, string | null]> = [[`${group}.name`, scalar(party?.title)]];
  for (const key of REQUISITE_KEYS) {
    // До карточки контрагента адрес жил в поле «Адрес» — берём его, если юридического нет.
    const raw = key === 'legal_address' ? scalar(own(key)) ?? scalar(own('address')) : scalar(own(key));
    entries.push([`${group}.${key}`, raw]);
  }
  const byKey = new Map(entries);
  entries.push([`${group}.ceo_short`, shortPersonName(byKey.get(`${group}.ceo`) ?? null)]);
  entries.push([`${group}.requisites`, requisitesLine((key) => byKey.get(`${group}.${key}`) ?? null)]);
  return entries;
}

function dateValues(prefix: string, iso: string | null): Array<[string, string | null]> {
  return [[prefix, iso ? formatDate(iso) : null], [`${prefix}_text`, iso ? formatDateText(iso) : null]];
}

function moneyValues(source: TemplateSource['contract']): Array<[string, string | null]> {
  const cents = toCents(source.amount);
  const monthly = toCents(source.monthly);
  const vat = source.vatRate === undefined ? null
    : source.vatRate === null ? vatText(0, null) : cents === null ? null : vatText(cents, source.vatRate, source.currency);
  return [
    ['contract.amount', cents === null ? null : formatMoney(cents)],
    ['contract.amount_words', cents === null ? null : amountInWords(cents, source.currency)],
    ['contract.amount_full', cents === null ? null : amountFull(cents, source.currency)],
    ['contract.vat_text', vat],
    ['contract.monthly', monthly === null ? null : formatMoney(monthly)],
    ['contract.monthly_words', monthly === null ? null : amountInWords(monthly, source.currency)],
  ];
}

function docValues(doc: TemplateSource['doc']): Array<[string, string | null]> {
  return [
    ['doc.number', scalar(doc.number)],
    ['doc.edition', String(doc.edition)],
    ['doc.date', formatDate(doc.date)],
    ['doc.date_text', formatDateText(doc.date)],
    ['doc.date_quoted', formatDateQuoted(doc.date)],
    ['doc.city', scalar(doc.city)],
  ];
}

/** Лица с доступом из карточки (по одному в строке) → «ФИО email, ФИО email» для п. 3 NDA. */
function accessPersonsLine(raw: string | null | undefined): string | null {
  const lines = (raw ?? '').split(/\r?\n/).map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  return lines.length ? lines.join(', ') : null;
}

function contractValues(contract: TemplateSource['contract']): Array<[string, string | null]> {
  return [
    ['contract.title', scalar(contract.title)],
    ['contract.kind', scalar(contract.kind)],
    ['contract.subject', scalar(contract.subject)],
    ['contract.payment_terms', scalar(contract.paymentTerms)],
    ['contract.access_persons', accessPersonsLine(contract.accessPersons)],
    ['contract.related_number', scalar(contract.relatedNumber)],
    ['contract.related_date_quoted', contract.relatedDate ? formatDateQuoted(contract.relatedDate) : null],
    ...moneyValues(contract),
    ...dateValues('contract.start_date', contract.startDate),
    ...dateValues('contract.end_date', contract.endDate),
    ...dateValues('contract.due_date', contract.dueDate),
  ];
}

/** Значение каждого поля каталога: строка для договора или null — «не заполнено». */
export function templateFieldValues(source: TemplateSource): FieldValues {
  const contact = source.contact;
  const entries = new Map<string, string | null>([
    ...docValues(source.doc),
    ...contractValues(source.contract),
    ...partyValues('party', source.party),
    ['contact.name', scalar(contact?.title)],
    ['contact.email', scalar(contact?.data.email)],
    ['contact.phone', scalar(contact?.data.phone)],
    ['manager.name', scalar(source.manager?.name)],
    ['manager.email', scalar(source.manager?.email)],
    ...partyValues('our', source.our),
  ]);
  // Поле каталога без правила — ошибка разработчика; пусть видна сразу, а не пустотой в договоре.
  for (const field of TEMPLATE_FIELDS) {
    if (!entries.has(field.key)) throw new Error(t('Нет правила значения для поля {v0}', { v0: field.key }));
  }
  return entries;
}

export interface MissingField { readonly key: string; readonly label: string }

/** Обязательные поля шаблона без значения — их называют человеку по-русски. */
export function missingFields(tags: readonly TemplateTag[], values: FieldValues): MissingField[] {
  return tags
    .filter((tag) => !tag.optional && !values.get(tag.key))
    .map((tag) => ({ key: tag.key, label: templateFieldByKey(tag.key)?.label ?? tag.key }));
}

function ownScalar(data: Readonly<Record<string, unknown>> | undefined, key: string): string | null {
  return data && Object.hasOwn(data, key) ? scalar(data[key]) : null;
}

/**
 * Поля, которые искажены или опустошены правами просмотра:
 * - итоговое значение глазами смотрящего отличается от полной карточки (например,
 *   составной `requisites` без скрытого `bank_account` или `legal_address`,
 *   упавший на фактический `address`);
 * - первичный `legal_address` заполнен в полной карточке и скрыт от смотрящего,
 *   даже если запасной `address` совпал с ним дословно.
 */
export function detectHiddenFields(
  source: TemplateSource,
  full: TemplateSource,
  values: FieldValues,
  everything: FieldValues,
): Set<string> {
  const hidden = new Set<string>();
  for (const [key, fullValue] of everything) {
    if (fullValue != null && values.get(key) !== fullValue) hidden.add(key);
  }
  for (const group of ['party', 'our'] as const) {
    if (ownScalar(full[group]?.data, 'legal_address') != null && ownScalar(source[group]?.data, 'legal_address') == null) {
      hidden.add(`${group}.legal_address`);
      hidden.add(`${group}.requisites`);
    }
  }
  return hidden;
}

/** Скрытые правами поля очищаются до null, чтобы в предпросмотр и .docx не попали неполные реквизиты или чужой fallback. */
export function redactHiddenValues(values: FieldValues, hidden: ReadonlySet<string>): FieldValues {
  if (hidden.size === 0) return values;
  const redacted = new Map(values);
  for (const key of hidden) {
    if (redacted.has(key)) redacted.set(key, null);
  }
  return redacted;
}
