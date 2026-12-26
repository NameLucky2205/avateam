/**
 * «Следующий шаг» по письму (GitLab #177, миграция 0281): задача с исполнителем
 * и сроком, заведённая из письма, и отметка «ждёт» у переписки, пока она открыта.
 */
import { pool, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { readScopeOf } from '../dev/project-access.js';
import { recordReadScopeSql, type Viewer } from '../records.js';

export interface MailNextStep {
  messageId: number;
  recordId: number;
  title: string;
  dueAt: string | null;
  assigneeName: string | null;
}

/** Сколько писем можно спросить разом: список отдаёт до ста переписок. */
export const NEXT_STEP_LOOKUP_MAX = 2000;

export async function rememberNextStep(db: Db, acc: number, messageId: number, recordId: number, userId: number): Promise<void> {
  await db.query(
    `INSERT INTO mail_next_steps (account_id, message_id, record_id, created_by)
     VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [acc, messageId, recordId, userId],
  );
}

/**
 * Открытые «следующие шаги» по письмам своего ящика. Закрытая, удалённая или
 * невидимая смотрящему задача отметку не даёт. По письму — ближайшая по сроку.
 */
export async function openNextSteps(viewer: Viewer, messageIds: readonly number[]): Promise<MailNextStep[]> {
  if (!messageIds.length) return [];
  const params: unknown[] = [await accountId(), viewer.userId, [...messageIds].slice(0, NEXT_STEP_LOOKUP_MAX)];
  const scope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
  const rows = (await pool.query(
    `SELECT DISTINCT ON (s.message_id) s.message_id AS "messageId", r.id AS "recordId", r.title, r.due_at AS "dueAt",
            (SELECT COALESCE(NULLIF(btrim(COALESCE(u.name,'') || ' ' || COALESCE(u.surname,'')), ''), u.login)
               FROM record_assignees ra JOIN users u ON u.id=ra.user_id
              WHERE ra.record_id=r.id AND ra.role='assignee' ORDER BY ra.user_id LIMIT 1) AS "assigneeName"
       FROM mail_next_steps s
       JOIN email_messages m ON m.id=s.message_id AND m.account_id=s.account_id
       JOIN email_mailboxes box ON box.id=m.mailbox_id AND box.account_id=m.account_id AND box.user_id=$2
       JOIN records r ON r.id=s.record_id AND r.account_id=s.account_id AND r.deleted_at IS NULL
       LEFT JOIN statuses st ON st.id=r.status_id
      WHERE s.account_id=$1 AND s.message_id = ANY($3::bigint[]) AND COALESCE(st.active, true) ${scope}
      ORDER BY s.message_id, r.due_at NULLS LAST, r.id`, params,
  )).rows;
  return rows.map((r): MailNextStep => ({
    messageId: Number(r.messageId), recordId: Number(r.recordId), title: String(r.title ?? ''),
    dueAt: r.dueAt ? new Date(r.dueAt).toISOString() : null, assigneeName: r.assigneeName ?? null,
  }));
}
