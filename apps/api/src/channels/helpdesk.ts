// Логика службы поддержки поверх омниканального приёма: уровень SLA обращения
// и требование привязать юрлицо.
//
// Уровень SLA (по наличию и типу договора):
//   • есть договор у контакта/его юрлица → «Приоритетный»;
//   • есть юрлицо, но договора нет       → «Стандартный»;
//   • нет юрлица и договора              → «Базовый» + флаг needsCompany
//     (поддержка обязана прикрепить юрлицо).
// Точные пороги времени задаются в статусах типа «Обращение» (time_limit_minutes).

import type pg from 'pg';
import { zonedParts } from '@avateam/shared';
import { accountTimezone } from '../metamodel.js';
import { contractDates } from '../crm/lifecycle.js';

export interface TicketTypeRef { id: number; statusSetId: number | null; isTicket: boolean; }

/** Тип для обращений: «Обращение» (ticket) если заведён, иначе fallback «Задача». */
export async function resolveTicketType(client: pg.PoolClient, acc: number): Promise<TicketTypeRef> {
  const ticket = (await client.query(
    `SELECT id, status_set_id AS "statusSetId" FROM object_types WHERE account_id=$1 AND key='ticket' LIMIT 1`,
    [acc],
  )).rows[0] as { id: number; statusSetId: number | null } | undefined;
  if (ticket) return { id: ticket.id, statusSetId: ticket.statusSetId, isTicket: true };

  const task = (await client.query(
    `SELECT id, status_set_id AS "statusSetId" FROM object_types WHERE account_id=$1 AND key='task' AND base='task' LIMIT 1`,
    [acc],
  )).rows[0] as { id: number; statusSetId: number | null } | undefined;
  if (!task) throw Object.assign(new Error('Нет типа для обращений'), { status: 500 });
  return { id: task.id, statusSetId: task.statusSetId, isTicket: false };
}

/** Юрлицо контакта (data.companyId), если привязано. */
async function contactCompanyId(client: pg.PoolClient, acc: number, contactId: number): Promise<number | null> {
  const row = (await client.query(
    `SELECT COALESCE(counterparty_id::text,data->>'companyId') AS cid FROM records WHERE id=$1 AND account_id=$2`,
    [contactId, acc],
  )).rows[0] as { cid: string | null } | undefined;
  const n = row?.cid ? Number(row.cid) : NaN;
  return Number.isInteger(n) ? n : null;
}

const NDA_RE = /(?:^|[^\p{L}\p{N}])(?:nda|нда)(?:$|[^\p{L}\p{N}])|неразглашен/iu;

/** Является ли карточка договора соглашением о неразглашении (NDA): NDA не даёт «Приоритетный» SLA. */
export function isNdaContract(title: string | null | undefined, data: Record<string, unknown> | null | undefined): boolean {
  const candidates = [
    title,
    typeof data?.kind === 'string' ? data.kind : null,
    typeof data?.contractKind === 'string' ? data.contractKind : null,
    typeof data?.type === 'string' ? data.type : null,
  ];
  return candidates.some((v) => typeof v === 'string' && NDA_RE.test(v));
}

/** Есть ли у контакта/его юрлица договор (для уровня SLA). contactId null — только по юрлицу. */
async function hasContract(client: pg.PoolClient, acc: number, contactId: number | null, companyId: number | null): Promise<boolean> {
  // Активность этапа включает черновики. Поддержку дают только подписанные
  // или действующие коммерческие договоры в пределах срока (исключая NDA),
  // независимо от автоматики CRM.
  const { rows } = await client.query<{ title: string | null; data: Record<string, unknown>; due_at: Date | null; start_at: Date | null }>(
    `SELECT r.title, r.data, r.due_at, r.start_at FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id AND ot.key='contract'
       JOIN statuses s ON s.id = r.status_id AND s.key IN ('active', 'signed')
      WHERE r.account_id=$1 AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM contract_register cr
           WHERE cr.account_id = r.account_id AND cr.record_id = r.id AND cr.kind = 'nda'
        )
        AND (r.counterparty_id=$2 OR ($3::bigint IS NOT NULL AND
             (r.counterparty_id=$3 OR r.data->>'companyId' = $3::text)))`,
    [acc, contactId, companyId],
  );
  if (!rows.length) return false;
  const zone = await accountTimezone();
  const day = zonedParts(new Date(), zone);
  const today = `${day.year}-${String(day.month).padStart(2, '0')}-${String(day.day).padStart(2, '0')}`;
  return rows.some(row => {
    if (isNdaContract(row.title, row.data)) return false;
    const { start, end } = contractDates(row.data, row.due_at, row.start_at, zone);
    return (!start || start <= today) && (!end || today <= end);
  });
}

export interface SlaResolution { level: 'Приоритетный' | 'Стандартный' | 'Базовый'; needsCompany: boolean; }

/** Уровень SLA и требование юрлица для обращения контакта. */
export async function resolveSla(client: pg.PoolClient, acc: number, contactId: number): Promise<SlaResolution> {
  const companyId = await contactCompanyId(client, acc, contactId);
  const contract = await hasContract(client, acc, contactId, companyId);
  if (companyId == null) return { level: contract ? 'Приоритетный' : 'Базовый', needsCompany: true };
  return { level: contract ? 'Приоритетный' : 'Стандартный', needsCompany: false };
}

/**
 * Уровень SLA обращения по организации, без человека: обращения из Planfix,
 * привязанные к клиенту по коду (helpdesk/legacy-links.ts), контакта часто не
 * имеют. Организация есть — юрлицо не требуется.
 */
export async function resolveSlaForCompany(client: pg.PoolClient, acc: number, companyId: number): Promise<SlaResolution> {
  const contract = await hasContract(client, acc, null, companyId);
  return { level: contract ? 'Приоритетный' : 'Стандартный', needsCompany: false };
}
