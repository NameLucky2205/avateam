/**
 * Подписи и выбор для привязки договоров 1С к сделкам и договорам ERP. Без
 * Vue — проверяется тестами. Даты всегда с годом.
 */
import type { WorkflowHomeCase, WorkflowOnecLink } from '@avateam/shared';
import { shortDate } from './home-view';

export function onecContractName(contract: { number: string; issuedAt: string | null }): string {
  const number = contract.number.trim();
  if (!number) return 'Договор 1С без номера';
  return `Договор 1С № ${number}${contract.issuedAt ? ` от ${shortDate(contract.issuedAt, '')}` : ''}`;
}

/** Дата решения — по местному календарю, а не по UTC: вечернее решение не должно уехать на завтра. */
function localDate(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  return `${String(date.getDate()).padStart(2, '0')}.${String(date.getMonth() + 1).padStart(2, '0')}.${date.getFullYear()}`;
}

export function onecLinkNote(contract: { link: WorkflowOnecLink; linkedBy: string | null; linkedAt: string | null }): string {
  const who = [contract.linkedBy, contract.linkedAt ? localDate(contract.linkedAt) : ''].filter(Boolean).join(' · ');
  if (contract.link === 'manual') return `привязано вручную${who ? ` · ${who}` : ''}`;
  if (contract.link === 'unlinked') return `отвязано вручную${who ? ` · ${who}` : ''}`;
  if (contract.link === 'auto') return 'связано автоматически: совпали номер и ИНН';
  return 'карточки в ERP нет';
}

export interface LinkTarget { id: number; label: string }

/** Сделки и договоры того же клиента: привязать договор 1С к чужому сервер всё равно не даст. */
export function linkTargets(cases: WorkflowHomeCase[], partyId: number | null): LinkTarget[] {
  if (partyId == null) return [];
  return cases.filter(item => item.partyId === partyId)
    .sort((a, b) => Number(a.kind !== 'deal') - Number(b.kind !== 'deal') || b.updatedAt.localeCompare(a.updatedAt))
    .map(item => ({ id: item.id, label: `${item.kind === 'deal' ? 'Сделка' : 'Договор'} #${item.id} · ${item.title}` }));
}
