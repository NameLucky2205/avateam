import { randomUUID } from 'node:crypto';
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { hiddenProjectRecordIds, notHiddenSql } from './project-access.js';
import {
  planColumnReconciliation,
  type ReconcileColumn,
  type ReconcileRecord,
} from './status-reconcile-rules.js';

export interface BoardMovePreviewItem {
  recordId: number;
  title: string;
  statusKey: string;
  fromColumnId: number;
  fromColumnName: string;
  toColumnId: number;
  toColumnName: string;
}

export interface BoardMoveBatchEntry {
  boardId: number;
  boardName: string;
  moves: BoardMovePreviewItem[];
}

export interface BoardMoveBatchReport {
  boards: BoardMoveBatchEntry[];
  totalBoards: number;
  totalMoves: number;
  dryRun: boolean;
}

export interface EnableMoveOnStatusInput {
  boardIds?: number[];
  dryRun?: boolean;
}

interface TargetBoardRow {
  id: number;
  name: string;
}

async function loadTargetBoards(
  db: Db,
  acc: number,
  hiddenIds: readonly number[],
  boardIds: readonly number[] | undefined,
  lockRows: boolean,
): Promise<TargetBoardRow[]> {
  const params: unknown[] = [acc];
  let where = 'b.account_id = $1 AND b.archived_at IS NULL AND b.closed_at IS NULL AND b.move_on_status = FALSE';
  where += ` AND ${notHiddenSql('b.project_id', hiddenIds, params)}`;
  if (boardIds !== undefined) {
    params.push(boardIds);
    where += ` AND b.id = ANY($${params.length}::bigint[])`;
  }
  const lockSql = lockRows ? ' FOR UPDATE OF b' : '';
  const rows = (await db.query(
    `SELECT b.id, b.name
       FROM boards b
      WHERE ${where}
      ORDER BY b.position, b.id${lockSql}`,
    params,
  )).rows as Array<{ id: number | string; name: string }>;
  return rows.map((row) => ({ id: Number(row.id), name: String(row.name) }));
}

async function planBoardMoves(
  db: Db,
  acc: number,
  boardId: number,
  viewer: Viewer,
  hiddenIds: readonly number[],
): Promise<BoardMovePreviewItem[]> {
  const columns = (await db.query(
    `SELECT id, name, status_key AS "statusKey", stage, position
       FROM board_columns
      WHERE board_id = $1 AND account_id = $2
      ORDER BY position, id`,
    [boardId, acc],
  )).rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    statusKey: (r.statusKey as string) ?? null,
    stage: String(r.stage),
    position: Number(r.position),
  })) as ReconcileColumn[];

  const colNames = new Map<number, string>(columns.map((c) => [c.id, c.name]));

  const recParams: unknown[] = [boardId, acc];
  const scope = recordReadScopeSql(viewer, recParams, { hiddenIds });
  const records = (await db.query(
    `SELECT r.id, r.title, l.column_id AS "columnId", ot.key AS "typeKey",
            s.key AS "statusKey", s.name AS "statusName", s.active
       FROM record_locations l
       JOIN records r ON r.id = l.record_id AND r.account_id = $2 AND r.deleted_at IS NULL
       JOIN object_types ot ON ot.id = r.object_type_id
       JOIN statuses s ON s.id = r.status_id
      WHERE l.board_id = $1 AND l.account_id = $2 ${scope}
      ORDER BY r.id`,
    recParams,
  )).rows.map((r) => ({
    id: Number(r.id),
    title: String(r.title ?? ''),
    columnId: Number(r.columnId),
    typeKey: String(r.typeKey),
    statusKey: String(r.statusKey),
    statusName: String(r.statusName ?? ''),
    active: r.active === true,
  })) as ReconcileRecord[];

  // Переиспользуем правила сверки колонок, но не создаём новых колонок автоматически:
  // переносим только карточки, для которых на доске уже есть целевая колонка.
  const plan = planColumnReconciliation(columns, records);
  return plan.moves
    .filter((m): m is typeof m & { targetColumnId: number } => m.targetColumnId != null)
    .map((m) => ({
      recordId: m.id,
      title: m.title,
      statusKey: m.statusKey,
      fromColumnId: m.columnId,
      fromColumnName: colNames.get(m.columnId) ?? '',
      toColumnId: m.targetColumnId,
      toColumnName: m.targetName,
    }));
}

