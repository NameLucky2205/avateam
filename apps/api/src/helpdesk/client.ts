/**
 * Клиент обращения: человек (contact_id) и его организация (counterparty_id).
 *
 * Организация обращения следует за «Работает у» человека (0131): привязали
 * компанию к контакту — его открытые обращения получают её и новый уровень SLA
 * (договор → «Приоритетный»). Привязали компанию в самом обращении, а у
 * человека её не было, — она записывается и человеку: связь одна, места два.
 */
import type pg from 'pg';
import { resolveSla } from '../channels/helpdesk.js';
import { applyTicketDeadline } from './sla.js';

const OPEN_TICKETS = `
  FROM records t
  JOIN object_types tt ON tt.id = t.object_type_id AND tt.key = 'ticket'
  LEFT JOIN statuses ts ON ts.id = t.status_id
 WHERE t.account_id = $1 AND t.contact_id = $2 AND t.deleted_at IS NULL
   AND (t.status_id IS NULL OR ts.active)`;

/** Организация контакта, если это запись справочника контрагентов. */
async function organizationOf(c: pg.PoolClient, acc: number, contactId: number): Promise<number | null> {
  const row = (await c.query(
    `SELECT org.id FROM records p
       JOIN records org ON org.id = p.counterparty_id AND org.deleted_at IS NULL
       JOIN object_types oot ON oot.id = org.object_type_id AND oot.key = 'counterparty'
      WHERE p.id = $1 AND p.account_id = $2`, [contactId, acc])).rows[0] as { id: number } | undefined;
  return row ? Number(row.id) : null;
}

/** Открытые обращения человека: организация и уровень SLA — по его текущей организации. */
export async function syncContactTickets(c: pg.PoolClient, acc: number, contactId: number): Promise<void> {
  const org = await organizationOf(c, acc, contactId);
  const sla = await resolveSla(c, acc, contactId);
  const updated = (await c.query(
    `UPDATE records SET counterparty_id = $3,
            data = data || jsonb_build_object('slaLevel', $4::text, 'needsCompany', $5::boolean)
      WHERE id IN (SELECT t.id ${OPEN_TICKETS}) RETURNING id`,
    [acc, contactId, org, sla.level, sla.needsCompany]
  )).rows as { id: number }[];
  // Новый уровень — новый срок SLA (лимиты уровня, helpdesk/sla.ts).
  for (const t of updated) await applyTicketDeadline(c, acc, Number(t.id));
}

/**
 * В обращении указали организацию. Человеку без организации она записывается
 * (иначе следующее обращение снова пришло бы «без юрлица»), затем его
 * открытые обращения выравниваются по ней.
 */
export async function afterTicketCounterparty(c: pg.PoolClient, acc: number, ticketId: number): Promise<void> {
  const row = (await c.query(
    `SELECT t.contact_id AS "contactId", t.counterparty_id AS "orgId" FROM records t
      JOIN object_types tt ON tt.id = t.object_type_id AND tt.key = 'ticket'
     WHERE t.id = $1 AND t.account_id = $2`, [ticketId, acc])).rows[0] as
    { contactId: number | null; orgId: number | null } | undefined;
  if (!row?.contactId || row.orgId == null) return;
  await c.query(
    `UPDATE records p SET counterparty_id = $3
      WHERE p.id = $1 AND p.account_id = $2 AND p.counterparty_id IS NULL
        AND EXISTS (SELECT 1 FROM records org JOIN object_types oot ON oot.id = org.object_type_id
                     WHERE org.id = $3 AND oot.key = 'counterparty')`,
    [row.contactId, acc, row.orgId]
  );
  await syncContactTickets(c, acc, Number(row.contactId));
}
