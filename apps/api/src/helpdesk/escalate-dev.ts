/**
 * Эскалация обращения в разработку (отдельная задача в dev_intake_state + связь)
 * и перевод обращения между 1-й и 2-й линиями поддержки (records.data.support_line).
 */
import { z } from 'zod';
import type { Role } from '../auth/sessions.js';
import { tx } from '../db.js';
import { computeSeveritySlaDeadline, normalizeSlaSeverity, resolveOrgSlaTimeZone } from '../dev/severity-sla.js';
import { emit } from '../events.js';
import { log } from '../logger.js';
import { accountId, accountTimezone } from '../metamodel.js';
import { recordVisibleTo, setStatusInTransaction, type Viewer } from '../records.js';
import { teamForNewRecord } from '../teams.js';

const lg = log('helpdesk-escalate');

const fail = (status: number, message: string, extra?: Record<string, unknown>): Error =>
  Object.assign(new Error(message), { status, ...extra });

export const escalateToDevSchema = z.object({
  projectId: z.number().int().positive().safe().nullable().optional(),
  title: z.string().trim().max(500).optional(),
  severity: z.enum(['p0', 'p1', 'p2', 'p3']).optional(),
  summary: z.string().trim().max(4000).optional(),
  pauseTicketSla: z.boolean().optional(),
  force: z.boolean().optional(),
});
export type EscalateToDevInput = z.infer<typeof escalateToDevSchema>;

export const supportLineSchema = z.object({
  line: z.enum(['l1', 'l2']),
  note: z.string().trim().max(2000).optional(),
});
export type SupportLineInput = z.infer<typeof supportLineSchema>;

export interface HelpdeskActor {
  userId: number;
  role: Role;
}

export interface EscalateToDevResult {
  taskId: number;
  linkId: number;
  ticketStatusKey: string | null;
}

export interface SupportLineResult {
  ok: true;
  supportLine: 'l1' | 'l2';
}

interface LockedTicketRow {
  id: number;
  title: string;
  projectId: number | null;
  teamId: number | null;
  counterpartyId: number | null;
  contactId: number | null;
  typeKey: string;
  statusSetId: number | null;
  statusKey: string | null;
  supportLine: string;
}

interface TaskTypeRow {
  id: number;
  initialStatusId: number | null;
  initialTimeLimit: number | null;
}

/**
 * Атомарно создать отдельную задачу разработки из обращения, положить её в
 * «Разработка → Разбор» (dev_intake_state), связать через record_links,
 * оставить системные записи в обеих лентах и (по умолчанию) поставить SLA
 * обращения на паузу переводом в статус «waiting».
 */
