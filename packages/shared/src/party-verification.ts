/** Сверка реквизитов контрагента с ЕГРЮЛ/ЕГРИП через DaData. */
export const PARTY_VERIFIED_FIELDS = [
  ['legal_name', 'Полное наименование'], ['kpp', 'КПП'], ['ogrn', 'ОГРН / ОГРНИП'],
  ['legal_address', 'Юридический адрес'], ['ceo', 'Руководитель'],
] as const;
export type PartyVerifiedField = typeof PARTY_VERIFIED_FIELDS[number][0];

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
