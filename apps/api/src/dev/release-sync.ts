// Автопостановка задачи на доску релиза (kind = 'milestones') при установке
// поля data.fixedInRelease или data.release (GitLab #342).

import { withoutEmoji } from '@avateam/shared';
import { pool, type Db } from '../db.js';
import { accountId } from '../metamodel.js';

const RU_UPPER = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ';
const RU_LOWER = 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя';

/** Кириллический lower() в SQL, независимый от локали PostgreSQL. */
export function lowerRuSql(expr: string): string {
  return `translate(lower(btrim(${expr})), '${RU_UPPER}', '${RU_LOWER}')`;
}

/** Извлечь непустое значение релиза из data.fixedInRelease или data.release. */
export function extractReleaseValue(data: Record<string, unknown> | null | undefined): string | number | null {
  if (!data || typeof data !== 'object') return null;
  const raw = data.fixedInRelease !== undefined && data.fixedInRelease !== null && data.fixedInRelease !== ''
    ? data.fixedInRelease
    : data.release;
  if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed.slice(0, 200) : null;
  }
  return null;
}

/**
 * Найти открытую доску релиза (kind = 'milestones') по id или имени и поставить
 * туда задачу (не ломая существующее primary-размещение), если её там ещё нет.
 */
export async function syncTaskToReleaseBoard(
  recordId: number,
  releaseValue: string | number,
  _actorId: number | null,
  opts: { client?: Db; accountId?: number; projectId?: number | null } = {},
): Promise<{ placed: boolean; boardId: number | null; columnId: number | null }> {
  const db = opts.client ?? pool;
  const raw = typeof releaseValue === 'number' ? String(releaseValue) : withoutEmoji(releaseValue);
  if (!raw) return { placed: false, boardId: null, columnId: null };

  const acc = opts.accountId ?? await accountId();
  let projectId: number | null = opts.projectId ?? null;
  if (opts.projectId === undefined) {
    const rec = (await db.query<{ projectId: number | string | null }>(
      `SELECT project_id AS "projectId" FROM records WHERE id = $1 AND account_id = $2 AND deleted_at IS NULL`,
      [recordId, acc],
    )).rows[0];
    if (!rec) return { placed: false, boardId: null, columnId: null };
    projectId = rec.projectId == null ? null : Number(rec.projectId);
  }

  const numericId = /^\d+$/.test(raw) ? Number(raw) : null;
  const board = (await db.query<{ id: number | string }>(
    `SELECT b.id
       FROM boards b
      WHERE b.account_id = $1
        AND b.kind = 'milestones'
        AND b.archived_at IS NULL
        AND b.closed_at IS NULL
        AND ($4::bigint IS NULL OR b.project_id IS NULL OR b.project_id = $4::bigint)
        AND (($2::bigint IS NOT NULL AND b.id = $2::bigint) OR ${lowerRuSql('b.name')} = ${lowerRuSql('$3')})
      ORDER BY (CASE WHEN $4::bigint IS NOT NULL AND b.project_id = $4::bigint THEN 0 ELSE 1 END), b.id
      LIMIT 1`,
    [acc, numericId != null && Number.isSafeInteger(numericId) && numericId > 0 ? numericId : null, raw, projectId],
  )).rows[0];

  if (!board) return { placed: false, boardId: null, columnId: null };
  const boardId = Number(board.id);

  const already = await db.query(
    `SELECT 1 FROM record_locations WHERE record_id = $1 AND board_id = $2 AND account_id = $3 LIMIT 1`,
    [recordId, boardId, acc],
  );
  if ((already.rowCount ?? 0) > 0) return { placed: false, boardId, columnId: null };

  const col = (await db.query<{ id: number | string }>(
    `SELECT id FROM board_columns
      WHERE board_id = $1 AND account_id = $2
      ORDER BY CASE WHEN stage = 'backlog' THEN 0 WHEN stage = 'active' THEN 1 ELSE 2 END, position, id
      LIMIT 1`,
    [boardId, acc],
  )).rows[0];
  if (!col) return { placed: false, boardId, columnId: null };
  const columnId = Number(col.id);

  const hasPrimary = ((await db.query(
    `SELECT 1 FROM record_locations WHERE record_id = $1 AND is_primary LIMIT 1`,
    [recordId],
  )).rowCount ?? 0) > 0;

  const ins = await db.query(
    `INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank, is_primary)
     VALUES ($1, $2, $3, $4, 0, $5)
     ON CONFLICT (record_id, board_id) DO NOTHING`,
    [acc, recordId, boardId, columnId, !hasPrimary],
  );
  return { placed: (ins.rowCount ?? 0) > 0, boardId, columnId };
}
