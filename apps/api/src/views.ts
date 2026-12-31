import { z } from 'zod';
import { pool, tx } from './db.js';
import { accountId } from './metamodel.js';
import { assertBoardAccess } from './dev/boards.js';
import type { Viewer } from './records/scope.js';
import { TASK_DISCIPLINES, t } from '@avateam/shared';

// «Планировщики» Planfix и сохранённые виды досок «Разработки» (GitLab #154):
// - обычные фильтры списков: scope IS NULL, личные (user_id = viewer.userId);
// - виды досок: scope = 'board:<boardId>', личные (is_shared = false) и общие
//   для участников доски (is_shared = true). Доступ к доске проверяется через
//   assertBoardAccess, условия хранятся в conditions (JSONB).

const BOARD_SCOPE_RE = /^board:([1-9]\d{0,15})$/;

const BOARD_DISCIPLINES = [...TASK_DISCIPLINES, 'none'] as const;

// Фильтры других типов записей имеют свою структуру. Эти ограничения действуют только на досках.
const personId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const boardConditions = z.object({
  assigneeId: personId.nullable().optional(),
  assigneeIds: z.array(personId).optional(),
  blocker: z.enum(['all', 'blocked', 'blocking']).optional(),
  git: z.enum(['all', 'pipeline-failed', 'on-test', 'on-prod', 'has-mr']).optional(),
  overdue: z.boolean().optional(),
  discipline: z.enum(BOARD_DISCIPLINES).nullable().optional(),
}).passthrough();

async function requireBoard(boardId: number, viewer?: Viewer): Promise<void> {
  if (!viewer) throw Object.assign(new Error('Для доступа к доске нужен пользователь'), { status: 403 });
  await assertBoardAccess(boardId, viewer);
}

