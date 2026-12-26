import { PARTY_VERIFIED_FIELDS, type PartyFieldCheck, type PartyVerification, type PartyVerifiedField } from '@avateam/shared';
import { partyFields, type PartyRaw } from './party-data.js';

const STATUS: Record<string, string> = {
  ACTIVE: 'Действующая', LIQUIDATING: 'Ликвидируется', LIQUIDATED: 'Ликвидирована',
  BANKRUPT: 'Банкротство', REORGANIZING: 'Реорганизуется',
};

const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
/** «ООО "Ромашка"» и «ООО «РОМАШКА»» — одно и то же значение. */
const comparable = (value: string): string =>
  value.toLowerCase().replace(/ё/g, 'е').replace(/[«»"'“”„]/g, '').replace(/\s+/g, ' ').trim();
const day = (value: unknown): string | null =>
  typeof value === 'number' && Number.isFinite(value) ? new Date(value).toISOString().slice(0, 10) : null;

export function verifyParty(current: Record<string, unknown>, found: PartyRaw, checkedAt = new Date().toISOString()): PartyVerification {
  const registry = partyFields(found, checkedAt);
  const d = found.data ?? {};
  const fields: PartyFieldCheck[] = PARTY_VERIFIED_FIELDS.map(([key, label]) => {
    const have = text(current[key]);
    const actual = text(registry[key]);
    const result: PartyFieldCheck['result'] = !actual ? 'absent'
      : !have ? 'filled' : comparable(have) === comparable(actual) ? 'match' : 'differs';
    return { key, label, current: have, registry: actual, result };
  });
  return {
    checkedAt,
    actualAt: day(d.state?.actuality_date),
    status: STATUS[d.state?.status] ?? 'Статус не указан',
    active: d.state?.status === 'ACTIVE',
    registeredAt: day(d.state?.registration_date),
    liquidatedAt: day(d.state?.liquidation_date),
    ceoPost: text(d.management?.post) || null,
    ceoSince: day(d.management?.start_date),
    fields,
  };
}

/**
 * Патч карточки после сверки: пустые поля заполняются, статус и дата проверки
 * обновляются всегда, расхождения — только те, что пользователь выбрал явно.
 */
export function verificationPatch(found: PartyRaw, verification: PartyVerification, apply: readonly PartyVerifiedField[]): Record<string, unknown> {
  const registry = partyFields(found, verification.checkedAt);
  const patch: Record<string, unknown> = {
    party_status: verification.status, dadata_checked_at: verification.checkedAt,
    enrichment_status: 'Сверено с DaData', _dadata: registry._dadata,
  };
  for (const field of verification.fields) {
    if (field.result === 'filled' || (field.result === 'differs' && apply.includes(field.key))) patch[field.key] = field.registry;
  }
  return patch;
}
