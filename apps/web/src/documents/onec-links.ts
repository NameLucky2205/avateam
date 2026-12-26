/**
 * Подписи и выбор для привязки договоров 1С к сделкам и договорам ERP. Без
 * Vue — проверяется тестами. Даты всегда с годом.
 */
import type { WorkflowHomeCase, WorkflowOnecLink } from '@avateam/shared';
import { shortDate } from './home-view';
import { t } from '@/i18n';

export function onecContractName(contract: { number: string; issuedAt: string | null }): string {
  const number = contract.number.trim();
  if (!number) return t('Договор 1С без номера');
  return contract.issuedAt
    ? t('Договор 1С № {v0} от {v1}', { v0: number, v1: shortDate(contract.issuedAt, '') })
    : t('Договор 1С № {v0}', { v0: number });
}

/** Дата решения — по местному календарю, а не по UTC: вечернее решение не должно уехать на завтра. */
function localDate(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  return `${String(date.getDate()).padStart(2, '0')}.${String(date.getMonth() + 1).padStart(2, '0')}.${date.getFullYear()}`;
}

export function onecLinkNote(contract: { link: WorkflowOnecLink; linkedBy: string | null; linkedAt: string | null }): string {
  const who = [contract.linkedBy, contract.linkedAt ? localDate(contract.linkedAt) : ''].filter(Boolean).join(' · ');
  if (contract.link === 'manual') return who ? `${t('привязано вручную')} · ${who}` : t('привязано вручную');
  if (contract.link === 'unlinked') return who ? `${t('отвязано вручную')} · ${who}` : t('отвязано вручную');
  if (contract.link === 'auto') return t('связано автоматически: совпали номер и ИНН');
  return t('карточки в ERP нет');
}

export interface LinkTarget { id: number; label: string }

/** Сделки и договоры того же клиента: привязать договор 1С к чужому сервер всё равно не даст. */
export function linkTargets(cases: WorkflowHomeCase[], partyId: number | null): LinkTarget[] {
  if (partyId == null) return [];
  return cases.filter(item => item.partyId === partyId)
    .sort((a, b) => Number(a.kind !== 'deal') - Number(b.kind !== 'deal') || b.updatedAt.localeCompare(a.updatedAt))
    .map(item => ({ id: item.id, label: `${item.kind === 'deal' ? t('Сделка') : t('Договор')} #${item.id} · ${item.title}` }));
}
