// «Разбор»: отклонить с причиной из перечня, вернуть отклонённую, проверить права на
// остальные задачи прогона (#381).

import { rejectReasonByKey, rejectReasonKeySchema, rejectReasonText, REJECT_REASONS, splitRejectReason, type RejectReason, type RejectReasonKey } from '@avateam/shared';
import { z } from 'zod';
import { pool, tx } from '../db.js';
import { assertMayHandleTicket } from '../helpdesk/rights.js';
import { closeGitLabIssueForRecord, reopenGitLabIssueForRecord, type CloseGitLabIssueResult } from '../integrations/gitlab-issue.js';
import { accountId } from '../metamodel.js';
import { notify } from '../notifications.js';
import { addComment, assertMayChangeTask, setStatusInTransaction, updateRecordWithoutResult, type Viewer } from '../records.js';
import { settleOpenChildren } from '../records-open-children.js';
import { assertCanTriageRecord, httpError, MAX_INTAKE_REASON_LEN } from './intake-common.js';
import type { TaskResolution } from './task-resolution.js';

const MAX_NOTE_LEN = MAX_INTAKE_REASON_LEN - Math.max(...REJECT_REASONS.map((r) => r.label.length)) - 2;

const rejectSchema = z.object({
  /** Причина из перечня. */
  reasonKey: rejectReasonKeySchema.optional(),
  /** Пояснение по желанию. */
  note: z.string().trim().max(MAX_NOTE_LEN, `Пояснение длиннее ${MAX_NOTE_LEN} символов`).optional(),
  /** Прежний вид запроса — вкладка, открытая до выкладки: «Уже сделано: пояснение». */
  reason: z.string().trim().max(MAX_INTAKE_REASON_LEN, `Причина отклонения длиннее ${MAX_INTAKE_REASON_LEN} символов`).optional(),
  /** Итог выводится из причины; поле принимается от прежних вкладок и ни на что не влияет. */
  resolution: z.unknown().optional(),
  /** false — не закрывать связанную задачу GitLab; без поля — закрывать. */
  closeGitlab: z.boolean().optional(),
  /** false — автору не сообщать; без поля — сообщать. */
  notifyAuthor: z.boolean().optional(),
}).strict();

export interface RejectIntakeInput {
  reasonKey?: RejectReasonKey;
  note?: string;
  reason?: string;
  closeGitlab?: boolean;
  notifyAuthor?: boolean;
}

function parseReject(raw: unknown): { reason: RejectReason; text: string; closeGitlab: boolean; notifyAuthor: boolean } {
  const input = rejectSchema.parse(raw ?? {});
  const old = splitRejectReason(input.reason);
  // Своя причина словами не годится: её не посчитать по агентам.
  const reason = rejectReasonByKey(input.reasonKey) ?? old.reason
    ?? rejectReasonByKey(rejectReasonKeySchema.parse(undefined))!;
  return {
    reason,
    text: rejectReasonText(reason, input.reasonKey ? input.note : old.note),
    closeGitlab: input.closeGitlab !== false,
    notifyAuthor: input.notifyAuthor !== false,
  };
}

interface IntakeAuthor { id: number | null; title: string }

/** Автор, которому есть смысл писать. Служебная учётка GitLab — не человек и не агент. */
async function authorToNotify(recordId: number, acc: number): Promise<IntakeAuthor> {
  const row = (await pool.query<{ title: string; authorId: number | null; login: string | null }>(
    `SELECT r.title, r.author_id AS "authorId", u.login
       FROM records r LEFT JOIN users u ON u.id = r.author_id AND u.account_id = r.account_id
      WHERE r.id = $1 AND r.account_id = $2`,
    [recordId, acc],
  )).rows[0];
  const id = row?.authorId != null && row.login !== 'gitlab-bot' ? Number(row.authorId) : null;
  return { id, title: row?.title ?? '' };
}

export interface IntakeRejectDeps {
  closeGitLabIssue?: (recordId: number, reason: string) => Promise<CloseGitLabIssueResult>;
  reopenGitLabIssue?: (recordId: number) => Promise<CloseGitLabIssueResult>;
}