/** Разобрать scope/objectTypeKey вида `board:<id>`. Возвращает boardId или null. */
export function parseBoardScope(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = BOARD_SCOPE_RE.exec(raw.trim());
  if (!m || !m[1]) return null;
  const id = Number(m[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** Сохранённый фильтр пользователя для типа объекта или вид доски «Разработки». */
export interface SavedView {
  id: number;
  name: string;
  objectTypeKey: string;
  scope?: string | null;
  isShared?: boolean;
  ownerId?: number;
  canDelete?: boolean;
  conditions: Record<string, unknown>;
  view: string | null;
}

/** Тело создания фильтра/вида (от клиента). */
export interface CreateViewInput {
  name: string;
  objectTypeKey?: string;
  scope?: string | null;
  isShared?: boolean;
  conditions: Record<string, unknown>;
  view?: string | null;
  /**
   * Правка существующего фильтра: он заменяется новым в одной транзакции и
   * дублем своего же названия не считается. Раньше правка шла двумя запросами
   * «создать, затем удалить»: между ними фильтров было два, а при сбое второго
   * так и оставалось.
   */
  replaces?: number;
}

/** Тело обновления сохранённого вида (переименование, общий доступ, фильтры). */
export interface UpdateViewInput {
  name?: string;
  isShared?: boolean;
  conditions?: Record<string, unknown>;
}

interface SavedViewRow {
  id: number;
  name: string;
  objectTypeKey: string;
  scope?: string | null;
  isShared?: boolean | null;
  userId?: number | null;
  conditions: Record<string, unknown> | null;
  view: string | null;
}

function isManager(viewer?: Viewer): boolean {
  return viewer?.role === 'owner' || viewer?.role === 'admin';
}

function toSavedView(row: SavedViewRow, currentUserId?: number, viewer?: Viewer): SavedView {
  const scope = row.scope ?? null;
  const isShared = row.isShared === true;
  const ownerId = row.userId != null ? Number(row.userId) : undefined;
  const base: SavedView = {
    id: Number(row.id),
    name: row.name,
    objectTypeKey: scope ?? row.objectTypeKey,
    conditions: row.conditions ?? {},
    view: row.view ?? null,
  };
  if (scope != null) {
    base.scope = scope;
    base.isShared = isShared;
    if (ownerId != null) base.ownerId = ownerId;
    if (currentUserId != null) {
      base.canDelete = ownerId === currentUserId || (isShared && isManager(viewer));
    }
  }
  return base;
}

/** Резолв id типа объекта по ключу в рамках аккаунта (или null). */
async function objectTypeIdByKey(accId: number, key: string): Promise<number | null> {
  const row = (await pool.query(
    'SELECT id FROM object_types WHERE account_id=$1 AND key=$2',
    [accId, key]
  )).rows[0] as { id: number } | undefined;
  return row ? Number(row.id) : null;
}

/** Подобрать object_type_id для доски (из самой доски, иначе тип 'task', иначе первый тип аккаунта). */
async function objectTypeIdForBoard(accId: number, boardId: number): Promise<number | null> {
  const board = (await pool.query(
    'SELECT object_type_id AS "otId" FROM boards WHERE id=$1 AND account_id=$2',
    [boardId, accId]
  )).rows[0] as { otId: number | null } | undefined;
  if (board?.otId != null) return Number(board.otId);
  const taskOt = await objectTypeIdByKey(accId, 'task');
  if (taskOt != null) return taskOt;
  const anyOt = (await pool.query(
    'SELECT id FROM object_types WHERE account_id=$1 ORDER BY position, id LIMIT 1',
    [accId]
  )).rows[0] as { id: number } | undefined;
  return anyOt ? Number(anyOt.id) : null;
}

/**
 * Сохранённые фильтры пользователя для типа объекта (`task`, `deal`, …)
 * ИЛИ виды доски (`board:<boardId>` — личные + общие, с проверкой доступа к доске).
 */
export async function listViews(
  userId: number,
  typeOrScope: string,
  viewer?: Viewer,
): Promise<SavedView[]> {
  const acc = await accountId();
  const boardId = parseBoardScope(typeOrScope);
  if (boardId != null) {
    await requireBoard(boardId, viewer);
    const scope = `board:${boardId}`;
    const rows = (await pool.query(
      `SELECT v.id, v.name, ot.key AS "objectTypeKey", v.scope, v.is_shared AS "isShared",
              v.user_id AS "userId", v.conditions, v.view
         FROM saved_views v
         JOIN object_types ot ON ot.id = v.object_type_id
        WHERE v.account_id=$1 AND v.scope=$2 AND (v.user_id=$3 OR v.is_shared=true)
        ORDER BY v.is_shared ASC, v.position, v.id`,
      [acc, scope, userId]
    )).rows as SavedViewRow[];
    return rows.map((r) => toSavedView(r, userId, viewer));
  }

  const rows = (await pool.query(
    `SELECT v.id, v.name, ot.key AS "objectTypeKey", v.conditions, v.view
       FROM saved_views v
       JOIN object_types ot ON ot.id = v.object_type_id
      WHERE v.account_id=$1 AND v.user_id=$2 AND ot.key=$3 AND v.scope IS NULL
      ORDER BY v.position, v.id`,
    [acc, userId, typeOrScope]
  )).rows as SavedViewRow[];
  return rows.map((r) => toSavedView(r, userId, viewer));
}

/**
 * Создать личный фильтр пользователя или вид доски (личный либо общий).
 * Бросает 404, если тип объекта / доска не найдены, и 409 при совпадении названия.
 */
export async function createView(
  userId: number,
  input: CreateViewInput,
  viewer?: Viewer,
): Promise<SavedView> {
  const acc = await accountId();
  const rawScope = input.scope ?? (parseBoardScope(input.objectTypeKey) != null ? input.objectTypeKey : null);
  const boardId = parseBoardScope(rawScope);
  const name = input.name.trim();
  if (!name) throw Object.assign(new Error('Укажите название фильтра'), { status: 400 });

  if (boardId != null) {
    await requireBoard(boardId, viewer);
    const scope = `board:${boardId}`;
    boardConditions.parse(input.conditions);
    const isShared = input.isShared === true;
    const objectTypeId = await objectTypeIdForBoard(acc, boardId);
    if (objectTypeId == null) {
      throw Object.assign(new Error('Тип объекта не найден'), { status: 404 });
    }
    const row = await tx(async (c) => {
      const lockKey = isShared ? `saved_views:${acc}:shared:${scope}` : `saved_views:${acc}:${userId}:${scope}`;
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lockKey]);
      const dup = (await c.query(
        `SELECT 1 FROM saved_views
          WHERE account_id=$1 AND scope=$2
            AND (is_shared=$3 AND ($3 = true OR user_id=$4))
            AND lower(btrim(name)) = lower($5)
            AND ($6::bigint IS NULL OR id <> $6)
          LIMIT 1`,
        [acc, scope, isShared, userId, name, input.replaces ?? null]
      )).rowCount;
      if (dup) {
        throw Object.assign(new Error(t('Вид «{v0}» уже есть — выберите другое название', { v0: name })), { status: 409 });
      }
      const created = (await c.query(
        `INSERT INTO saved_views (account_id, user_id, object_type_id, name, conditions, view, scope, is_shared)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, name, view, conditions, scope, is_shared AS "isShared", user_id AS "userId"`,
        [acc, userId, objectTypeId, name, JSON.stringify(input.conditions), input.view ?? 'board', scope, isShared]
      )).rows[0] as {
        id: number; name: string; view: string | null; conditions: Record<string, unknown> | null;
        scope: string; isShared: boolean; userId: number;
      };
      if (input.replaces != null) {
        const removed = await c.query(
          'DELETE FROM saved_views WHERE id=$1 AND account_id=$2 AND scope=$5 AND (user_id=$3 OR ($4::boolean AND is_shared=true))',
          [input.replaces, acc, userId, isManager(viewer), scope]
        );
        if (!removed.rowCount) throw Object.assign(new Error('Заменяемый вид не найден'), { status: 404 });
      }
      return created;
    });
    return toSavedView({ ...row, objectTypeKey: scope }, userId, viewer);
  }

  const typeKey = input.objectTypeKey ?? '';
  const objectTypeId = await objectTypeIdByKey(acc, typeKey);
  if (objectTypeId == null) {
    throw Object.assign(new Error('Тип объекта не найден'), { status: 404 });
  }
  const row = await tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`saved_views:${acc}:${userId}:${objectTypeId}`]);
    const dup = (await c.query(
      `SELECT 1 FROM saved_views
        WHERE account_id=$1 AND user_id=$2 AND object_type_id=$3 AND scope IS NULL
          AND lower(btrim(name)) = lower($4)
          AND ($5::bigint IS NULL OR id <> $5)
        LIMIT 1`,
      [acc, userId, objectTypeId, name, input.replaces ?? null]
    )).rowCount;
    if (dup) {
      throw Object.assign(new Error(t('Фильтр «{v0}» уже есть — выберите другое название', { v0: name })), { status: 409 });
    }
    const created = (await c.query(
      `INSERT INTO saved_views (account_id, user_id, object_type_id, name, conditions, view)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, name, view, conditions`,
      [acc, userId, objectTypeId, name, JSON.stringify(input.conditions), input.view ?? null]
    )).rows[0] as { id: number; name: string; view: string | null; conditions: Record<string, unknown> | null };
    if (input.replaces != null) {
      await c.query(
        'DELETE FROM saved_views WHERE id=$1 AND user_id=$2 AND account_id=$3 AND scope IS NULL',
        [input.replaces, userId, acc]
      );
    }
    return created;
  });
  return {
    id: Number(row.id),
    name: row.name,
    objectTypeKey: typeKey,
    conditions: row.conditions ?? {},
    view: row.view ?? null,
  };
}

