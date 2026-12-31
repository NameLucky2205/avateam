/**
 * Формат реквизитов контрагента: ИНН, КПП, ОГРН, банковские и телефон.
 *
 * Было (жучок №118): форма «Создать контрагента» принимала ИНН «12345», КПП «1»
 * и телефон «abc» — сервер проверял только тип значения (строка), и в блоке
 * реквизитов сделки так и стояло «ИНН 12345, КПП 1, abc». Сверка с DaData и
 * сопоставление документов 1С по такому ИНН потом молча ничего не находят.
 *
 * Одна проверка на сервер и форму: сервер — защита, форма — подсказка до
 * отправки. Сообщения по-русски и говорят, что исправить.
 */

import { t } from './i18n/core.js';
import { stripPhoneExtension } from './phone.js';

/** Контрольная сумма ИНН (10 цифр — организация, 12 — ИП и физлицо). */
export function isValidInn(value: string): boolean {
  if (!/^(\d{10}|\d{12})$/.test(value) || /^0+$/.test(value)) return false;
  const n = [...value].map(Number);
  const digit = (weights: number[]): number => weights.reduce((s, w, i) => s + w * n[i]!, 0) % 11 % 10;
  return n.length === 10
    ? digit([2, 4, 10, 3, 5, 9, 4, 6, 8]) === n[9]
    : digit([7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === n[10] && digit([3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === n[11];
}

/** Контрольная цифра ОГРН (13 цифр, остаток от 11) и ОГРНИП (15 цифр, остаток от 13). */
export function isValidOgrn(value: string): boolean {
  if (!/^(\d{13}|\d{15})$/.test(value)) return false;
  const modulus = value.length === 13 ? 11 : 13;
  let rest = 0;
  for (const ch of value.slice(0, -1)) rest = (rest * 10 + Number(ch)) % modulus;
  return rest % 10 === Number(value.at(-1));
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Похоже ли значение на адрес почты: то же правило у сервера и у формы. */
export function isEmail(value: string): boolean {
  return EMAIL_RE.test(value.trim());
}

/** Добавочный номер пишут словами или знаком: «доб. 123», «вн. 45», «ext 7», «x123», «#123». */
const PHONE_EXTENSION =
  /(^|[^A-Za-zА-Яа-яЁё])(?:(?:доб(?:авочный)?|доп(?:олнительный)?|вн(?:утр(?:енний)?)?|ext(?:ension)?)\.?|x\.?(?=[\s:=#.(-]*\d))(?=$|[^A-Za-zА-Яа-яЁё])/giu;
const PHONE_MIN_DIGITS = 5;

/**
 * Телефон: цифры и знаки записи номера, можно несколько через запятую и
 * добавочный словами или через x / #. Буквы — значит в поле не номер («abc», «звонить Ивану»).
 */
export function phoneError(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  const rest = value.replace(PHONE_EXTENSION, '$1');
  if (/\p{L}/u.test(rest)) return t('Телефон: только цифры, пробелы, скобки, «+» и «-»');
  const mainDigits = value.split(/[,;/\n]/).map(stripPhoneExtension).join('').replace(/\D/g, '');
  if (mainDigits.length < PHONE_MIN_DIGITS) return t('Телефон: слишком мало цифр — укажите номер полностью');
  return null;
}

const SWIFT_RE = /^[A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?$/;
const isIban = (v: string): boolean => /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(v.replace(/\s/g, ''));

type RequisiteCheck = (value: string) => string | null;

const REQUISITE_CHECKS: Readonly<Record<string, RequisiteCheck>> = {
  inn: (v) => {
    if (!/^(\d{10}|\d{12})$/.test(v)) return t('ИНН — 10 цифр у организации или 12 у ИП, без пробелов и букв');
    return isValidInn(v) ? null : t('ИНН {value} не проходит проверку контрольной суммы — проверьте цифры', { value: v });
  },
  // Пятый и шестой знаки КПП с 2014 года бывают латинскими буквами.
  kpp: (v) => (/^\d{4}[\dA-Z]{2}\d{3}$/.test(v) ? null : t('КПП — 9 знаков: цифры, в 5-й и 6-й позиции допустимы латинские буквы')),
  ogrn: (v) => {
    if (!/^(\d{13}|\d{15})$/.test(v)) return t('ОГРН — 13 цифр, ОГРНИП — 15 цифр');
    return isValidOgrn(v) ? null : t('ОГРН {value} не проходит проверку контрольной цифры — проверьте цифры', { value: v });
  },
  // Иностранный банк: SWIFT вместо БИК и IBAN вместо счёта — тоже допустимы.
  bank_bik: (v) => (/^\d{9}$/.test(v) || SWIFT_RE.test(v) ? null : t('БИК — 9 цифр (у иностранного банка — SWIFT)')),
  bank_account: (v) => (/^\d{20}$/.test(v) || isIban(v) ? null : t('Расчётный счёт — 20 цифр (у иностранного банка — IBAN)')),
  bank_corr: (v) => (/^\d{20}$/.test(v) || isIban(v) ? null : t('Корр. счёт — 20 цифр (у иностранного банка — IBAN)')),
};

/** Ключи data, формат которых проверяется как реквизит. */
export const REQUISITE_KEYS: readonly string[] = Object.keys(REQUISITE_CHECKS);

/**
 * Ошибка формата реквизита или null. Пустое значение — не ошибка (очистка
 * поля допустима), ключ не из реквизитов — тоже null.
 */
export function requisiteError(key: string, raw: unknown): string | null {
  const check = REQUISITE_CHECKS[key];
  if (!check || raw == null) return null;
  if (typeof raw !== 'string') return t('Реквизит должен быть строкой');
  const value = raw.trim();
  return value ? check(value) : null;
}
