// Данные экрана «Спринт», которых нет в карточках доски: скорость команды и
// возвраты (GitLab #391). Запросов всегда одинаковое число, на карточку — ни одного.

import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import type { Viewer } from '../records.js';
import { recordReadScopeSql } from '../records.js';
import { readVelocity, type BacklogVelocity } from './backlog.js';
import { assertBoardAccess } from './boards.js';
import { readScopeOf } from './project-access.js';
import { readCarries } from './sprint-carries.js';

export interface SprintFacts {
  /** Скорость — тот же расчёт, что в «Бэклоге»; null — закрытых спринтов с очками ещё нет. */
  velocity: BacklogVelocity | null;
  /** Сколько раз задачу возвращали: с проверки на шаг раньше или из закрытых. Только те, кого возвращали. */
  returns: Array<{ recordId: number; count: number }>;
  /** Сколько закрытых спринтов задача прошла несделанной (GitLab #405). Только те, у кого такие были. */
  carries: Array<{ recordId: number; count: number }>;
}

/**
 * Переход статуса — возврат: с проверки на шаг раньше или из закрытых. f — прежний статус, t — новый.
 * Правило одно на экран «Спринт» и на «Отчёты» (GitLab #396).
 */
export const RETURN_TRANSITION_SQL =
  "(t.active IS NOT FALSE AND (f.active IS FALSE OR (f.key = 'review' AND t.position < f.position)))";

async function readReturns(acc: number, boardId: number, viewer: Viewer): Promise<SprintFacts['returns']> {
  const params: unknown[] = [acc, boardId];
  const readScope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
  const { rows } = await pool.query<{ recordId: number | string; count: number }>(
    `WITH cards AS MATERIALIZED (
       SELECT r.id, ot.status_set_id FROM record_locations l
         JOIN records r ON r.id = l.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
         JOIN object_types ot ON ot.id = r.object_type_id
        WHERE l.account_id = $1 AND l.board_id = $2 ${readScope}
     )
     SELECT c.id AS "recordId", count(*)::int AS count
       FROM cards c
       JOIN record_actions a ON a.record_id = c.id AND a.type = 'status_change'
       JOIN statuses f ON f.status_set_id = c.status_set_id AND f.key = a.payload->>'fromKey'
       JOIN statuses t ON t.status_set_id = c.status_set_id AND t.key = a.payload->>'toKey'
      WHERE ${RETURN_TRANSITION_SQL}
      GROUP BY c.id ORDER BY c.id`,
    params,
  );
  return rows.map((r) => ({ recordId: Number(r.recordId), count: Number(r.count) }));
}

async function readBoardCarries(acc: number, boardId: number, viewer: Viewer): Promise<SprintFacts['carries']> {
  const params: unknown[] = [acc, boardId];
  const readScope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
  const { rows } = await pool.query<{ id: number | string }>(
    `SELECT r.id FROM record_locations l
       JOIN records r ON r.id = l.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
      WHERE l.account_id = $1 AND l.board_id = $2 ${readScope} ORDER BY r.id`,
    params,
  );
  const counts = await readCarries(acc, rows.map((r) => Number(r.id)));
  return [...counts].map(([recordId, count]) => ({ recordId, count })).sort((a, b) => a.recordId - b.recordId);
}

export async function readSprintFacts(boardId: number, viewer: Viewer): Promise<SprintFacts> {
  await assertBoardAccess(boardId, viewer);
  const acc = await accountId();
  const project = (await pool.query<{ id: number | string | null }>(
    'SELECT project_id AS id FROM boards WHERE id = $1 AND account_id = $2', [boardId, acc],
  )).rows[0]?.id;
  const [velocity, returns, carries] = await Promise.all([
    // Скорость складывается по проекту; внешним участникам её не показывает и «Бэклог».
    project == null || !viewer.isStaff ? null : readVelocity(acc, Number(project), viewer),
    readReturns(acc, boardId, viewer),
    readBoardCarries(acc, boardId, viewer),
  ]);
  return { velocity, returns, carries };
}
