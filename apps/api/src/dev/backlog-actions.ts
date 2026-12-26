// Действия экрана «Бэклог» (GitLab #380): порядок очереди, «В архив» и возврат,
// «Вернуть в Разбор». Веху, оценку, серьёзность, компонент и спринт экран меняет
// готовыми операциями записей и спринтов — своих для этого здесь нет.

import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { addComment, assertMayChangeTask, getRecord, setStatusInTransaction, type Viewer } from '../records.js';
import { settleOpenChildren } from '../records-open-children.js';
import { BACKLOG_ARCHIVE_KIND } from './backlog.js';
import { boardColumnsCte, mainPlacesCte } from './backlog-sql.js';
import { assertBoardAccess } from './boards.js';
import { assertCanTriageRecord, httpError, MAX_INTAKE_REASON_LEN } from './intake-common.js';

interface Place { recordId: number; boardId: number; columnId: number; rank: number; isBacklog: boolean }

async function placesOf(db: Db, acc: number, ids: readonly number[]): Promise<Map<number, Place>> {
  const { rows } = await db.query<Record<'recordId' | 'boardId' | 'columnId' | 'rank', number | string> & { isBacklog: boolean }>(
    `WITH place AS MATERIALIZED (${mainPlacesCte('SELECT DISTINCT unnest($2::bigint[])')}),
          col AS (${boardColumnsCte('SELECT board_id FROM place')})
     SELECT p.record_id AS "recordId", p.board_id AS "boardId", p.column_id AS "columnId",
            p.sort_rank::float8 AS rank, (c.is_backlog AND p.kind <> 'sprint') AS "isBacklog"
       FROM place p JOIN col c ON c.id = p.column_id`,
    [acc, [...ids]],
  );
  return new Map(rows.map((r) => [Number(r.recordId), {
    recordId: Number(r.recordId), boardId: Number(r.boardId), columnId: Number(r.columnId), rank: Number(r.rank), isBacklog: r.isBacklog,
  }]));
}

/** Число строго между соседями; null — места нет (ранги равны), нужна перенумерация. */
export function rankBetween(above: number | null, below: number | null): number | null {
  if (above == null && below == null) return 1000;
  if (above == null) return below! - 1;
  if (below == null) return above + 1;
  const mid = (above + below) / 2;
  return mid > above && mid < below ? mid : null;
}

/**
 * Поставить задачу в очереди между соседями. Порядок бэклога — это ранг карточки
 * в колонке её доски (record_locations.sort_rank): второго порядка нет, поэтому
 * колонка «Бэклог» на доске и этот экран всегда согласны. Карточка остаётся на
 * своей доске, даже если соседи стоят на других.
 */
export async function reorderBacklog(
  recordId: number, input: { afterId?: number | null; beforeId?: number | null }, viewer: Viewer,
): Promise<{ ok: true }> {
  const afterId = input.afterId ?? null;
  const beforeId = input.beforeId ?? null;
  if (afterId == null && beforeId == null) throw httpError(400, 'Укажите соседа: afterId или beforeId');
  if (afterId === recordId || beforeId === recordId) throw httpError(400, 'Задача не может стоять рядом с собой');
  if (!(await getRecord(recordId, viewer))) throw httpError(404, 'Задача не найдена');
  await assertMayChangeTask(recordId, viewer.userId);

  const acc = await accountId();
  const ids = [recordId, afterId, beforeId].filter((id): id is number => id != null);
  const before = await placesOf(pool, acc, ids);
  for (const boardId of new Set([...before.values()].map((p) => p.boardId))) await assertBoardAccess(boardId, viewer);

  await tx(async (c) => {
    const own = (await placesOf(c, acc, [recordId])).get(recordId);
    if (!own) throw httpError(409, 'Задача не стоит на доске — порядок ей задать не по чему');
    if (!own.isBacklog) throw httpError(409, 'Задача уже не в бэклоге. Обновите список');
    // Две перестановки сразу не должны перенумеровать колонку друг под другом.
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`backlog-order:${acc}`]);

    const rankNow = async (): Promise<number | null> => {
      const now = await placesOf(c, acc, ids);
      const above = afterId == null ? null : now.get(afterId)?.rank ?? null;
      const below = beforeId == null ? null : now.get(beforeId)?.rank ?? null;
      if (above == null && below == null) throw httpError(409, 'Соседняя задача не стоит на доске. Обновите список');
      return rankBetween(above, below);
    };
    let rank = await rankNow();
    if (rank == null) {
      // Ранги соседей равны: на доску ставят и с нулевым. Перенумеровываем колонки
      // бэклога тех же проектов целиком, сохраняя порядок карточек в каждой.
      await c.query(
        `WITH near AS (SELECT DISTINCT b.project_id FROM boards b WHERE b.account_id = $1 AND b.id = ANY($2::bigint[])),
              col AS (${boardColumnsCte(`SELECT b.id FROM boards b
                 WHERE b.account_id = $1 AND b.kind NOT IN ('milestones', 'sprint')
                   AND b.archived_at IS NULL AND b.closed_at IS NULL
                   AND (b.id = ANY($2::bigint[]) OR b.project_id IN (SELECT project_id FROM near))`)}),
              ordered AS (
                SELECT l.id, row_number() OVER (ORDER BY l.sort_rank, l.record_id) AS n
                  FROM record_locations l JOIN col ON col.id = l.column_id AND col.is_backlog
                 WHERE l.account_id = $1)
         UPDATE record_locations l SET sort_rank = ordered.n FROM ordered WHERE ordered.id = l.id`,
        [acc, [...before.values()].map((p) => p.boardId)],
      );
      rank = await rankNow();
      if (rank == null) throw httpError(409, 'Порядок успел измениться. Обновите список и повторите');
    }
    await c.query(
      'UPDATE record_locations SET sort_rank = $4 WHERE account_id = $1 AND record_id = $2 AND board_id = $3',
      [acc, recordId, own.boardId, rank],
    );
  });
  return { ok: true };
}

