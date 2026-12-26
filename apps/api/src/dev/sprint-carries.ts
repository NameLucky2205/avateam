// Счёт переносов задачи из спринта в спринт (GitLab #405).

import { pool } from '../db.js';

/**
 * Сколько закрытых спринтов прошло, а задача так и не сделана. Считается из хранимого
 * состава: встроенные спринты — по снимку итога, доски-спринты прежнего образца — по
 * карточке, которая осталась на закрытой доске вне колонки «Готово».
 */
export async function readCarries(acc: number, recordIds: readonly number[]): Promise<Map<number, number>> {
  if (recordIds.length === 0) return new Map();
  const { rows } = await pool.query<{ id: number | string; n: number }>(
    `SELECT id, count(*)::int AS n FROM (
       SELECT sr.record_id AS id FROM dev_sprint_records sr
         JOIN dev_board_sprints sp ON sp.id = sr.sprint_id AND sp.account_id = $1 AND sp.state = 'closed'
        WHERE sr.account_id = $1 AND sr.record_id = ANY($2::bigint[])
          AND NOT COALESCE(sp.summary->'completedRecordIds' @> to_jsonb(sr.record_id), FALSE)
       UNION ALL
       SELECT l.record_id FROM record_locations l
         JOIN boards b ON b.id = l.board_id AND b.account_id = $1 AND b.kind = 'sprint' AND b.closed_at IS NOT NULL
         JOIN board_results br ON br.board_id = b.id AND br.account_id = $1
         JOIN board_columns bc ON bc.id = l.column_id AND bc.stage IS DISTINCT FROM 'done'
        WHERE l.account_id = $1 AND l.record_id = ANY($2::bigint[])
     ) missed GROUP BY id`,
    [acc, [...recordIds]],
  );
  return new Map(rows.map((r) => [Number(r.id), Number(r.n)]));
}
