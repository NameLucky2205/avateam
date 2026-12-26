import { i18n, t, type Locale } from './i18n/core.js';

/** Сверка реквизитов контрагента с ЕГРЮЛ/ЕГРИП через DaData. */
export const PARTY_VERIFIED_FIELDS = [
  ['legal_name', i18n('Полное наименование')], ['kpp', i18n('КПП')], ['ogrn', i18n('ОГРН / ОГРНИП')],
  ['legal_address', i18n('Юридический адрес')], ['ceo', i18n('Руководитель')],
] as const;
export type PartyVerifiedField = typeof PARTY_VERIFIED_FIELDS[number][0];

export function partyVerifiedFieldLabel(key: PartyVerifiedField, locale?: Locale): string {
  const entry = PARTY_VERIFIED_FIELDS.find(([k]) => k === key);
  return entry ? t(entry[1], undefined, locale) : key;
}

export interface PartyFieldCheck {
  key: PartyVerifiedField; label: string;
  /** Что сейчас в карточке; пусто — поле не заполнено. */
  current: string;
  /** Что в реестре; пусто — реестр значения не даёт. */
  registry: string;
  result: 'match' | 'differs' | 'filled' | 'absent';
}

export interface PartyVerification {
  checkedAt: string;
  /** Дата, на которую актуальны данные реестра. */
  actualAt: string | null;
  status: string;
  active: boolean;
  registeredAt: string | null;
  liquidatedAt: string | null;
  ceoPost: string | null;
  ceoSince: string | null;
  fields: PartyFieldCheck[];
}