/** Обновить сохранённый вид (название, общий доступ, фильтры). Разрешено автору или owner/admin для общих видов доски. */
export async function updateView(
  userId: number,
  id: number,
  patch: UpdateViewInput,
  viewer?: Viewer,
): Promise<SavedView> {
  const acc = await accountId();
  const existing = (await pool.query(
    `SELECT v.id, v.name, ot.key AS "objectTypeKey", v.scope, v.is_shared AS "isShared",
            v.user_id AS "userId", v.conditions, v.view
       FROM saved_views v
       JOIN object_types ot ON ot.id = v.object_type_id
      WHERE v.id=$1 AND v.account_id=$2`,
    [id, acc]
  )).rows[0] as SavedViewRow | undefined;
  if (!existing) throw Object.assign(new Error('Сохранённый вид не найден'), { status: 404 });

  const boardId = parseBoardScope(existing.scope ?? null);
  if (boardId != null) await requireBoard(boardId, viewer);

  const isOwner = Number(existing.userId) === userId;
  const canEdit = isOwner || (existing.scope != null && existing.isShared === true && isManager(viewer));
  if (!canEdit) throw Object.assign(new Error('Нет прав изменять чужой сохранённый вид'), { status: 403 });

  if (boardId != null && patch.conditions !== undefined) boardConditions.parse(patch.conditions);
  const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
  if (!nextName) throw Object.assign(new Error('Укажите название вида'), { status: 400 });
  const nextShared = existing.scope != null && patch.isShared !== undefined ? patch.isShared : existing.isShared === true;
  const nextConditions = patch.conditions !== undefined ? patch.conditions : (existing.conditions ?? {});

  const updated = await tx(async (c) => {
    if (existing.scope != null) {
      const lockKey = nextShared
        ? `saved_views:${acc}:shared:${existing.scope}`
        : `saved_views:${acc}:${existing.userId}:${existing.scope}`;
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lockKey]);
      const dup = (await c.query(
        `SELECT 1 FROM saved_views
          WHERE account_id=$1 AND scope=$2
            AND (is_shared=$3 AND ($3 = true OR user_id=$4))
            AND lower(btrim(name)) = lower($5) AND id <> $6
          LIMIT 1`,
        [acc, existing.scope, nextShared, existing.userId, nextName, id]
      )).rowCount;
      if (dup) {
        throw Object.assign(new Error(t('Вид «{v0}» уже есть — выберите другое название', { v0: nextName })), { status: 409 });
      }
    }
    return (await c.query(
      `UPDATE saved_views
          SET name=$1, is_shared=$2, conditions=$3
        WHERE id=$4 AND account_id=$5 AND (user_id=$6 OR ($7::boolean AND scope IS NOT NULL AND is_shared=true))
        RETURNING id, name, scope, is_shared AS "isShared", user_id AS "userId", conditions, view`,
      [nextName, nextShared, JSON.stringify(nextConditions), id, acc, userId, isManager(viewer)]
    )).rows[0] as SavedViewRow | undefined;
  });

  if (!updated) throw Object.assign(new Error('Сохранённый вид не найден'), { status: 404 });
  return toSavedView({ ...updated, objectTypeKey: existing.objectTypeKey }, userId, viewer);
}

/** Удалить свой фильтр/вид (или общий вид доски — для owner/admin). Чужие/несуществующие — no-op. */
export async function deleteView(userId: number, id: number, viewer?: Viewer): Promise<void> {
  const acc = await accountId();
  const args = [id, userId, acc, isManager(viewer)];
  const allowed = 'id=$1 AND account_id=$3 AND (user_id=$2 OR ($4::boolean AND scope IS NOT NULL AND is_shared=true))';
  const existing = (await pool.query<{ scope: string | null }>(
    `SELECT scope FROM saved_views WHERE ${allowed}`, args,
  )).rows[0];
  if (!existing) return;
  const boardId = parseBoardScope(existing.scope);
  if (boardId != null) await requireBoard(boardId, viewer);
  await pool.query(`DELETE FROM saved_views WHERE ${allowed} AND scope IS NOT DISTINCT FROM $5`, [...args, existing.scope]);
}
