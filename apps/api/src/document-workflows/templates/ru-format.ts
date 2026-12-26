// Русские форматы для договоров: даты, суммы цифрами и прописью, НДС.
//
// Почему не Intl: разделитель разрядов и форма месяцев зависят от версии ICU,
// а CI (Node 20) и сервер собраны с разными. Договор, сформированный сегодня,
// после обновления Node получил бы в «120 000,00» другой пробел и перестал бы
// совпадать со своей же редакцией при сверке. Поэтому всё собрано руками и
// закреплено тестами.
//
// Суммы ходят в копейках целым числом: 0,1 + 0,2 в плавающей точке — это
// 0,30000000000000004, и такая «копейка» однажды доехала бы до текста договора.

import { zonedParts } from '@avateam/shared';

const NBSP = ' ';

const MONTHS_GENITIVE = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
] as const;

interface DateParts { year: number; month: number; day: number }

/** Строгий разбор YYYY-MM-DD: 30 февраля и «12.10.2026» датой не считаются. */
function parseIsoDate(value: string): DateParts | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(year, month - 1, day));
  const valid = probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
  return valid ? { year, month, day } : null;
}

const two = (n: number): string => String(n).padStart(2, '0');

/** 12.10.2026 */
export function formatDate(iso: string): string | null {
  const d = parseIsoDate(iso);
  return d ? `${two(d.day)}.${two(d.month)}.${d.year}` : null;
}

/** 12 октября 2026 г. — день без ведущего нуля, как в печатной речи. */
export function formatDateText(iso: string): string | null {
  const d = parseIsoDate(iso);
  return d ? `${d.day} ${MONTHS_GENITIVE[d.month - 1]} ${d.year} г.` : null;
}

/** «12» октября 2026 г. — так дату ставят в шапке договора. */
export function formatDateQuoted(iso: string): string | null {
  const d = parseIsoDate(iso);
  return d ? `«${two(d.day)}» ${MONTHS_GENITIVE[d.month - 1]} ${d.year} г.` : null;
}

/**
 * Календарная дата момента в поясе аккаунта. Сервер живёт в UTC: договор,
 * сформированный в 00:30 по Москве, иначе получил бы вчерашнее число.
 */
export function dateInZone(instant: Date, timezone: string): string {
  const p = zonedParts(instant, timezone);
  return `${p.year}-${two(p.month)}-${two(p.day)}`;
}

/**
 * Сумма в копейках. Принимает число или строку из базы (NUMERIC приходит
 * строкой), пробелы-разделители разрядов и запятую. Третий знак после запятой
 * округляется половиной вверх — по десятичной записи, а не по двоичной
 * (1.005 — это 1 рубль 01 копейка, хотя в double оно чуть меньше).
 * Непонятное — null: «суммы нет» и «сумма ноль» — разные утверждения.
 */
export function toCents(value: unknown): number | null {
  const text = typeof value === 'number' ? (Number.isFinite(value) ? String(value) : '')
    : typeof value === 'string' ? value.replace(/[\s  ]/g, '') : '';
  const decimal = text.includes('.') && text.includes(',') ? '' : text.replace(',', '.');
  const m = /^(\d+)(?:\.(\d+))?$/.exec(decimal);
  if (!m) return null;
  const frac = (m[2] ?? '').padEnd(3, '0');
  const cents = Number(m[1]) * 100 + Number(frac.slice(0, 2)) + (Number(frac[2]) >= 5 ? 1 : 0);
  return Number.isSafeInteger(cents) ? cents : null;
}

/** 120 000,00 — разряды неразрывным пробелом, чтобы сумма не рвалась по строкам. */
export function formatMoney(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(cents));
  const rubles = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  return `${sign}${rubles},${two(abs % 100)}`;
}

export type Gender = 'm' | 'f';