/**
 * Отклонить задачу: статус «Отменена», причина в истории, строка в «Отклонённых».
 * Видимость и право проверяются раньше полей запроса: чужая задача — 404, а не разбор ввода.
 */
export async function rejectIntakeRecord(
  recordId: number, raw: RejectIntakeInput, viewer: Viewer, deps: IntakeRejectDeps = {},
): Promise<{
  ok: true; recordId: number; state: 'rejected'; resolution: TaskResolution; reasonKey: RejectReasonKey; reason: string;
  statusTo: string | null; authorNotified: boolean; gitlabSync: CloseGitLabIssueResult;
}> {
  const record = await assertCanTriageRecord(recordId, viewer);
  await assertMayHandleTicket(recordId, { userId: viewer.userId, role: viewer.role });
  const { reason, text, closeGitlab, notifyAuthor } = parseReject(raw);
  const acc = await accountId();
  const author = await authorToNotify(recordId, acc);
  // Автору — одно уведомление, с причиной; при снятой отметке — ни одного. Обычные
  // «статус изменён» и «новый комментарий» ему в обоих случаях не идут.
  const quietUserIds = author.id != null ? [author.id] : [];
  const authorNotified = notifyAuthor && author.id != null && author.id !== viewer.userId;
  const statusTo = record.statusKey !== 'cancelled' ? 'cancelled' : null;

  // Одной транзакцией: отказ на открытых подзадачах не оставляет задачу наполовину отклонённой.
  await tx(async (c) => {
    const done = await c.query(
      `INSERT INTO dev_intake_state AS dis (
         record_id, account_id, state, snoozed_until, wait_author_reply,
         reject_reason, reject_code, gitlab_closed, resolution, triaged_by, triaged_at, updated_at
       )
       VALUES ($1, $2, 'rejected', NULL, FALSE, $3, $4, NULL, $5, $6, now(), now())
       ON CONFLICT (record_id) DO UPDATE
         SET state = 'rejected', snoozed_until = NULL, wait_author_reply = FALSE,
             reject_reason = EXCLUDED.reject_reason, reject_code = EXCLUDED.reject_code, gitlab_closed = NULL,
             resolution = EXCLUDED.resolution, triaged_by = EXCLUDED.triaged_by, triaged_at = now(), updated_at = now()
       WHERE dis.state <> 'rejected'`,
      [recordId, acc, text, reason.key, reason.resolution, viewer.userId],
    );
    // Второй дежурный успел раньше: его причину молча не затираем.
    if (!done.rowCount) throw httpError(409, 'Задачу уже отклонили — обновите список');
    if (statusTo) {
      await settleOpenChildren(recordId, statusTo, viewer, { client: c });
      await setStatusInTransaction(c, recordId, statusTo, viewer.userId, { role: viewer.role, resolution: reason.resolution, quietUserIds });
    }
    if (authorNotified) {
      await notify(acc, author.id!, 'status', `Вашу задачу отклонили: «${author.title}» — ${text}`, recordId, c);
    }
  });
  await updateRecordWithoutResult(recordId, { data: { resolution: reason.resolution, rejectReason: text } }, viewer.userId);
  await addComment(recordId, `Отклонено. Причина — ${text}`, viewer.userId, { viewer, quietUserIds });

  const gitlabSync = closeGitlab
    ? await (deps.closeGitLabIssue ?? closeGitLabIssueForRecord)(recordId, text)
    : { synced: false, note: 'Задача в GitLab оставлена открытой' };
  await pool.query(
    `UPDATE dev_intake_state SET gitlab_closed = $3 WHERE record_id = $1 AND account_id = $2 AND state = 'rejected'`,
    [recordId, acc, gitlabSync.synced],
  );

  return {
    ok: true, recordId, state: 'rejected', resolution: reason.resolution, reasonKey: reason.key, reason: text,
    statusTo, authorNotified, gitlabSync,
  };
}

/**
 * Вернуть отклонённую задачу в «Разбор». Статус — тот, что был до отклонения: его помнит
 * лента. Причина остаётся в истории задачи; в GitLab задача открывается, если закрыл её ERP.
 */