/**
 * Убрать задачу в архив. Отдельного архива у задач в ERP нет: у досок архив — это
 * статус «Отменена» с отметкой в ленте, из которой помнят прежний статус. Здесь так
 * же. Задача, её описание, веха и место на доске остаются.
 */
export async function archiveBacklogRecord(
  recordId: number, input: { closeChildren?: boolean; comment?: string }, viewer: Viewer,
): Promise<{ ok: true }> {
  const record = await assertCanTriageRecord(recordId, viewer);
  if (record.objectTypeKey !== 'task') throw httpError(400, 'В архив из бэклога уходят только задачи');
  if (record.statusKey === 'cancelled') throw httpError(409, 'Задача уже в архиве');
  const comment = input.comment?.trim().slice(0, MAX_INTAKE_REASON_LEN) || 'Убрано в архив из бэклога';
  await tx(async (c) => {
    await settleOpenChildren(recordId, 'cancelled', viewer, { closeChildren: input.closeChildren, comment, client: c });
    await setStatusInTransaction(c, recordId, 'cancelled', viewer.userId, { role: viewer.role, comment });
    await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload) VALUES ($1, $2, 'system', NULL, $3::jsonb)`,
      [recordId, viewer.userId, JSON.stringify({ kind: BACKLOG_ARCHIVE_KIND, fromKey: record.statusKey ?? null })],
    );
  });
  return { ok: true };
}

/** Вернуть из архива в бэклог: статус берём тот, что был до архива. */
export async function restoreBacklogRecord(recordId: number, viewer: Viewer): Promise<{ ok: true }> {
  const record = await assertCanTriageRecord(recordId, viewer);
  const mark = (await pool.query<{ fromKey: string | null }>(
    `SELECT payload->>'fromKey' AS "fromKey" FROM record_actions
      WHERE record_id = $1 AND type = 'system' AND payload->>'kind' = $2 ORDER BY id DESC LIMIT 1`,
    [recordId, BACKLOG_ARCHIVE_KIND],
  )).rows[0];
  if (!mark) throw httpError(409, 'Эту задачу не убирали в архив из бэклога');
  if (record.statusKey !== 'cancelled') throw httpError(409, 'Задача уже не в архиве');
  await tx((c) => setStatusInTransaction(c, recordId, mark.fromKey ?? 'new', viewer.userId, {
    role: viewer.role, comment: 'Возвращено из архива в бэклог', skipReturnReason: true,
  }));
  return { ok: true };
}

/**
 * Вернуть задачу в «Разбор»: состояние разбора снова открыто, в очереди её нет.
 * Карточка остаётся на доске, а веха, оценка и остальные поля — у задачи.
 */
export async function returnToIntake(
  recordId: number, input: { comment?: string }, viewer: Viewer,
): Promise<{ ok: true }> {
  const record = await assertCanTriageRecord(recordId, viewer);
  if (record.objectTypeKey !== 'task') throw httpError(400, 'В «Разбор» возвращаются только задачи');
  const acc = await accountId();
  const inSprint = (await pool.query(
    `SELECT 1 FROM dev_sprint_records sr JOIN dev_board_sprints sp ON sp.id = sr.sprint_id
      WHERE sr.account_id = $1 AND sr.record_id = $2 AND sp.state IN ('planned', 'active') LIMIT 1`,
    [acc, recordId],
  )).rowCount;
  if (inSprint) throw httpError(409, 'Задача стоит в спринте. Сначала верните её в бэклог');
  await pool.query(
    `INSERT INTO dev_intake_state (record_id, account_id, state, triaged_by, triaged_at, updated_at)
     VALUES ($1, $2, 'open', $3, now(), now())
     ON CONFLICT (record_id) DO UPDATE
       SET state = 'open', snoozed_until = NULL, wait_author_reply = FALSE,
           triaged_by = EXCLUDED.triaged_by, triaged_at = now(), updated_at = now()`,
    [recordId, acc, viewer.userId],
  );
  const reason = input.comment?.trim().slice(0, MAX_INTAKE_REASON_LEN);
  await addComment(recordId, reason ? `Возвращено из бэклога в разбор: ${reason}` : 'Возвращено из бэклога в разбор', viewer.userId, { viewer });
  return { ok: true };
}
