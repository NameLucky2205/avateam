// Закрытие спринта с решением по каждой задаче (GitLab #405). Переносы считает sprint-carries.ts.
//
// Отдельной таблицы нет: состав закрытого спринта остаётся в dev_sprint_records,
// а решения лежат в снимке итога (dev_board_sprints.summary).

import type pg from 'pg';
import { sprintDropReasonByKey, type SprintDropReasonKey } from '@avateam/shared';
import { settleOpenChildren } from '../records-open-children.js';
import { setStatusInTransaction, type Viewer } from '../records.js';
import { BACKLOG_ARCHIVE_KIND } from './backlog.js';
import { boardColumnsCte } from './backlog-sql.js';
import type { SprintCarryTo, SprintTaskDecision, SprintTaskDecisionInput } from './board-sprints-types.js';
import { assertCanTriageRecord, httpError } from './intake-common.js';

/**
 * Что станет с каждой незаконченной задачей. Решение о задаче, которую за это время
 * доделали или убрали из спринта, отбрасывается; о которой не сказали — идёт по carryTo.
 */
export function resolveDecisions(
  incompleteIds: readonly number[], input: readonly SprintTaskDecisionInput[] | undefined, carryTo: SprintCarryTo,
): SprintTaskDecision[] {
  const byId = new Map<number, SprintTaskDecisionInput>();
  for (const d of input ?? []) {
    if (byId.has(d.recordId)) throw httpError(400, 'По одной задаче пришло два решения');
    byId.set(d.recordId, d);
  }
  return incompleteIds.map((recordId) => {
    const d = byId.get(recordId);
    const to = d?.to ?? (carryTo === 'backlog' ? 'backlog' : 'sprint');
    if (to === 'sprint' && carryTo === 'backlog') throw httpError(400, 'Выберите спринт, куда перенести задачи');
    if (to !== 'drop') return { recordId, to };
    const reason = sprintDropReasonByKey(d?.reason);
    if (!reason) throw httpError(400, 'Укажите, почему задачу не делаем');
    const note = d?.note?.trim();
    return { recordId, to, reason: reason.key, ...(note ? { note } : {}) };
  });
}

export const dropReasonText = (key: SprintDropReasonKey, note?: string): string => {
  const label = sprintDropReasonByKey(key)?.label ?? 'Другое';
  return note ? `${label}: ${note}` : label;
};

/** Права на задачи, которые закрытие меняет, — до транзакции: чужой отказ ничего не запирает. */
export async function assertMayDrop(input: readonly SprintTaskDecisionInput[] | undefined, viewer: Viewer): Promise<void> {
  for (const d of input ?? []) if (d.to === 'drop') await assertCanTriageRecord(d.recordId, viewer);
}

/** Кого из задач смотрящий вправе менять: остальным колонку при уходе в бэклог не трогаем. */
export async function changeableIds(input: readonly SprintTaskDecisionInput[] | undefined, viewer: Viewer): Promise<Set<number>> {
  const ids = new Set<number>();
  for (const d of input ?? []) {
    if (d.to !== 'backlog') continue;
    try {
      await assertCanTriageRecord(d.recordId, viewer);
      ids.add(d.recordId);
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status !== 403 && status !== 404) throw e;
    }
  }
  return ids;
}

/**
 * «Не делаем» — тот же архив, что у «Бэклога»: статус «Отменена» и отметка, по которой
 * задачу находят в архиве и возвращают с прежним статусом.
 */
export async function dropFromSprint(
  c: pg.PoolClient, d: SprintTaskDecision, sprintName: string, closeChildren: boolean, viewer: Viewer,
): Promise<void> {
  const row = (await c.query<{ statusKey: string | null; typeKey: string }>(
    `SELECT s.key AS "statusKey", ot.key AS "typeKey" FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.id = $1`, [d.recordId],
  )).rows[0];
  if (row?.typeKey !== 'task') throw httpError(400, 'В архив уходят только задачи');
  const reason = d.reason ?? 'other';
  const comment = `Не делаем — ${dropReasonText(reason, d.note)}. Решено при закрытии спринта «${sprintName}»`;
  await settleOpenChildren(d.recordId, 'cancelled', viewer, { closeChildren, comment, client: c });
  await setStatusInTransaction(c, d.recordId, 'cancelled', viewer.userId, {
    role: viewer.role, comment, resolution: sprintDropReasonByKey(reason)?.resolution,
  });
  await c.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload) VALUES ($1, $2, 'system', NULL, $3::jsonb)`,
    [d.recordId, viewer.userId, JSON.stringify({ kind: BACKLOG_ARCHIVE_KIND, fromKey: row.statusKey })],
  );
}

/**
 * Вернуть задачи в очередь: карточка встаёт наверх колонки бэклога доски. Без этого задача из
 * «В работе» выпала бы из спринта, но и в «Бэклоге» не появилась: там только эта колонка.
 */
export async function returnToQueue(
  c: pg.PoolClient, acc: number, boardId: number, ids: readonly number[], sprintName: string, viewer: Viewer,
): Promise<void> {
  if (ids.length === 0) return;
  const { rows } = await c.query<{ recordId: string; columnId: string; statusKey: string | null; isPrimary: boolean; moved: boolean }>(
    `WITH col AS (${boardColumnsCte('SELECT $2::bigint')}),
          target AS (SELECT bc.id, bc.status_key FROM col JOIN board_columns bc ON bc.id = col.id
                      WHERE col.is_backlog ORDER BY bc.position, bc.id LIMIT 1),
          top AS (SELECT COALESCE(min(x.sort_rank), 0) AS rank FROM record_locations x JOIN target t ON t.id = x.column_id),
          was AS (SELECT l.id, l.column_id IN (SELECT id FROM col WHERE is_backlog) AS stays, ids.n
                    FROM unnest($3::bigint[]) WITH ORDINALITY ids(record_id, n)
                    JOIN record_locations l ON l.account_id = $1 AND l.board_id = $2 AND l.record_id = ids.record_id)
     UPDATE record_locations l
        SET column_id = CASE WHEN was.stays THEN l.column_id ELSE t.id END,
            sort_rank = top.rank - (SELECT count(*) FROM was) - 1 + was.n
       FROM was, target t, top WHERE l.id = was.id
      RETURNING l.record_id AS "recordId", t.id AS "columnId", t.status_key AS "statusKey",
                l.is_primary AS "isPrimary", NOT was.stays AS moved`,
    [acc, boardId, [...ids]],
  );
  const comment = `Возвращено в бэклог при закрытии спринта «${sprintName}»`;
  for (const r of rows) {
    if (!r.moved) continue;
    const recordId = Number(r.recordId);
    await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload) VALUES ($1, $2, 'system', NULL, $3::jsonb)`,
      [recordId, viewer.userId, JSON.stringify({ kind: 'column_move', boardId, columnId: Number(r.columnId) })],
    );
    if (r.isPrimary && r.statusKey) {
      await setStatusInTransaction(c, recordId, r.statusKey, viewer.userId, {
        role: viewer.role, comment, skipReturnReason: true,
      });
    }
  }
}