export async function restoreIntakeRecord(
  recordId: number, viewer: Viewer, deps: IntakeRejectDeps = {},
): Promise<{ ok: true; recordId: number; state: 'open'; statusTo: string | null; authorNotified: boolean; gitlabSync: CloseGitLabIssueResult | null }> {
  const record = await assertCanTriageRecord(recordId, viewer);
  await assertMayHandleTicket(recordId, { userId: viewer.userId, role: viewer.role });
  const acc = await accountId();
  const author = await authorToNotify(recordId, acc);
  const quietUserIds = author.id != null ? [author.id] : [];
  const authorNotified = author.id != null && author.id !== viewer.userId;

  const before = (await pool.query<{ key: string | null }>(
    `SELECT prev.key
       FROM record_actions a
       JOIN records r ON r.id = a.record_id
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses prev ON prev.status_set_id = ot.status_set_id AND prev.key = a.payload->>'fromKey' AND prev.active
      WHERE a.record_id = $1 AND a.type = 'status_change' AND a.payload->>'toKey' = 'cancelled'
      ORDER BY a.id DESC LIMIT 1`,
    [recordId],
  )).rows[0];
  // Задачу могли уже открыть из карточки или из GitLab — тогда статус не трогаем.
  const statusTo = record.statusKey === 'cancelled' ? before?.key ?? 'new' : null;

  const was = await tx(async (c) => {
    const row = (await c.query<{ reason: string | null; gitlabClosed: boolean | null }>(
      `SELECT reject_reason AS reason, gitlab_closed AS "gitlabClosed" FROM dev_intake_state
        WHERE record_id = $1 AND account_id = $2 AND state = 'rejected' FOR UPDATE`,
      [recordId, acc],
    )).rows[0];
    if (!row) throw httpError(409, 'Задача уже не в «Отклонённых» — обновите список');
    await c.query(
      `UPDATE dev_intake_state
          SET state = 'open', reject_reason = NULL, reject_code = NULL, gitlab_closed = NULL, resolution = NULL,
              triaged_by = $3, triaged_at = now(), updated_at = now()
        WHERE record_id = $1 AND account_id = $2`,
      [recordId, acc, viewer.userId],
    );
    await c.query(`UPDATE records SET data = data - 'rejectReason' WHERE id = $1 AND account_id = $2`, [recordId, acc]);
    const comment = `Возвращено в разбор. Было отклонено: ${row.reason ?? 'причина не записана'}`;
    if (statusTo) {
      await setStatusInTransaction(c, recordId, statusTo, viewer.userId, {
        role: viewer.role, comment, quietUserIds, skipReturnReason: true,
      });
    }
    if (authorNotified) {
      await notify(acc, author.id!, 'status', `Вашу задачу вернули в разбор: «${author.title}»`, recordId, c);
    }
    return { ...row, comment };
  });
  if (!statusTo) await addComment(recordId, was.comment, viewer.userId, { viewer, quietUserIds });

  const gitlabSync = was.gitlabClosed
    ? await (deps.reopenGitLabIssue ?? reopenGitLabIssueForRecord)(recordId)
    : null;
  return { ok: true, recordId, state: 'open', statusTo, authorNotified, gitlabSync };
}

const CHECKS_AT_ONCE = 5;

/**
 * Какие из задач прогона человек вправе отклонить. Недоступная и чужая задачи просто не
 * попадают в ответ: есть ли она вообще, ответ не выдаёт.
 */
export async function rejectableIntakeIds(ids: readonly number[], viewer: Viewer): Promise<number[]> {
  const unique = [...new Set(ids)];
  const allowed: number[] = [];
  for (let i = 0; i < unique.length; i += CHECKS_AT_ONCE) {
    const part = unique.slice(i, i + CHECKS_AT_ONCE);
    const verdicts = await Promise.all(part.map(async (id) => {
      try {
        await assertMayChangeTask(id, viewer.userId, { requireExisting: true });
        return true;
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (status === 403 || status === 404) return false;
        throw e;
      }
    }));
    part.forEach((id, n) => { if (verdicts[n]) allowed.push(id); });
  }
  return allowed;
}