/**
 * Массовое включение связи «статус ↔ колонка» (boards.move_on_status) с
 * предварительным отчётом, какие карточки переедут в другие колонки (GitLab #336).
 *
 * Только для owner/admin. При dryRun = true ничего в базе не меняет.
 * При dryRun !== true в одной транзакции включает move_on_status на выбранных
 * досках и переносит расходящиеся карточки в колонки их статусов.
 */
export async function enableMoveOnStatusBatch(
  viewer: Viewer,
  input: EnableMoveOnStatusInput = {},
): Promise<BoardMoveBatchReport> {
  if (viewer.role !== 'owner' && viewer.role !== 'admin') {
    throw Object.assign(
      new Error('Включать связь «статус ↔ колонка» на всех досках могут только владелец и администратор'),
      { status: 403 },
    );
  }
  const dryRun = input.dryRun === true;
  if (input.boardIds !== undefined && input.boardIds.length === 0) {
    return { boards: [], totalBoards: 0, totalMoves: 0, dryRun };
  }

  const acc = await accountId();
  const hiddenIds = await hiddenProjectRecordIds(viewer.userId);

  if (dryRun) {
    const targetBoards = await loadTargetBoards(pool, acc, hiddenIds, input.boardIds, false);
    const boards: BoardMoveBatchEntry[] = [];
    let totalMoves = 0;
    for (const board of targetBoards) {
      const moves = await planBoardMoves(pool, acc, board.id, viewer, hiddenIds);
      totalMoves += moves.length;
      boards.push({ boardId: board.id, boardName: board.name, moves });
    }
    return { boards, totalBoards: boards.length, totalMoves, dryRun: true };
  }

  const batchId = randomUUID();
  return tx(async (db) => {
    const targetBoards = await loadTargetBoards(db, acc, hiddenIds, input.boardIds, true);
    const boards: BoardMoveBatchEntry[] = [];
    let totalMoves = 0;

    for (const board of targetBoards) {
      const planned = await planBoardMoves(db, acc, board.id, viewer, hiddenIds);
      await db.query(
        'UPDATE boards SET move_on_status = TRUE, updated_at = now() WHERE id = $1 AND account_id = $2',
        [board.id, acc],
      );

      const appliedMoves: BoardMovePreviewItem[] = [];
      for (const move of planned) {
        const moved = await db.query(
          `UPDATE record_locations
              SET column_id = $1
            WHERE record_id = $2 AND board_id = $3 AND account_id = $4 AND column_id = $5`,
          [move.toColumnId, move.recordId, board.id, acc, move.fromColumnId],
        );
        if (!moved.rowCount) continue;

        await db.query(
          `INSERT INTO board_status_reconciliations
             (account_id, batch_id, board_id, record_id, from_column_id, to_column_id, actor_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [acc, batchId, board.id, move.recordId, move.fromColumnId, move.toColumnId, viewer.userId],
        );
        await db.query(
          `INSERT INTO record_actions (record_id, author_id, type, text, payload)
           VALUES ($1, $2, 'system', $3, $4::jsonb)`,
          [
            move.recordId,
            viewer.userId,
            'привёл колонку доски в соответствие статусу',
            JSON.stringify({
              kind: 'column_move',
              source: 'status_reconciliation',
              boardId: board.id,
              columnId: move.toColumnId,
              fromColumnId: move.fromColumnId,
              batchId,
            }),
          ],
        );
        appliedMoves.push(move);
      }

      totalMoves += appliedMoves.length;
      boards.push({ boardId: board.id, boardName: board.name, moves: appliedMoves });
    }

    return { boards, totalBoards: boards.length, totalMoves, dryRun: false };
  });
}
