// Контрагент и банк для типового договора — из ЕГРЮЛ и справочника БИК (DaData).
//
// Интеграция та же, что у карточки контрагента (integrations/dadata.ts): тот же
// ключ, тот же findById/party. Здесь — только взгляд договора: какие реквизиты
// попадут в текст, действует ли организация и что с этим делать (правило —
// partyStatePolicy в shared, одно для формы, HTTP и MCP).

import {
  PARTY_STATE_LABELS, partyStateCode, partyStatePolicy,
  type ContractBankLookup, type ContractPartyLookup,
} from '@avateam/shared';
import { findBankByBic, findPartyRaw } from '../integrations/dadata.js';
import type { PartyRaw } from '../integrations/party-data.js';
import { postTitle, signerSuggestion } from './ru-genitive.js';

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/**
 * Краткое наименование как в договоре: ООО «Ромашка». ЕГРЮЛ пишет прямые
 * кавычки — ООО "РОМАШКА"; в тексте договора и в названии карточки нужны «ёлочки».
 */
export function quoted(name: string): string {
  // Открывающая — в начале или после пробела и скобки, иначе закрывающая. По
  // чередованию нельзя: у вложенных названий («ООО "ТД "РОМАШКА"») реестр
  // ставит одну закрывающую на две открывающие.
  return name.replace(/"/g, (_mark, at: number) => (at === 0 || /[\s(«]/.test(name.charAt(at - 1)) ? '«' : '»'));
}

/**
 * Полное наименование как в преамбуле: ЕГРЮЛ отдаёт «ОБЩЕСТВО С ОГРАНИЧЕННОЙ
 * ОТВЕТСТВЕННОСТЬЮ "РОМАШКА"», в договоре пишут «Общество с ограниченной
 * ответственностью «РОМАШКА»». Меняем регистр только у формы собственности до
 * первой кавычки; само название в кавычках остаётся как в реестре — «исправлять»
 * его регистр нельзя: «РЖД» и «Ржд» — разные написания, а верное одно.
 */
export function legalName(name: string): string {
  const at = name.indexOf('"');
  if (at <= 0) return quoted(name);
  const form = name.slice(0, at).toLowerCase();
  return quoted(form.charAt(0).toUpperCase() + form.slice(1) + name.slice(at));
}

/** Ответ DaData → то, что форма показывает и подставляет в договор. */
export function contractPartyOf(raw: PartyRaw): ContractPartyLookup {
  const d = raw.data ?? {};
  const state = partyStateCode(d.state?.status);
  const policy = partyStatePolicy(state);
  const ceoName = text(d.management?.name) || null;
  const ceoPost = text(d.management?.post) ? postTitle(text(d.management?.post)) : null;
  return {
    shortName: quoted(text(d.name?.short_with_opf) || text(raw.value)),
    fullName: legalName(text(d.name?.full_with_opf) || text(raw.value)),
    inn: text(d.inn), kpp: text(d.kpp), ogrn: text(d.ogrn),
    address: text(d.address?.unrestricted_value) || text(d.address?.value),
    ceoName, ceoPost,
    signerSuggestion: signerSuggestion(ceoPost, ceoName),
    kind: d.type === 'LEGAL' ? 'legal' : d.type === 'INDIVIDUAL' ? 'individual' : null,
    branch: d.branch_type === 'MAIN' ? 'main' : d.branch_type === 'BRANCH' ? 'branch' : null,
    state, stateLabel: state ? PARTY_STATE_LABELS[state] : 'Статус не указан',
    active: state === 'ACTIVE', policy,
  };
}

export interface FoundParty { raw: PartyRaw; party: ContractPartyLookup }

/**
 * Организации по ИНН. Без КПП — головная (так ищет findPartyRaw); с КПП — тот
 * филиал. Пустой список — в ЕГРЮЛ такого ИНН/КПП нет.
 */
export async function lookupParties(inn: string, kpp?: string): Promise<FoundParty[]> {
  const normalizedKpp = kpp?.trim() || undefined;
  return (await findPartyRaw(inn, normalizedKpp))
    .filter((raw) => text(raw.data?.inn) === inn && (!normalizedKpp || text(raw.data?.kpp) === normalizedKpp))
    .map((raw) => ({ raw, party: contractPartyOf(raw) }));
}

/** Банк по БИК; null — в справочнике нет. */
export async function lookupBank(bic: string): Promise<ContractBankLookup | null> {
  const bank = await findBankByBic(bic);
  if (!bank) return null;
  return {
    name: bank.name, bic: bank.bic, correspondentAccount: bank.correspondentAccount, city: bank.city, address: bank.address,
    // Неизвестный статус банка — не «недействующий»: у справочника БИК он бывает пустым.
    active: bank.status == null || bank.status === 'ACTIVE',
  };
}
