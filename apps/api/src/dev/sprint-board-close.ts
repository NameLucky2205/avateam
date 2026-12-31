// Решения по задачам при закрытии доски-спринта прежнего вида (GitLab #428).
// Правила те же, что у спринта внутри доски (sprint-close.ts); отличие одно — сама доска
// закрывается, поэтому «в бэклог» ставит задачу на рабочую доску проекта.

import type pg from 'pg';
import { setStatusInTransaction, type Viewer } from '../records.js';
import { boardColumnsCte } from './backlog-sql.js';
import type { SprintTaskDecision, SprintTaskDecisionInput } from './board-sprints-types.js';
import { assertMayDrop, changeableIds, dropFromSprint, resolveDecisions, returnToQueue } from './sprint-close.js';

export interface BoardCloseDecisions {
  /** Кого переносить на следующую доску. */
  carryIds: Set<number>;
  /** Исполнить «в бэклог» и «не делаем» — в транзакции закрытия. */
  apply: (c: pg.PoolClient) => Promise<void>;
}

export async function prepareBoardClose(
  board: { id: number; name: string; projectId: number | null }, acc: number,
  unfinishedIds: readonly number[], input: readonly SprintTaskDecisionInput[], hasTarget: boolean, viewer: Viewer,
): Promise<BoardCloseDecisions> {
  const decisions = resolveDecisions(unfinishedIds, input, hasTarget ? 'next_sprint' : 'backlog');
  await assertMayDrop(decisions, viewer);
  const changeable = await changeableIds(decisions, viewer);
  const idsOf = (to: SprintTaskDecision['to']): number[] => decisions.filter((d) => d.to === to).map((d) => d.recordId);
  const agreed = new Set(input.filter((d) => d.closeChildren).map((d) => d.recordId));
  return {
    carryIds: new Set(idsOf('sprint')),
    apply: async (c) => {
      // Записи раньше доски — тот же порядок, что у переноса карточки: иначе двое запрут друг друга.
      await c.query('SELECT id FROM records WHERE account_id = $1 AND id = ANY($2::bigint[]) ORDER BY id FOR UPDATE',
        [acc, decisions.map((d) => d.recordId)]);
      const open = await c.query('SELECT id FROM boards WHERE id = $1 AND account_id = $2 AND closed_at IS NULL FOR UPDATE', [board.id, acc]);
      if (!open.rowCount) throw Object.assign(new Error('Спринт уже закрыт'), { status: 400 });
      for (const d of decisions) if (d.to === 'drop') await dropFromSprint(c, d, board.name, agreed.has(d.recordId), viewer);
      await toProjectQueue(c, acc, board, idsOf('backlog'), changeable, viewer);
    },
  };
}

/**
 * Вернуть задачи в «Бэклог» проекта. Там видны задачи из колонки бэклога рабочей доски, а начатая
 * задача, оставшаяся только на закрытой доске, не видна нигде. Доска — та, где задача уже стоит,
 * иначе первая рабочая доска проекта. Место на закрытой доске остаётся: по нему считаются переносы.
 */
async function toProjectQueue(
  c: pg.PoolClient, acc: number, board: { id: number; name: string; projectId: number | null },
  ids: readonly number[], changeable: ReadonlySet<number>, viewer: Viewer,
): Promise<void> {
  if (ids.length === 0) return;
  const { rows } = await c.query<{ recordId: string; boardId: string; columnId: string; statusKey: string | null; rank: number }>(
    `WITH work AS (SELECT id, position FROM boards
                    WHERE account_id = $1 AND project_id = $2::bigint AND id <> $3
                      AND kind NOT IN ('milestones', 'sprint') AND archived_at IS NULL AND closed_at IS NULL),
          col AS (${boardColumnsCte('SELECT id FROM work')}),
          queue AS (SELECT DISTINCT ON (bc.board_id) bc.board_id, bc.id, bc.status_key, w.position
                      FROM col JOIN board_columns bc ON bc.id = col.id JOIN work w ON w.id = bc.board_id
                     WHERE col.is_backlog ORDER BY bc.board_id, bc.position, bc.id)
     SELECT ids.record_id AS "recordId", q.board_id AS "boardId", q.id AS "columnId", q.status_key AS "statusKey",
            (COALESCE((SELECT min(x.sort_rank) FROM record_locations x WHERE x.column_id = q.id), 0) - $5 + ids.n - 1)::float8 AS rank
       FROM unnest($4::bigint[]) WITH ORDINALITY ids(record_id, n)
      CROSS JOIN LATERAL (
        SELECT queue.* FROM queue
          LEFT JOIN record_locations l ON l.board_id = queue.board_id AND l.record_id = ids.record_id AND l.account_id = $1
         ORDER BY (l.id IS NOT NULL) DESC, l.is_primary DESC NULLS LAST, queue.position, queue.board_id LIMIT 1
      ) q
      ORDER BY ids.n`,
    [acc, board.projectId, board.id, [...ids], ids.length],
  );
  const placed = new Set(rows.map((r) => Number(r.recordId)));
  // Нет проекта или рабочей доски в нём: статус по колонке бэклога самой доски — неначатую задачу «Бэклог» покажет и без доски.
  await returnToQueue(c, acc, board.id, ids.filter((id) => !placed.has(id) && changeable.has(id)), board.name, viewer);

  const comment = `Возвращено в бэклог при закрытии спринта «${board.name}»`;
  for (const r of rows) {
    const recordId = Number(r.recordId);
    // Снять признак главного места раньше, чем поставить: «одно главное на запись» держит уникальный индекс.
    await c.query('UPDATE record_locations SET is_primary = false WHERE account_id = $1 AND record_id = $2 AND is_primary', [acc, recordId]);
    await c.query(
      `INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank, is_primary)
       VALUES ($1, $2, $3, $4, $5, true)
       ON CONFLICT (record_id, board_id)
       DO UPDATE SET column_id = EXCLUDED.column_id, sort_rank = EXCLUDED.sort_rank, is_primary = true`,
      [acc, recordId, r.boardId, r.columnId, r.rank],
    );
    await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload) VALUES ($1, $2, 'system', NULL, $3::jsonb)`,
      [recordId, viewer.userId, JSON.stringify({ kind: 'column_move', boardId: Number(r.boardId), columnId: Number(r.columnId) })],
    );
    if (r.statusKey && changeable.has(recordId)) {
      await setStatusInTransaction(c, recordId, r.statusKey, viewer.userId, {
        role: viewer.role, comment, skipReturnReason: true,
      });
    }
  }
}