export async function escalateTicketToDev(
  ticketId: number,
  actor: HelpdeskActor,
  input: EscalateToDevInput,
  viewer?: Viewer,
): Promise<EscalateToDevResult> {
  const acc = await accountId();
  if (input.projectId != null && viewer && !(await recordVisibleTo(input.projectId, viewer))) {
    throw fail(404, 'Проект не найден');
  }

  const severity = input.severity ?? 'p2';
  const slaSeverity = normalizeSlaSeverity(severity);
  let slaDeadlineIso: string | null = null;
  if (slaSeverity) {
    const slaTz = resolveOrgSlaTimeZone(await accountTimezone());
    const computed = computeSeveritySlaDeadline(slaSeverity, new Date(), slaTz);
    if (computed) slaDeadlineIso = computed.toISOString();
  }

  return tx(async (c) => {
    const ticket = (await c.query<LockedTicketRow>(
      `SELECT r.id, r.title, r.project_id AS "projectId", r.team_id AS "teamId",
              r.counterparty_id AS "counterpartyId", r.contact_id AS "contactId",
              ot.key AS "typeKey", ot.status_set_id AS "statusSetId",
              s.key AS "statusKey", COALESCE(r.data->>'support_line', 'l1') AS "supportLine"
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE r.id = $1 AND r.account_id = $2 AND r.deleted_at IS NULL
        FOR UPDATE OF r`,
      [ticketId, acc],
    )).rows[0];
    if (!ticket) throw fail(404, 'Обращение не найдено');
    if (ticket.typeKey !== 'ticket') throw fail(400, 'Передать в разработку можно только обращение');

    if (!input.force) {
      const existing = (await c.query<{ id: number }>(
        `SELECT r.id
           FROM records r
          WHERE r.account_id = $2 AND r.deleted_at IS NULL AND r.data->>'sourceTicketId' = $1::text
          LIMIT 1`,
        [ticketId, acc],
      )).rows[0];
      if (existing) {
        const existingId = Number(existing.id);
        throw fail(409, `Обращение уже передано в разработку: задача #${existingId}`, {
          code: 'already_escalated',
          taskId: existingId,
        });
      }
    }

    const targetProjectId = input.projectId !== undefined ? input.projectId : ticket.projectId;
    if (targetProjectId != null) {
      const proj = await c.query(
        `SELECT 1 FROM records r JOIN object_types ot ON ot.id = r.object_type_id
          WHERE r.id = $1 AND r.account_id = $2 AND r.deleted_at IS NULL AND ot.key = 'project'`,
        [targetProjectId, acc],
      );
      if (!proj.rowCount) throw fail(400, `Проект не найден: ${targetProjectId}`);
    }

    const taskOt = (await c.query<TaskTypeRow>(
      `SELECT ot.id,
              (SELECT s.id FROM statuses s
                WHERE s.status_set_id = ot.status_set_id AND s.is_initial
                ORDER BY s.position, s.id LIMIT 1) AS "initialStatusId",
              (SELECT s.time_limit_minutes FROM statuses s
                WHERE s.status_set_id = ot.status_set_id AND s.is_initial
                ORDER BY s.position, s.id LIMIT 1) AS "initialTimeLimit"
         FROM object_types ot
        WHERE ot.account_id = $1 AND ot.key = 'task'
        LIMIT 1`,
      [acc],
    )).rows[0];
    if (!taskOt) throw fail(500, 'Тип «Задача» не найден');

    const teamId = ticket.teamId ?? (await teamForNewRecord(actor.userId));
    const taskTitle = input.title?.trim() || ticket.title?.trim() || `Обращение #${ticketId}`;
    const summary = input.summary?.trim() || '';

    const taskData: Record<string, unknown> = {
      _dev: true,
      severity,
      sourceTicketId: ticketId,
      ...(slaSeverity && slaDeadlineIso ? { slaSeverity, slaDeadlineAt: slaDeadlineIso } : {}),
    };

    const taskRow = (await c.query<{ id: number }>(
      `INSERT INTO records
         (account_id, object_type_id, title, status_id, project_id, counterparty_id, contact_id,
          author_id, team_id, data, due_at, sla_deadline_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11,
               CASE WHEN $12::int IS NULL THEN NULL ELSE now() + make_interval(mins => $12::int) END)
       RETURNING id`,
      [
        acc, taskOt.id, taskTitle, taskOt.initialStatusId,
        targetProjectId ?? null, ticket.counterpartyId, ticket.contactId,
        actor.userId, teamId, JSON.stringify(taskData), slaDeadlineIso, taskOt.initialTimeLimit,
      ],
    )).rows[0]!;
    const taskId = Number(taskRow.id);

    await c.query(
      `INSERT INTO dev_intake_state (account_id, record_id, state)
       VALUES ($1, $2, 'open')`,
      [acc, taskId],
    );

    const linkRow = (await c.query<{ id: number }>(
      `INSERT INTO record_links (from_id, to_id, kind)
       VALUES ($1, $2, 'rel')
       RETURNING id`,
      [ticketId, taskId],
    )).rows[0]!;
    const linkId = Number(linkRow.id);

    const ticketNote = summary
      ? `Передано в разработку → задача #${taskId}\n${summary}`
      : `Передано в разработку → задача #${taskId}`;
    await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload, is_hidden)
       VALUES ($1, $2, 'system', $3, $4::jsonb, true)`,
      [
        ticketId,
        actor.userId,
        ticketNote,
        JSON.stringify({ kind: 'escalate_dev', taskId, severity, ...(summary ? { summary } : {}) }),
      ],
    );

    const taskNote = summary
      ? `Создано из обращения #${ticketId}\n\n${summary}`
      : `Создано из обращения #${ticketId}`;
    await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload)
       VALUES ($1, $2, 'system', $3, $4::jsonb)`,
      [
        taskId,
        actor.userId,
        taskNote,
        JSON.stringify({ kind: 'escalated_from_ticket', ticketId, severity }),
      ],
    );

    await emit(c, {
      accountId: acc,
      aggregateType: 'record',
      aggregateId: taskId,
      type: 'record.created',
      payload: { objectTypeKey: 'task', sourceTicketId: ticketId },
      actorId: actor.userId,
    });

    const pauseTicketSla = input.pauseTicketSla ?? true;
    let ticketStatusKey: string | null = ticket.statusKey;
    if (pauseTicketSla && ticket.statusSetId != null && ticket.statusKey !== 'waiting') {
      const hasWaiting = await c.query(
        `SELECT 1 FROM statuses WHERE status_set_id = $1 AND key = 'waiting' LIMIT 1`,
        [ticket.statusSetId],
      );
      if (hasWaiting.rowCount) {
        await c.query('SAVEPOINT helpdesk_escalate_wait');
        try {
          await setStatusInTransaction(c, ticketId, 'waiting', actor.userId, { role: actor.role });
          await c.query('RELEASE SAVEPOINT helpdesk_escalate_wait');
          ticketStatusKey = 'waiting';
        } catch (err) {
          await c.query('ROLLBACK TO SAVEPOINT helpdesk_escalate_wait');
          await c.query('RELEASE SAVEPOINT helpdesk_escalate_wait');
          lg.warn({ err, ticketId, taskId }, 'ticket escalated but not moved to waiting');
        }
      }
    }

    return { taskId, linkId, ticketStatusKey };
  });
}

/**
 * Перевести обращение на 1-ю или 2-ю линию поддержки (records.data.support_line)
 * и зафиксировать внутреннюю аудит-запись в ленте обращения.
 */
export async function transferSupportLine(
  ticketId: number,
  actor: HelpdeskActor,
  input: SupportLineInput,
): Promise<SupportLineResult> {
  const acc = await accountId();
  return tx(async (c) => {
    const ticket = (await c.query<{ typeKey: string; supportLine: string }>(
      `SELECT ot.key AS "typeKey", COALESCE(r.data->>'support_line', 'l1') AS "supportLine"
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id
        WHERE r.id = $1 AND r.account_id = $2 AND r.deleted_at IS NULL
        FOR UPDATE OF r`,
      [ticketId, acc],
    )).rows[0];
    if (!ticket) throw fail(404, 'Обращение не найдено');
    if (ticket.typeKey !== 'ticket') throw fail(400, 'Переводить между линиями поддержки можно только обращение');

    await c.query(
      `UPDATE records
          SET data = jsonb_set(COALESCE(data, '{}'::jsonb), '{support_line}', to_jsonb($1::text), true),
              updated_at = now()
        WHERE id = $2 AND account_id = $3`,
      [input.line, ticketId, acc],
    );

    const baseText = input.line === 'l2'
      ? 'Передано на 2-ю линию поддержки'
      : 'Возвращено на 1-ю линию поддержки';
    const note = input.note?.trim() || '';
    const text = note ? `${baseText}\n${note}` : baseText;

    await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload, is_hidden)
       VALUES ($1, $2, 'system', $3, $4::jsonb, true)`,
      [
        ticketId,
        actor.userId,
        text,
        JSON.stringify({ kind: 'support_line', from: ticket.supportLine, to: input.line, ...(note ? { note } : {}) }),
      ],
    );

    return { ok: true, supportLine: input.line };
  });
}
