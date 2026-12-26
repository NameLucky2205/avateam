import { bypassQuery, runWithAccount, tx } from '../db.js';
import { notifyMany } from '../notifications.js';
import { log } from '../logger.js';
import { assigneeIdsOf, lineOperators, OPERATOR_SQL } from './operators.js';
import { supervisorIds } from './escalation.js';
import { getRoutingSettings } from './routing.js';

const lg = log('sla-attention');
interface Candidate { id: number; account_id: number }

export function slaAttentionKinds(state: {
  deadline: string; warningAt: string | null; warningFor: string | null; escalatedFor: string | null; assigned: boolean;
}, now: Date): { warning: boolean; assignedEscalation: boolean } {
  const due = Date.parse(state.deadline);
  const same = (value: string | null): boolean => value != null && Date.parse(value) === due;
  return {
    warning: due > now.getTime() && state.warningAt != null && Date.parse(state.warningAt) <= now.getTime() && !same(state.warningFor),
    assignedEscalation: due <= now.getTime() && state.assigned && !same(state.escalatedFor),
  };
}

async function attentionOne(candidate: Candidate): Promise<boolean> {
  const acc = Number(candidate.account_id);
  return tx(async (db) => {
    const row = (await db.query(`SELECT r.title,r.sla_deadline_at AS deadline,r.sla_warning_at AS "warningAt",
      r.sla_warning_for AS "warningFor",r.sla_assigned_escalated_for AS "escalatedFor",r.helpdesk_responsible_id AS "responsibleId"
      FROM records r JOIN object_types ot ON ot.id=r.object_type_id LEFT JOIN statuses s ON s.id=r.status_id
      WHERE r.id=$1 AND r.account_id=$2 AND ot.key='ticket' AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
        AND COALESCE(s.active,false) AND NOT(r.data ? '_planfixId') AND r.sla_deadline_at IS NOT NULL AND r.sla_paused_at IS NULL FOR UPDATE OF r`,
    [candidate.id, acc])).rows[0];
    if (!row) return false;
    const assignees = await assigneeIdsOf(db, candidate.id);
    const kinds = slaAttentionKinds({ ...row, assigned: assignees.length > 0 }, new Date());
    if (!kinds.warning && !kinds.assignedEscalation) return false;
    const responsible = row.responsibleId == null ? [] : (await db.query(
      `SELECT u.id FROM users u WHERE u.account_id=$1 AND u.id=$2 AND ${OPERATOR_SQL}`, [acc, row.responsibleId],
    )).rows.map((user: { id: number }) => Number(user.id));
    let recipients: number[];
    let text: string;
    let kind: string;
    if (kinds.warning) {
      if (!(await getRoutingSettings(db, acc)).warningMinutes) {
        await db.query('UPDATE records SET sla_warning_for=sla_deadline_at WHERE id=$1', [candidate.id]);
        return false;
      }
      recipients = [...new Set([...(assignees.length ? assignees : await lineOperators(db, acc, candidate.id)), ...responsible])];
      text = `Приближается срок SLA обращения №${candidate.id}: «${row.title}»`;
      kind = 'sla_warning';
      await db.query('UPDATE records SET sla_warning_for=sla_deadline_at WHERE id=$1', [candidate.id]);
    } else {
      const supervisors = responsible.length ? responsible : await supervisorIds(db, acc);
      recipients = supervisors.length ? supervisors : await lineOperators(db, acc, candidate.id);
      text = `Обращение №${candidate.id} назначено, но срок SLA прошёл: «${row.title}»`;
      kind = 'sla_assigned_escalation';
      await db.query('UPDATE records SET sla_assigned_escalated_for=sla_deadline_at WHERE id=$1', [candidate.id]);
    }
    if (!recipients.length) throw new Error('У обращения нет получателей предупреждения или эскалации SLA');
    await notifyMany(acc, recipients, 'sla', text, candidate.id, db);
    await db.query(`INSERT INTO record_actions(record_id,author_id,type,text,payload) VALUES($1,NULL,'system',$2,$3::jsonb)`,
      [candidate.id, kinds.warning ? 'предупредил о приближении срока SLA' : 'эскалировал просроченное назначенное обращение',
        JSON.stringify({ kind, deadline: row.deadline, userIds: recipients })]);
    return true;
  });
}

/** Bypass только для опроса; каждая запись повторно проверяется под своим tenant и блокировкой. */
export async function slaAttentionTick(): Promise<number> {
  const rows = (await bypassQuery(`SELECT r.id,r.account_id FROM records r
    JOIN object_types ot ON ot.id=r.object_type_id LEFT JOIN statuses s ON s.id=r.status_id
    WHERE ot.key='ticket' AND COALESCE(s.active,false) AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
      AND r.sla_paused_at IS NULL AND NOT(r.data ? '_planfixId') AND (
        (r.sla_warning_at<=now() AND r.sla_deadline_at>now() AND r.sla_warning_for IS DISTINCT FROM r.sla_deadline_at)
        OR(r.sla_deadline_at<=now() AND r.sla_assigned_escalated_for IS DISTINCT FROM r.sla_deadline_at
          AND EXISTS(SELECT 1 FROM record_assignees a WHERE a.record_id=r.id AND a.role='assignee')))
    ORDER BY r.sla_deadline_at,r.id LIMIT 100`)).rows as Candidate[];
  let sent = 0;
  for (const row of rows) {
    try { if (await runWithAccount(Number(row.account_id), () => attentionOne(row))) sent += 1; }
    catch (err) { lg.error({ err, recordId: row.id }, 'предупреждение SLA не отправлено'); }
  }
  return sent;
}