const UNITS: Record<Gender, readonly string[]> = {
  m: ['', 'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять'],
  f: ['', 'одна', 'две', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять'],
};
const TEENS = ['десять', 'одиннадцать', 'двенадцать', 'тринадцать', 'четырнадцать',
  'пятнадцать', 'шестнадцать', 'семнадцать', 'восемнадцать', 'девятнадцать'];
const TENS = ['', '', 'двадцать', 'тридцать', 'сорок', 'пятьдесят',
  'шестьдесят', 'семьдесят', 'восемьдесят', 'девяносто'];
const HUNDREDS = ['', 'сто', 'двести', 'триста', 'четыреста', 'пятьсот',
  'шестьсот', 'семьсот', 'восемьсот', 'девятьсот'];

/** Формы «один / два / пять» — по двум последним цифрам. */
export function pluralRu(n: number, forms: readonly [string, string, string]): string {
  const tail = Math.abs(n) % 100;
  if (tail >= 11 && tail <= 14) return forms[2];
  const last = tail % 10;
  if (last === 1) return forms[0];
  if (last >= 2 && last <= 4) return forms[1];
  return forms[2];
}

function triadWords(n: number, gender: Gender): string[] {
  const words = [HUNDREDS[Math.floor(n / 100)] ?? ''];
  const rest = n % 100;
  if (rest >= 10 && rest < 20) words.push(TEENS[rest - 10] ?? '');
  else words.push(TENS[Math.floor(rest / 10)] ?? '', UNITS[gender][rest % 10] ?? '');
  return words.filter(Boolean);
}

// Разряды старше единиц: тысяча — женского рода («одна тысяча»), остальные — мужского.
const SCALES: ReadonlyArray<{ forms: readonly [string, string, string]; gender: Gender }> = [
  { forms: ['тысяча', 'тысячи', 'тысяч'], gender: 'f' },
  { forms: ['миллион', 'миллиона', 'миллионов'], gender: 'm' },
  { forms: ['миллиард', 'миллиарда', 'миллиардов'], gender: 'm' },
  { forms: ['триллион', 'триллиона', 'триллионов'], gender: 'm' },
];

/** Целое число прописью; род нужен для «один рубль» / «одна тысяча». */
export function numberInWords(n: number, gender: Gender): string {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('Число прописью: нужно целое неотрицательное');
  if (n === 0) return 'ноль';
  const words: string[] = [];
  const triads = String(n).padStart(Math.ceil(String(n).length / 3) * 3, '0').match(/\d{3}/g) ?? [];
  triads.forEach((digits, i) => {
    const value = Number(digits);
    const scale = SCALES[triads.length - 2 - i];
    if (value === 0) return;
    words.push(...triadWords(value, scale?.gender ?? gender));
    if (scale) words.push(pluralRu(value, scale.forms));
  });
  return words.join(' ');
}

interface CurrencyWords {
  major: readonly [string, string, string];
  majorGender: Gender;
  minor: readonly [string, string, string];
  /** Сокращение после суммы цифрами: «21 639,34 руб.». */
  short: string;
}

const CURRENCIES: Readonly<Record<string, CurrencyWords>> = {
  RUB: { major: ['рубль', 'рубля', 'рублей'], majorGender: 'm', minor: ['копейка', 'копейки', 'копеек'], short: 'руб.' },
  USD: { major: ['доллар США', 'доллара США', 'долларов США'], majorGender: 'm', minor: ['цент', 'цента', 'центов'], short: 'долл. США' },
  EUR: { major: ['евро', 'евро', 'евро'], majorGender: 'm', minor: ['цент', 'цента', 'центов'], short: 'евро' },
};

function splitCents(cents: number): { major: number; minor: number } {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new RangeError('Сумма должна быть целым числом копеек');
  return { major: Math.floor(cents / 100), minor: cents % 100 };
}

/** «рублей 00 копеек» — хвост суммы: валюта и копейки цифрами со склонением. */
function currencyTail(cents: number, words: CurrencyWords): string {
  const { major, minor } = splitCents(cents);
  return `${pluralRu(major, words.major)} ${two(minor)} ${pluralRu(minor, words.minor)}`;
}

/**
 * Сумма прописью: «сто двадцать тысяч рублей 00 копеек». Копейки по обычаю
 * пишут цифрами. Для валюты без известных слов — null, а не выдуманное слово.
 */
export function amountInWords(cents: number, currency = 'RUB'): string | null {
  const words = CURRENCIES[currency];
  if (!words) return null;
  const { major } = splitCents(cents);
  return `${numberInWords(major, words.majorGender)} ${currencyTail(cents, words)}`;
}

/** «120 000,00 (сто двадцать тысяч) рублей 00 копеек» — раздел «Цена договора». */
export function amountFull(cents: number, currency = 'RUB'): string | null {
  const words = CURRENCIES[currency];
  if (!words) return null;
  const { major } = splitCents(cents);
  return `${formatMoney(cents)} (${numberInWords(major, words.majorGender)}) ${currencyTail(cents, words)}`;
}

/**
 * Строка про НДС. Ставка — настройка организации (22 % с 2026 года, 5 или 7 %
 * на УСН, «без НДС»), а не константа: null означает «не облагается». НДС
 * выделяется из суммы, в которую он уже включён.
 *
 * Было: НДС всегда в «руб.» — договор в долларах получал «120 000,00 долларов
 * США, в том числе НДС … руб.» (аудит 16.10.2026). Стало: валюта договора;
 * для валюты без известного сокращения — её код, а не выдуманное слово.
 */
export function vatText(cents: number, rate: number | null, currency = 'RUB'): string | null {
  if (rate === null) return 'НДС не облагается';
  if (!Number.isInteger(rate) || rate < 0 || rate > 100) return null;
  const vat = Math.round((cents * rate) / (100 + rate));
  return `в том числе НДС ${rate}${NBSP}% — ${formatMoney(vat)} ${CURRENCIES[currency]?.short ?? currency}`;
}
