import { zonedParts, zonedTimeToInstant } from '@avateam/shared';
import { pool } from '../db.js';
import { accountId, accountTimezone } from '../metamodel.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { hiddenProjectRecordIds } from './project-access.js';
import { assertBoardAccess } from './boards.js';
import { buildCumulativeFlow, type FlowEvent, type FlowLocation } from './cumulative-flow-rules.js';

export async function cumulativeFlow(boardId: number, viewer: Viewer, days = 30): Promise<unknown> {
  await assertBoardAccess(boardId, viewer);
  const acc = await accountId();
  const timeZone = await accountTimezone();
  const now = new Date();
  const today = zonedParts(now, timeZone);
  const dates = Array.from({ length: days }, (_, i) => {
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day - days + 1 + i));
    return day.toISOString().slice(0, 10);
  });
  const first = dates[0]!.split('-').map(Number);
  const start = zonedTimeToInstant(timeZone, first[0]!, first[1]!, first[2]!).toISOString();
  const params: unknown[] = [boardId, acc, start];
  const hiddenIds = await hiddenProjectRecordIds(viewer.userId);
  const scope = recordReadScopeSql(viewer, params, { hiddenIds });
  const events = (await pool.query(
    `WITH events AS MATERIALIZED (
       SELECT a.id,r.id AS "recordId",a.created_at AS at,
         CASE WHEN a.payload->>'kind'='board_remove' THEN NULL ELSE COALESCE(c.stage,'unknown') END AS stage
       FROM record_actions a JOIN records r ON r.id=a.record_id AND r.account_id=$2 AND r.deleted_at IS NULL
       LEFT JOIN board_columns c ON c.id::text=a.payload->>'columnId' AND c.board_id=$1
       WHERE a.payload->>'boardId'=$1::text AND a.payload->>'kind' IN('column_move','board_remove') ${scope}
     ), prior AS(SELECT DISTINCT ON("recordId") * FROM events WHERE at<$3 ORDER BY "recordId",at DESC,id DESC)
     SELECT * FROM prior UNION ALL SELECT * FROM events WHERE at>=$3 ORDER BY at,id`, params,
  )).rows as FlowEvent[];
  const locationParams: unknown[] = [boardId, acc];
  const locationScope = recordReadScopeSql(viewer, locationParams, { hiddenIds });
  const locations = (await pool.query(`SELECT r.id AS "recordId",c.stage,l.added_at AS "addedAt"
    FROM record_locations l JOIN records r ON r.id=l.record_id AND r.account_id=$2 AND r.deleted_at IS NULL
    JOIN board_columns c ON c.id=l.column_id WHERE l.board_id=$1 AND l.account_id=$2 ${locationScope}`, locationParams,
  )).rows as FlowLocation[];
  return { timeZone, points: buildCumulativeFlow(events, locations, dates, timeZone, now) };
}
