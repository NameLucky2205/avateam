// Закрытие релиза (доски вех) с защитой от брошенных открытых задач,
// решениями по каждой незакрытой задаче (#427) и автопостановкой задачи
// на доску релиза при заполнении поля «Релиз» (GitLab #342, #386, #427).

import { sprintDropReasonByKey, withoutEmoji, t as tr, type SprintDropReasonKey } from '@avateam/shared';
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { can, visibleDataSql } from '../permissions.js';
import { TASK_PROJECT_SQL } from '../project-progress.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { isRecordAuditor, recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { notHiddenSql, projectVisibilitySql, readScopeForRecords, readScopeOf, type ReadScope } from './project-access.js';
import { assertBoardAccess, assertBoardManage, assertSafeProjectDetach, canChangeCardSql, type BoardKind, type BoardResult } from './boards.js';
import { lowerRuSql } from './release-sync.js';
import {
  assertMayDropReleaseTasks,
  attachSubtaskToNextRelease,
  carryTargets,
  detachBoardCardToBacklog,
  dropTaskFromRelease,
  lockReleaseTasks,
  markCarried,
  MAX_RELEASE_REASON,
  moveLinkedTasksOnReleaseClose,
  validateReleaseDecisions,
  type ReleaseCloseDecisionAction,
  type ReleaseCloseDecisionInput,
  type ReleaseCloseDecisionRecord,
  type ReleaseCloseDecisionsSnapshot,
} from './product-release-actions.js';
import { compositionOf, readReleases, releaseHeads, type ReleaseHead } from './product-releases.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { visibleProjectTitles } from './visible-projects.js';
import { log } from '../logger.js';
import { assertMayRunRelease, assertReleaseStarted, boardManageRefusal, releaseRowOf } from './release-passport.js';
import { notifyProductSubscribers } from './product-versions-actions.js';
import { onReleaseClosedGeneratePublication } from './release-publications.js';
import { estimateSql } from './estimate-sql.js';

const releaseCloseLg = log('dev');

export { extractReleaseValue, syncTaskToReleaseBoard } from './release-sync.js';
export type {
  ReleaseCloseDecisionAction,
  ReleaseCloseDecisionInput,
  ReleaseCloseDecisionRecord,
  ReleaseCloseDecisionsSnapshot,
  ReleaseCloseDecisionsSummary,
} from './product-release-actions.js';

export const RELEASE_HAS_OPEN_TASKS_CODE = 'RELEASE_HAS_OPEN_TASKS' as const;
const MAX_PREVIEW_OPEN_TASKS = 200;

export interface ReleaseOpenTask {
  id: number;
  key?: string;
  title: string;
  statusKey?: string | null;
  statusName: string | null;
  projectName?: string | null;
  assigneeName?: string | null;
  viaBoard?: boolean;
  openChildren?: number;
  canChange?: boolean;
}
export interface ReleaseTargetOption { id: number; name: string; kind: BoardKind; projectId: number | null; projectName: string | null }
export interface ReleaseCloseDefaultDecision {
  action: ReleaseCloseDecisionAction;
  dropReason?: SprintDropReasonKey;
  dropNote?: string;
  targetReleaseId?: number | null;
  targetBoardId?: number | null;
  closeChildren?: boolean;
}

/** Проверить общее правило для открытых задач без индивидуального решения в decisions (#660). */
export function validateDefaultReleaseDecision(
  input: ReleaseCloseDefaultDecision | null | undefined,
): ReleaseCloseDefaultDecision | null {
  if (!input) return null;
  if (input.action === 'drop') {
    const reason = sprintDropReasonByKey(input.dropReason);
    if (!reason) throw Object.assign(new Error('Укажите, почему задачу не делаем'), { status: 400 });
    const note = input.dropNote?.trim().slice(0, MAX_RELEASE_REASON);
    return {
      ...input,
      dropReason: reason.key,
      ...(note ? { dropNote: note } : { dropNote: undefined }),
    };
  }
  return input;
}

export interface ReleaseClosePreview {
  boardId: number; boardName: string; openCount: number; openTasks: ReleaseOpenTask[];
  /** true, если открытых карточек доски больше лимита предпросмотра (200) (#660). */
  openTasksTruncated?: boolean;
  targetOptions: ReleaseTargetOption[];
  /** Доска — релиз продукта: закрывая её, нужно сказать, куда уйдут незакрытые задачи проектов (GitLab #386, #427). null — обычная доска вех. */
  release: {
    id: number; version: string | null;
    /** Незакрытых по доступным закрывающему задачам — вместе с карточками доски. */
    openVisible: number;
    /** Все видимые незакрытые задачи релиза (связанные, на доске и подзадачи вех) для решения по каждой (#427). */
    openTasks?: ReleaseOpenTask[];
    /** true, если видимых незакрытых задач релиза больше лимита предпросмотра (200) (#660). */
    openTasksTruncated?: boolean;
    /** Другие незакрытые релизы продукта. */
    targets: Array<{ id: number; boardId: number; name: string; version: string | null }>;
  } | null;
}
export interface ReleaseCloseOptions {
  carryoverBoardId?: number | null;
  carryToBoardId?: number | null;
  carryoverRelease?: string | null;
  /** Релиз продукта: куда уходят незакрытые задачи его проектов — id другого релиза или null, в бэклог. Нет поля — ответа не дали. */
  carryoverReleaseId?: number | null;
  /** Решения по отдельным незакрытым задачам (GitLab #427). Необязательно: без него работает прежнее общее правило. */
  decisions?: readonly ReleaseCloseDecisionInput[];
  /** Общее правило для всех открытых задач без индивидуального решения в decisions (#660). */
  defaultDecision?: ReleaseCloseDefaultDecision | null;
  forceLeaveOpen?: boolean;
  goalAchieved?: boolean | null;
}
export interface ReleaseCloseConflictBody {
  error: string;
  code: typeof RELEASE_HAS_OPEN_TASKS_CODE;
  openCount: number;
  openTasks: ReleaseOpenTask[];
  targetOptions: ReleaseTargetOption[];
}

export class ReleaseOpenTasksError extends Error {
  readonly status = 409;
  readonly code = RELEASE_HAS_OPEN_TASKS_CODE;
  constructor(
    readonly openCount: number,
    readonly openTasks: ReleaseOpenTask[],
    readonly targetOptions: ReleaseTargetOption[],
  ) {
    super(`В релизе остались открытые задачи (${openCount}). Перенесите их в другой релиз или бэклог.`);
    this.name = 'ReleaseOpenTasksError';
  }
  toResponseBody(): ReleaseCloseConflictBody {
    return { error: this.message, code: this.code, openCount: this.openCount, openTasks: this.openTasks, targetOptions: this.targetOptions };
  }
}

/** Релиз продукта закрывают, не сказав, куда девать незакрытое. Спрашиваем всегда: вопрос «только если есть что» выдал бы скрытые задачи. */
export class ReleaseCarryRequiredError extends Error {
  readonly status = 409;
  readonly code = 'RELEASE_CARRY_REQUIRED' as const;
  constructor(readonly releaseTargets: ReleaseHead[]) {
    super('Выберите, куда перейдут незакрытые задачи проектов: в другой релиз или в бэклог');
    this.name = 'ReleaseCarryRequiredError';
  }
  toResponseBody() {
    return {
      error: this.message, code: this.code,
      releaseTargets: this.releaseTargets.map(({ id, boardId, name, version }) => ({ id, boardId, name, version })),
    };
  }
}

export function isReleaseOpenTasksError(err: unknown): err is ReleaseOpenTasksError {
  return err instanceof ReleaseOpenTasksError;
}

/** Отказ закрыть, на который клиент отвечает выбором: у него есть тело ответа 409. */
export function isReleaseCloseQuestion(err: unknown): err is ReleaseOpenTasksError | ReleaseCarryRequiredError {
  return isReleaseOpenTasksError(err) || err instanceof ReleaseCarryRequiredError;
}

interface BoardHeadRow { id: number | string; name: string; kind: BoardKind; projectId: number | string | null; closedAt: Date | string | null }
interface OpenCardRow {
  id: number | string;
  title: string;
  statusName: string | null;
  columnId: number | string;
  statusKey: string | null;
  statusActive: boolean | null;
  estimate: number | string | null;
  projectId: number | string | null;
  assigneeName: string | null;
  openChildren: number;
  canChange: boolean;
}
interface CarryoverBoardTarget { boardId: number; boardName: string; boardKind: BoardKind; projectId: number | null; columnId: number }

async function loadBoardHead(db: Db, acc: number, boardId: number): Promise<BoardHeadRow> {
  const row = (await db.query<BoardHeadRow>(
    `SELECT id, name, kind, project_id AS "projectId", closed_at AS "closedAt"
       FROM boards
      WHERE id = $1 AND account_id = $2 AND archived_at IS NULL`,
    [boardId, acc],
  )).rows[0];
  if (!row) throw Object.assign(new Error('Доска не найдена'), { status: 404 });
  return row;
}

async function loadDoneColumnIds(db: Db, acc: number, boardId: number): Promise<Set<number>> {
  const { rows } = await db.query<{ id: number | string }>(
    `SELECT id FROM board_columns WHERE board_id = $1 AND account_id = $2 AND stage = 'done'`,
    [boardId, acc],
  );
  return new Set(rows.map((r) => Number(r.id)));
}

async function loadBoardCardsForRelease(
  db: Db, acc: number, boardId: number, viewer?: Viewer, visibility?: ReadScope,
): Promise<{ all: OpenCardRow[]; open: OpenCardRow[]; doneColumns: Set<number> }> {
  const doneColumns = await loadDoneColumnIds(db, acc, boardId);
  const params: unknown[] = [acc, boardId];
  const readScope = viewer ? recordReadScopeSql(viewer, params, visibility ?? await readScopeOf(viewer)) : '';
  const canChangeExpr = viewer ? canChangeCardSql(viewer, params) : 'TRUE';
  const canEditTask = viewer ? await can('task', viewer.role, 'edit') : true;
  const { rows } = await db.query<OpenCardRow>(
    `SELECT r.id, r.title, s.name AS "statusName", l.column_id AS "columnId",
            s.key AS "statusKey", s.active AS "statusActive",
            ${TASK_PROJECT_SQL} AS "projectId",
            who.name AS "assigneeName",
            COALESCE(kids.open_children, 0)::int AS "openChildren",
            ${canChangeExpr} AS "canChange",
            ${visibleDataSql(viewer?.role, 'r.object_type_id', 'estimate', estimateSql())} AS estimate
       FROM record_locations l
       JOIN records r ON r.id = l.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
       JOIN object_types t ON t.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
       LEFT JOIN LATERAL (
         SELECT ${displayNameSql('u')} AS name
           FROM record_assignees a JOIN users u ON u.id = a.user_id
          WHERE a.record_id = r.id AND a.role = 'assignee'
          ORDER BY a.assigned_seq, a.user_id
          LIMIT 1
       ) who ON TRUE
       LEFT JOIN LATERAL (
         SELECT count(*)::int AS open_children
           FROM records ch
           LEFT JOIN statuses cs ON cs.id = ch.status_id
          WHERE ch.account_id = $1 AND ch.parent_id = r.id AND ch.deleted_at IS NULL AND cs.active IS DISTINCT FROM false
       ) kids ON TRUE
      WHERE l.account_id = $1 AND l.board_id = $2 ${readScope}
      ORDER BY l.column_id, l.sort_rank, r.id`,
    params,
  );
  const normalized = rows.map((row) => ({ ...row, canChange: canEditTask && row.canChange === true }));
  const open = normalized.filter(
    (c) => !doneColumns.has(Number(c.columnId)) && c.statusActive !== false && c.statusKey !== 'cancelled',
  );
  return { all: normalized, open, doneColumns };
}

async function listTargetOptions(
  acc: number, excludeBoardId: number, projectId: number | null, viewer?: Viewer,
): Promise<ReleaseTargetOption[]> {
  const params: unknown[] = [acc, excludeBoardId];
  let scope = '';
  if (viewer) {
    const visibility = await readScopeOf(viewer);
    scope = `AND ${notHiddenSql('b.project_id', visibility.hiddenIds ?? [], params)}`;
  }
  const projectParam = `$${params.push(projectId)}::bigint`;
  const { rows } = await pool.query<{
    id: number | string; name: string; kind: BoardKind; projectId: number | string | null; projectName: string | null;
  }>(
    `SELECT b.id, b.name, b.kind, b.project_id AS "projectId", p.title AS "projectName"
       FROM boards b
       LEFT JOIN records p ON p.id = b.project_id AND p.account_id = b.account_id AND p.deleted_at IS NULL
      WHERE b.account_id = $1
        AND b.id <> $2
        AND b.archived_at IS NULL
        AND b.closed_at IS NULL
        AND b.kind IN ('milestones', 'standard')
        ${scope}
      ORDER BY
        (CASE WHEN ${projectParam} IS NOT NULL AND b.project_id = ${projectParam} THEN 0 ELSE 1 END),
        (CASE WHEN b.kind = 'milestones' THEN 0 ELSE 1 END),
        b.position, b.id
      LIMIT 100`,
    params,
  );
  return rows.map((r) => ({
    id: Number(r.id),
    name: r.name,
    kind: r.kind,
    projectId: r.projectId == null ? null : Number(r.projectId),
    projectName: r.projectName ?? null,
  }));
}

async function resolveCarryoverTarget(
  acc: number,
  sourceBoardId: number,
  sourceProjectId: number | null,
  opts: Pick<ReleaseCloseOptions, 'carryoverBoardId' | 'carryToBoardId' | 'carryoverRelease'>,
  viewer?: Viewer,
  check?: { canEditTask?: boolean; allowedBoardIds?: ReadonlyMap<number, unknown> },
): Promise<CarryoverBoardTarget | null> {
  const explicitId = opts.carryoverBoardId ?? opts.carryToBoardId ?? null;
  const releaseName = typeof opts.carryoverRelease === 'string' ? withoutEmoji(opts.carryoverRelease) : '';
  const allowedBoardIds = check?.allowedBoardIds;

  let targetRow: {
    id: number | string;
    name: string;
    kind: BoardKind;
    projectId: number | string | null;
    closedAt: Date | string | null;
  } | undefined;
  if (explicitId != null) {
    if (explicitId === sourceBoardId) {
      throw Object.assign(new Error('Нельзя перенести задачи в тот же релиз'), { status: 400 });
    }
    if (viewer) await assertBoardAccess(explicitId, viewer);
    if (allowedBoardIds && !allowedBoardIds.has(explicitId)) {
      throw Object.assign(new Error('Релиз для переноса не найден или уже закрыт'), { status: 400 });
    }
    targetRow = (await pool.query<{
      id: number | string;
      name: string;
      kind: BoardKind;
      projectId: number | string | null;
      closedAt: Date | string | null;
    }>(
      `SELECT id, name, kind, project_id AS "projectId", closed_at AS "closedAt"
         FROM boards WHERE id = $1 AND account_id = $2 AND archived_at IS NULL`,
      [explicitId, acc],
    )).rows[0];
    if (!targetRow) throw Object.assign(new Error('Доска для переноса не найдена'), { status: 400 });
    if (targetRow.closedAt) throw Object.assign(new Error('Нельзя переносить задачи в закрытый релиз или доску'), { status: 400 });
  } else if (releaseName) {
    const params: unknown[] = [acc, sourceBoardId, releaseName, sourceProjectId];
    let scope = '';
    if (viewer) {
      const visibility = await readScopeOf(viewer);
      scope = `AND ${notHiddenSql('b.project_id', visibility.hiddenIds ?? [], params)}`;
    }
    if (allowedBoardIds) {
      scope += ` AND b.id = ANY($${params.push([...allowedBoardIds.keys()])}::bigint[])`;
    }
    targetRow = (await pool.query<{
      id: number | string;
      name: string;
      kind: BoardKind;
      projectId: number | string | null;
      closedAt: Date | string | null;
    }>(
      `SELECT b.id, b.name, b.kind, b.project_id AS "projectId", b.closed_at AS "closedAt"
         FROM boards b
        WHERE b.account_id = $1
          AND b.id <> $2
          AND b.archived_at IS NULL
          AND b.closed_at IS NULL
          AND ${lowerRuSql('b.name')} = ${lowerRuSql('$3')}
          ${scope}
        ORDER BY
          (CASE WHEN $4::bigint IS NOT NULL AND b.project_id = $4::bigint THEN 0 ELSE 1 END),
          (CASE WHEN b.kind = 'milestones' THEN 0 ELSE 1 END),
          b.id
        LIMIT 1`,
      params,
    )).rows[0];
    if (!targetRow) {
      throw Object.assign(new Error(tr('Целевой релиз или доска «{v0}» не найдены', { v0: releaseName })), { status: 400 });
    }
    if (viewer) await assertBoardAccess(Number(targetRow.id), viewer);
  } else {
    return null;
  }

  const targetBoardId = Number(targetRow.id);
  const targetProjectId = targetRow.projectId == null ? null : Number(targetRow.projectId);
  if (viewer) {
    const canEdit = check?.canEditTask ?? await can('task', viewer.role, 'edit');
    if (!canEdit) {
      throw Object.assign(new Error('Недостаточно прав: редактирование записей этого типа запрещено'), { status: 403 });
    }
    if (targetProjectId != null && await isRecordAuditor(targetProjectId, viewer.userId)) {
      throw Object.assign(new Error('Роль «наблюдатель» на проекте — доступно только чтение'), { status: 403 });
    }
    if (sourceProjectId == null || targetProjectId !== sourceProjectId) {
      await assertBoardManage(targetBoardId, viewer);
    }
  }

  const col = (await pool.query<{ id: number | string }>(
    `SELECT id FROM board_columns
      WHERE board_id = $1 AND account_id = $2
      ORDER BY CASE WHEN stage = 'backlog' THEN 0 WHEN stage = 'active' THEN 1 ELSE 2 END, position, id
      LIMIT 1`,
    [targetBoardId, acc],
  )).rows[0];
  if (!col) throw Object.assign(new Error('У целевой доски нет колонок'), { status: 400 });

  return {
    boardId: targetBoardId,
    boardName: targetRow.name,
    boardKind: targetRow.kind,
    projectId: targetProjectId,
    columnId: Number(col.id),
  };
}

/** Номер релиза продукта у доски; null — обычная доска вех. */
async function releaseOfBoard(acc: number, boardId: number, db: Db = pool): Promise<number | null> {
  const { rows } = await db.query<{ id: string }>('SELECT id FROM dev_releases WHERE account_id = $1 AND board_id = $2', [acc, boardId]);
  return rows[0] ? Number(rows[0].id) : null;
}

/**
 * Релиз доски глазами закрывающего; null — обычная доска вех. Кто релиза не видит (или
 * закрывает программа без человека), тот не может решить, куда уйдут его задачи: отказ
 * вместо молчаливого сброса состава, без названий и чисел.
 */
async function releaseToClose(acc: number, boardId: number, viewer?: Viewer): Promise<ReleaseHead | null> {
  if (await releaseOfBoard(acc, boardId) === null) return null;
  const own = viewer ? (await releaseHeads(viewer, { boardIds: [boardId] }))[0] : undefined;
  if (!own) throw Object.assign(new Error('Закрыть эту доску может сотрудник с доступом к продукту'), { status: 403 });
  return own;
}

/**
 * Закрывает тот, кто управляет доской, или ответственный за релиз — и только запущенный
 * (решения владельца от 13.12.2026). Обычную доску вех закрывает, как и раньше, управляющий ею.
 */
async function assertMayClose(db: Db, boardId: number, refusal: Error | null, viewer?: Viewer): Promise<void> {
  const row = await releaseRowOf(db, boardId);
  if (viewer) assertMayRunRelease(refusal, row, viewer);
  else if (refusal) throw refusal;
  if (row) assertReleaseStarted(row);
}

/** Право закрыть релиз — до разбора полей: посторонний узнаёт «не найдена» или «нет права», а не ошибку в поле. */
export async function assertReleaseCloseAccess(boardId: number, viewer: Viewer): Promise<void> {
  const refusal = await boardManageRefusal(boardId, viewer);
  if (!refusal) return;
  const release = (await pool.query<{ releaseOwnerId?: string | null }>(
    `SELECT rel.owner_id AS "releaseOwnerId" FROM boards b JOIN dev_releases rel ON rel.board_id = b.id AND rel.account_id = b.account_id
      WHERE b.id = $1 AND b.account_id = $2`, [boardId, await accountId()])).rows[0];
  const owner = release?.releaseOwnerId;
  // Спрашивает сам ответственный, а уволенный сюда не войдёт — отдельно его не проверяем.
  assertMayRunRelease(refusal, owner === undefined ? null : { ownerId: owner === null ? null : Number(owner), ownerActive: true }, viewer);
}

/** Куда уйдут незакрытые задачи проектов: другой релиз того же продукта, null — бэклог. */
async function resolveNextRelease(own: ReleaseHead | null, opts: ReleaseCloseOptions, viewer?: Viewer): Promise<ReleaseHead | null> {
  if (!own || !viewer) return null;
  const targets = await carryTargets(own, viewer);
  if (opts.carryoverReleaseId === undefined) throw new ReleaseCarryRequiredError(targets);
  if (opts.carryoverReleaseId === null) return null;
  const next = targets.find((t) => t.id === opts.carryoverReleaseId);
  if (!next) throw Object.assign(new Error('Релиз для переноса не найден или уже закрыт'), { status: 400 });
  return next;
}

/** Все видимые незакрытые задачи продукта в составе релиза — для окна закрытия (#427, #660). */
async function loadVisibleOpenReleaseTasks(
  acc: number,
  release: ReleaseHead,
  viewer: Viewer,
): Promise<{ tasks: ReleaseOpenTask[]; truncated: boolean }> {
  const pairs = await compositionOf([release], acc);
  const recordIds = [...new Set(pairs.map((p) => p.recordId))];
  if (!recordIds.length) return { tasks: [], truncated: false };
  const params: unknown[] = [acc, recordIds, release.id];
  const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, recordIds));
  const canChangeExpr = canChangeCardSql(viewer, params);
  const canEditTask = await can('task', viewer.role, 'edit');

  const { rows } = await pool.query<{
    id: string;
    title: string;
    statusKey: string | null;
    statusName: string | null;
    projectId: string | null;
    assigneeName: string | null;
    viaBoard: boolean;
    openChildren: number;
    canChange: boolean;
  }>(
    `SELECT r.id, r.title, s.key AS "statusKey", s.name AS "statusName",
            ${TASK_PROJECT_SQL} AS "projectId",
            who.name AS "assigneeName",
            NOT EXISTS (
              SELECT 1 FROM dev_release_tasks dt
               WHERE dt.account_id = $1 AND dt.release_id = $3 AND dt.record_id = r.id AND dt.removed_at IS NULL
            ) AS "viaBoard",
            COALESCE(kids.open_children, 0)::int AS "openChildren",
            ${canChangeExpr} AS "canChange"
       FROM unnest($2::bigint[]) AS want(id)
      CROSS JOIN LATERAL (SELECT * FROM records WHERE id = want.id AND account_id = $1 AND deleted_at IS NULL OFFSET 0) r
       JOIN object_types t ON t.id = r.object_type_id AND t.key = 'task'
       LEFT JOIN statuses s ON s.id = r.status_id
       LEFT JOIN LATERAL (
         SELECT ${displayNameSql('u')} AS name
           FROM record_assignees a JOIN users u ON u.id = a.user_id
          WHERE a.record_id = r.id AND a.role = 'assignee'
          ORDER BY a.assigned_seq, a.user_id
          LIMIT 1
       ) who ON TRUE
       LEFT JOIN LATERAL (
         SELECT count(*)::int AS open_children
           FROM records ch
           LEFT JOIN statuses cs ON cs.id = ch.status_id
          WHERE ch.account_id = $1 AND ch.parent_id = r.id AND ch.deleted_at IS NULL AND cs.active IS DISTINCT FROM false
       ) kids ON TRUE
      WHERE ${RECORD_OPEN_SQL} AND ${NOT_DUPLICATE_SQL} ${scope}
      ORDER BY r.id
      LIMIT ${MAX_PREVIEW_OPEN_TASKS + 1}`,
    params,
  );
  if (!rows.length) return { tasks: [], truncated: false };
  const truncated = rows.length > MAX_PREVIEW_OPEN_TASKS;
  const page = truncated ? rows.slice(0, MAX_PREVIEW_OPEN_TASKS) : rows;
  const ids = page.map((r) => Number(r.id));
  const [keys, titles] = await Promise.all([
    projectKeysOfRecords(ids, acc),
    visibleProjectTitles(viewer, page.map((r) => (r.projectId == null ? null : Number(r.projectId)))),
  ]);
  const keyOf = taskKeyFormatter(keys);
  return {
    truncated,
    tasks: page.map((r) => {
      const id = Number(r.id);
      const pid = r.projectId == null ? null : Number(r.projectId);
      return {
        id,
        key: keyOf(id),
        title: r.title,
        statusKey: r.statusKey,
        statusName: r.statusName ?? null,
        projectName: pid != null ? titles.get(pid) ?? null : null,
        assigneeName: r.assigneeName ?? null,
        viaBoard: r.viaBoard === true,
        openChildren: Number(r.openChildren ?? 0),
        canChange: canEditTask && r.canChange === true,
      };
    }),
  };
}

async function formatBoardOpenTasks(
  acc: number,
  open: readonly OpenCardRow[],
  viewer?: Viewer,
): Promise<ReleaseOpenTask[]> {
  const slice = open.slice(0, MAX_PREVIEW_OPEN_TASKS);
  if (!slice.length) return [];
  const ids = slice.map((t) => Number(t.id));
  const [keys, titles] = await Promise.all([
    projectKeysOfRecords(ids, acc),
    viewer
      ? visibleProjectTitles(viewer, slice.map((t) => (t.projectId == null ? null : Number(t.projectId))))
      : Promise.resolve(new Map<number, string>()),
  ]);
  const keyOf = taskKeyFormatter(keys);
  return slice.map((t) => {
    const id = Number(t.id);
    const pid = t.projectId == null ? null : Number(t.projectId);
    return {
      id,
      key: keyOf(id),
      title: t.title,
      statusKey: t.statusKey,
      statusName: t.statusName ?? null,
      projectName: pid != null ? titles.get(pid) ?? null : null,
      assigneeName: t.assigneeName ?? null,
      viaBoard: true,
      openChildren: Number(t.openChildren ?? 0),
      canChange: t.canChange === true,
    };
  });
}

/** Предпросмотр закрытия релиза: открытые задачи и варианты досок для переноса. */
export async function previewReleaseClose(boardId: number, viewer?: Viewer): Promise<ReleaseClosePreview> {
  const run = async (): Promise<ReleaseClosePreview> => {
    const acc = await accountId();
    if (viewer) await assertMayClose(pool, boardId, await boardManageRefusal(boardId, viewer), viewer);
    const board = await loadBoardHead(pool, acc, boardId);
    const { open } = await loadBoardCardsForRelease(pool, acc, boardId, viewer);
    const [targetOptions, openTasks, release] = await Promise.all([
      listTargetOptions(acc, boardId, board.projectId == null ? null : Number(board.projectId), viewer),
      formatBoardOpenTasks(acc, open, viewer),
      viewer ? readReleases(viewer, { boardIds: [boardId] }).then((list) => list[0]) : Promise.resolve(undefined),
    ]);
    const [targets, releaseOpenTasks] = release && viewer
      ? await Promise.all([carryTargets(release, viewer), loadVisibleOpenReleaseTasks(acc, release, viewer)])
      : [[], { tasks: [], truncated: false }];
    const effectiveTargetOptions: ReleaseTargetOption[] = release && viewer
      ? targets.map((t) => ({
          id: t.boardId,
          name: t.name,
          kind: 'milestones',
          projectId: t.productId,
          projectName: t.productName,
        }))
      : targetOptions;
    return {
      boardId: Number(board.id),
      boardName: board.name,
      openCount: open.length,
      openTasks,
      openTasksTruncated: open.length > MAX_PREVIEW_OPEN_TASKS,
      targetOptions: effectiveTargetOptions,
      release: release && viewer ? {
        id: release.id,
        version: release.version,
        openVisible: release.total - release.closed,
        openTasks: releaseOpenTasks.tasks,
        openTasksTruncated: releaseOpenTasks.truncated,
        targets: targets.map(({ id, boardId: board_, name, version }) => ({ id, boardId: board_, name, version })),
      } : null,
    };
  };
  return viewer ? runWithActorPermissions(viewer.userId, run) : run();
}

const releaseLabel = (r: Pick<ReleaseHead, 'name' | 'version'>): string =>
  (r.version ? `${r.name} · ${r.version}` : r.name);

async function moveBoardCardToTarget(
  c: Db,
  acc: number,
  sourceBoardId: number,
  sourceBoardName: string,
  sourceProjectId: number | null,
  taskId: number,
  dest: CarryoverBoardTarget,
  nextReleaseName: string,
  actorId: number,
): Promise<boolean> {
  const recRow = (await c.query<{ id: number | string; data: Record<string, unknown> | null }>(
    `SELECT id, data FROM records WHERE id = $1 AND account_id = $2 AND deleted_at IS NULL FOR UPDATE`,
    [taskId, acc],
  )).rows[0];
  if (!recRow) return false;

  if (sourceProjectId !== dest.projectId) {
    await assertSafeProjectDetach(c, sourceBoardId, taskId, dest.projectId);
    if (sourceProjectId !== null) {
      // Задачи с project_id IS NULL могут наследовать приватность только от исходной доски:
      // закрепляем исходный закрытый проект на записи до снятия с доски (как detachFromBoard / applyBoardPatch).
      await c.query(
        `UPDATE records r SET project_id = b.project_id, updated_at = now()
           FROM record_locations l JOIN boards b ON b.id = l.board_id
          WHERE r.id = $2 AND l.record_id = r.id AND l.board_id = $3
            AND b.account_id = $1 AND r.account_id = $1
            AND r.project_id IS NULL AND b.project_id IS NOT NULL
            AND b.project_id IS DISTINCT FROM $4::bigint
            AND NOT (${projectVisibilitySql('b.project_id', 'NULL')})`,
        [acc, taskId, sourceBoardId, dest.projectId],
      );
    }
  }

  const srcLoc = (await c.query<{ isPrimary: boolean }>(
    `DELETE FROM record_locations WHERE record_id = $1 AND board_id = $2 AND account_id = $3
     RETURNING is_primary AS "isPrimary"`,
    [taskId, sourceBoardId, acc],
  )).rows[0];
  const wasPrimary = srcLoc?.isPrimary === true;

  const existingTarget = (await c.query<{ isPrimary: boolean }>(
    `SELECT is_primary AS "isPrimary" FROM record_locations
      WHERE record_id = $1 AND board_id = $2 AND account_id = $3`,
    [taskId, dest.boardId, acc],
  )).rows[0];
  const otherPrimary = (await c.query(
    `SELECT 1 FROM record_locations WHERE record_id = $1 AND is_primary LIMIT 1`,
    [taskId],
  )).rowCount ?? 0;
  const nextPrimary = wasPrimary || existingTarget?.isPrimary === true || otherPrimary === 0;

  await c.query(
    `INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank, is_primary)
     VALUES ($1, $2, $3, $4, 0, $5)
     ON CONFLICT (record_id, board_id)
     DO UPDATE SET column_id = EXCLUDED.column_id, is_primary = EXCLUDED.is_primary`,
    [acc, taskId, dest.boardId, dest.columnId, nextPrimary],
  );

  const data = (recRow.data ?? {}) as Record<string, unknown>;
  const hasFixed = typeof data.fixedInRelease === 'string'
    ? data.fixedInRelease.trim().length > 0
    : data.fixedInRelease != null;
  const hasRelease = typeof data.release === 'string'
    ? data.release.trim().length > 0
    : data.release != null;
  if ((hasFixed || hasRelease) && nextReleaseName) {
    const nextData: Record<string, unknown> = {
      ...data,
      ...(hasFixed ? { fixedInRelease: nextReleaseName } : {}),
      ...(hasRelease ? { release: nextReleaseName } : {}),
    };
    await c.query(
      `UPDATE records SET data = $1::jsonb, updated_at = now() WHERE id = $2 AND account_id = $3`,
      [JSON.stringify(nextData), taskId, acc],
    );
  }

  await c.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload)
     VALUES ($1, $2, 'system', $3, $4::jsonb)`,
    [
      taskId,
      actorId,
      `перенесена из релиза «${sourceBoardName}» в «${dest.boardName}» при закрытии релиза`,
      JSON.stringify({
        kind: 'release_carryover',
        fromBoardId: sourceBoardId,
        fromBoardName: sourceBoardName,
        toBoardId: dest.boardId,
        toBoardName: dest.boardName,
        columnId: dest.columnId,
      }),
    ],
  );
  return true;
}

/**
 * Закрыть релиз (доску вех) с защитой от открытых задач и опциональными решениями
 * по каждой незакрытой задаче (#427).
 * Без decisions сохраняет полную обратную совместимость с #342 / #386.
 */
export async function closeReleaseBoard(
  boardId: number,
  actorId: number,
  opts: ReleaseCloseOptions = {},
  viewer?: Viewer,
): Promise<BoardResult> {
  if (viewer) {
    return runWithActorPermissions(viewer.userId, () => closeReleaseBoardInContext(boardId, actorId, opts, viewer));
  }
  return closeReleaseBoardInContext(boardId, actorId, opts, viewer);
}

async function closeReleaseBoardInContext(
  boardId: number,
  actorId: number,
  opts: ReleaseCloseOptions = {},
  viewer?: Viewer,
): Promise<BoardResult> {
  const acc = await accountId();
  const refusal = viewer ? await boardManageRefusal(boardId, viewer) : null;
  const board = await loadBoardHead(pool, acc, boardId);
  if (viewer) assertMayRunRelease(refusal, await releaseRowOf(pool, boardId), viewer);
  if (board.closedAt) throw Object.assign(new Error('Релиз уже закрыт'), { status: 400 });

  const release = await releaseToClose(acc, boardId, viewer);
  await assertMayClose(pool, boardId, refusal, viewer);

  const hasDecisions = opts.decisions !== undefined || opts.defaultDecision != null;
  const decisionMap = validateReleaseDecisions(opts.decisions);
  const defaultDecision = validateDefaultReleaseDecision(opts.defaultDecision);
  const canEditTask = viewer ? await can('task', viewer.role, 'edit') : true;
  if (viewer && decisionMap.size > 0) {
    await assertMayDropReleaseTasks(opts.decisions, viewer);
  }
  if (viewer && defaultDecision?.action === 'drop' && !canEditTask) {
    throw Object.assign(new Error('Недостаточно прав: редактирование записей этого типа запрещено'), { status: 403 });
  }

  const projectId = board.projectId == null ? null : Number(board.projectId);
  const visibility = viewer ? await readScopeOf(viewer) : undefined;

  // Целевые релизы продукта (если закрывается релиз продукта).
  const releaseTargets = release && viewer ? await carryTargets(release, viewer) : [];
  const targetRelById = new Map(releaseTargets.map((r) => [r.id, r]));
  const targetRelByBoardId = new Map(releaseTargets.map((r) => [r.boardId, r]));
  const allowedReleaseBoardIds = release ? targetRelByBoardId : undefined;
  const target = await resolveCarryoverTarget(acc, boardId, projectId, opts, viewer, {
    canEditTask,
    allowedBoardIds: allowedReleaseBoardIds,
  });
  const nextRelease = release && viewer
    ? (hasDecisions && opts.carryoverReleaseId === undefined
        ? null
        : await resolveNextRelease(release, opts, viewer))
    : null;

  // Валидируем целевые релизы и доски для каждого решения next_release (в т.ч. defaultDecision) до транзакции.
  const boardTargetsById = new Map<number, CarryoverBoardTarget>();
  if (target) boardTargetsById.set(target.boardId, target);
  const ensureBoardTarget = async (destBoardId: number): Promise<CarryoverBoardTarget> => {
    const existing = boardTargetsById.get(destBoardId);
    if (existing) return existing;
    const resolved = await resolveCarryoverTarget(
      acc,
      boardId,
      projectId,
      { carryoverBoardId: destBoardId },
      viewer,
      { canEditTask, allowedBoardIds: allowedReleaseBoardIds },
    );
    if (!resolved) throw Object.assign(new Error('Доска для переноса не найдена'), { status: 400 });
    boardTargetsById.set(resolved.boardId, resolved);
    return resolved;
  };
  if (nextRelease) await ensureBoardTarget(nextRelease.boardId);

  const validateNextReleaseDecision = async (
    d: Pick<ReleaseCloseDecisionInput, 'action' | 'targetReleaseId' | 'targetBoardId'>,
  ): Promise<void> => {
    if (d.action !== 'next_release') return;
    if (release) {
      if (d.targetBoardId != null) {
        await ensureBoardTarget(d.targetBoardId);
        // #491: для релиза продукта перенос допустим только на открытый релиз того же продукта
        // (до транзакции, без зависимости от существования скрытых задач).
        if (!targetRelByBoardId.has(d.targetBoardId)) {
          throw Object.assign(new Error('Релиз для переноса не найден или уже закрыт'), { status: 400 });
        }
      }
      if (d.targetReleaseId != null) {
        const destRel = targetRelById.get(d.targetReleaseId);
        if (!destRel) throw Object.assign(new Error('Релиз для переноса не найден или уже закрыт'), { status: 400 });
        if (d.targetBoardId != null && d.targetBoardId !== destRel.boardId) {
          throw Object.assign(new Error('Релиз для переноса не найден или уже закрыт'), { status: 400 });
        }
        await ensureBoardTarget(destRel.boardId);
      } else if (d.targetBoardId != null) {
        // Уже проверено выше через ensureBoardTarget и проверку принадлежности открытому релизу продукта.
      } else if (nextRelease) {
        await ensureBoardTarget(nextRelease.boardId);
      } else if (!target || !targetRelByBoardId.has(target.boardId)) {
        throw Object.assign(new Error('Выберите следующий релиз для переноса задачи'), { status: 400 });
      }
    } else if (d.targetBoardId != null) {
      await ensureBoardTarget(d.targetBoardId);
    } else if (!target) {
      throw Object.assign(new Error('Выберите доску для переноса задачи'), { status: 400 });
    }
  };

  for (const d of decisionMap.values()) {
    await validateNextReleaseDecision(d);
  }
  if (defaultDecision) {
    await validateNextReleaseDecision(defaultDecision);
  }

  const effectiveDecisionFor = (taskId: number): ReleaseCloseDecisionInput | null => {
    const explicit = decisionMap.get(taskId);
    if (explicit) return explicit;
    if (!defaultDecision) return null;
    return { recordId: taskId, ...defaultDecision };
  };

  const destBoardForCard = (taskId: number): CarryoverBoardTarget | null => {
    const d = effectiveDecisionFor(taskId);
    if (d) {
      if (d.action !== 'next_release') return null;
      if (d.targetBoardId != null) return boardTargetsById.get(d.targetBoardId) ?? null;
      if (release) {
        const relId = d.targetReleaseId ?? nextRelease?.id ?? null;
        if (relId != null) {
          const rel = targetRelById.get(relId);
          if (rel) return boardTargetsById.get(rel.boardId) ?? null;
        }
      }
      return target;
    }
    if (target) return target;
    if (!opts.forceLeaveOpen && hasDecisions && release && nextRelease) return boardTargetsById.get(nextRelease.boardId) ?? null;
    return null;
  };

  const targetOptions = target || opts.forceLeaveOpen ? [] : await listTargetOptions(acc, boardId, projectId, viewer);
  const assertAllPlaced = (cards: readonly OpenCardRow[]): void => {
    if (!cards.length || opts.forceLeaveOpen) return;
    const unplaced = cards.filter((card) => {
      const id = Number(card.id);
      const d = effectiveDecisionFor(id);
      if (d) return d.action === 'next_release' && destBoardForCard(id) === null;
      return destBoardForCard(id) === null;
    });
    if (!unplaced.length) return;
    throw new ReleaseOpenTasksError(
      unplaced.length,
      unplaced.slice(0, 20).map((t) => ({ id: Number(t.id), title: t.title, statusName: t.statusName ?? null })),
      targetOptions,
    );
  };
  assertAllPlaced((await loadBoardCardsForRelease(pool, acc, boardId, viewer, visibility)).open);

  const explicitCarryName = (typeof opts.carryoverRelease === 'string' && opts.carryoverRelease.trim())
    ? opts.carryoverRelease.trim().slice(0, 120)
    : '';

  const allBoardIdsToLock = [
    ...new Set([
      boardId,
      ...(nextRelease ? [nextRelease.boardId] : []),
      ...(target ? [target.boardId] : []),
      ...boardTargetsById.keys(),
    ]),
  ];

  const result = await tx(async (c) => {
    // Все доски — в порядке номеров: два встречных закрытия не заблокируют друг друга.
    const boards = (await c.query<{ id: number | string; closedAt: Date | string | null }>(
      `SELECT id, closed_at AS "closedAt" FROM boards
        WHERE id = ANY($1::bigint[]) AND account_id = $2 AND archived_at IS NULL ORDER BY id FOR UPDATE`,
      [allBoardIdsToLock, acc],
    )).rows;
    const locked = boards.find((b) => Number(b.id) === boardId);
    if (!locked) throw Object.assign(new Error('Доска не найдена'), { status: 404 });
    if (locked.closedAt) throw Object.assign(new Error('Релиз уже закрыт'), { status: 400 });
    for (const destId of allBoardIdsToLock) {
      if (destId === boardId) continue;
      if (!boards.some((b) => Number(b.id) === destId && !b.closedAt)) {
        const isRelBoard = releaseTargets.some((r) => r.boardId === destId) || nextRelease?.boardId === destId;
        throw Object.assign(
          new Error(isRelBoard ? 'Релиз для переноса уже закрыт — выберите другой' : 'Доска для переноса уже закрыта — выберите другую'),
          { status: 409 },
        );
      }
    }
    // Доску держим: ответственного за это время могли сменить.
    await assertMayClose(c, boardId, refusal, viewer);

    // Все задачи релиза — сразу и по порядку номеров, до первой правки: иначе закрытие и
    // перенос задачи в другой релиз запрут друг друга или поставят её в два релиза.
    if (release) {
      await lockReleaseTasks(c, [boardId]);
      if (decisionMap.size > 0) {
        await c.query(
          'SELECT id FROM records WHERE account_id = $1 AND id = ANY($2::bigint[]) ORDER BY id FOR UPDATE',
          [acc, [...decisionMap.keys()]],
        );
      }
    } else if (defaultDecision || decisionMap.size > 0) {
      await c.query(
        `SELECT r.id FROM records r
          WHERE r.account_id = $1
            AND (
              ($2::boolean AND r.id IN (SELECT l.record_id FROM record_locations l WHERE l.account_id = $1 AND l.board_id = $3))
              OR r.id = ANY($4::bigint[])
            )
          ORDER BY r.id FOR UPDATE`,
        [acc, defaultDecision != null, boardId, [...decisionMap.keys()]],
      );
    }

    // Карточки читаем под блокировкой: пока человек отвечал, на доску могли поставить ещё одну.
    const { all, open, doneColumns } = await loadBoardCardsForRelease(c, acc, boardId, viewer, visibility);
    assertAllPlaced(open);
    const isDone = (card: OpenCardRow): boolean =>
      card.statusKey !== 'cancelled' && (doneColumns.has(Number(card.columnId)) || card.statusActive === false);
    const pointsOf = (cards: readonly OpenCardRow[]): number => cards.reduce((sum, card) => sum + Number(card.estimate ?? 0), 0);
    const totalPoints = pointsOf(all);
    const donePoints = pointsOf(all.filter(isDone));
    const totalCards = all.length;
    const doneCards = all.filter(isDone).length;

    // Для релиза продукта заранее читаем полный состав и связи dev_release_tasks под блокировкой.
    interface CompTask {
      id: number;
      title: string;
      parentId: number | null;
      isOpen: boolean;
      isCancelled: boolean;
      isDuplicate: boolean;
      isDeleted: boolean;
      onReleaseBoard: boolean;
      isVisible: boolean;
      canChange: boolean;
    }
    const compTasks: CompTask[] = [];
    const linkedSet = new Set<number>();
    let releaseDoneCount = doneCards;
    if (release) {
      const [compPairs, linkedRows] = await Promise.all([
        compositionOf([{ id: release.id, closedAt: null }], acc, c),
        c.query<{ record_id: string }>(
          'SELECT record_id FROM dev_release_tasks WHERE account_id = $1 AND release_id = $2 AND removed_at IS NULL',
          [acc, release.id],
        ),
      ]);
      for (const lr of linkedRows.rows) linkedSet.add(Number(lr.record_id));
      const compIds = [...new Set([...compPairs.map((p) => p.recordId), ...linkedSet])];
      if (compIds.length > 0) {
        const compParams: unknown[] = [acc, compIds, boardId];
        const compScope = viewer ? recordReadScopeSql(viewer, compParams, visibility) : '';
        const compVisibleExpr = compScope.trim() ? `(TRUE ${compScope})` : 'TRUE';
        const compCanChangeExpr = viewer ? canChangeCardSql(viewer, compParams) : 'TRUE';
        const { rows: compMeta } = await c.query<{
          id: string;
          title: string;
          parentId: string | null;
          isOpen: boolean;
          isCancelled: boolean;
          isDuplicate: boolean;
          isDeleted: boolean;
          onReleaseBoard: boolean;
          isVisible: boolean;
          canChange: boolean;
        }>(
          `SELECT r.id, r.title, r.parent_id AS "parentId",
                  ${RECORD_OPEN_SQL} AS "isOpen",
                  COALESCE(s.key = 'cancelled', false) AS "isCancelled",
                  NOT ${NOT_DUPLICATE_SQL} AS "isDuplicate",
                  r.deleted_at IS NOT NULL AS "isDeleted",
                  EXISTS (
                    SELECT 1 FROM record_locations rl
                     WHERE rl.account_id = $1 AND rl.board_id = $3 AND rl.record_id = r.id
                  ) AS "onReleaseBoard",
                  (${compVisibleExpr}) AS "isVisible",
                  (${compCanChangeExpr}) AS "canChange"
             FROM records r
             JOIN object_types t ON t.id = r.object_type_id AND t.key = 'task'
             LEFT JOIN statuses s ON s.id = r.status_id
            WHERE r.account_id = $1 AND r.id = ANY($2::bigint[])
            ORDER BY r.id`,
          compParams,
        );
        for (const r of compMeta) {
          compTasks.push({
            id: Number(r.id),
            title: r.title,
            parentId: r.parentId == null ? null : Number(r.parentId),
            isOpen: r.isOpen === true,
            isCancelled: r.isCancelled === true,
            isDuplicate: r.isDuplicate === true,
            isDeleted: r.isDeleted === true,
            onReleaseBoard: r.onReleaseBoard === true,
            isVisible: r.isVisible === true,
            canChange: canEditTask && r.isVisible === true && r.canChange === true,
          });
        }
        const compSet = new Set(compPairs.map((p) => p.recordId));
        releaseDoneCount = compTasks.filter(
          (t) => compSet.has(t.id) && !t.isDeleted && !t.isDuplicate && !t.isOpen && !t.isCancelled,
        ).length;
      } else {
        releaseDoneCount = 0;
      }
    }

    const snapshotDecisions: ReleaseCloseDecisionRecord[] = [];
    const recordedIds = new Set<number>();
    const movedCardToBoard = new Map<number, number>();
    let carriedCount = 0;

    // Шаг 1: открытые карточки на самой доске релиза.
    for (const task of open) {
      const taskId = Number(task.id);
      const explicit = decisionMap.get(taskId);
      const d = explicit ?? (defaultDecision ? { recordId: taskId, ...defaultDecision } : undefined);
      if (d?.action === 'drop') {
        if (!explicit && viewer && !task.canChange) {
          throw Object.assign(new Error(tr('Нет права менять задачу «{v0}»', { v0: task.title })), { status: 403 });
        }
        await dropTaskFromRelease(c, acc, release?.id ?? null, board.name, d, actorId, viewer);
        snapshotDecisions.push({
          recordId: taskId,
          title: task.title,
          action: 'drop',
          dropReason: d.dropReason,
          ...(d.dropNote ? { dropNote: d.dropNote } : {}),
        });
        recordedIds.add(taskId);
        continue;
      }
      if (d?.action === 'backlog') {
        await detachBoardCardToBacklog(c, acc, boardId, board.name, taskId, actorId);
        if (release && linkedSet.has(taskId)) {
          await moveLinkedTasksOnReleaseClose(c, acc, release.id, null, [taskId], actorId);
        }
        snapshotDecisions.push({ recordId: taskId, title: task.title, action: 'backlog' });
        recordedIds.add(taskId);
        continue;
      }
      const dest = destBoardForCard(taskId);
      if (dest) {
        const nextName = explicitCarryName || dest.boardName;
        const moved = await moveBoardCardToTarget(c, acc, boardId, board.name, projectId, taskId, dest, nextName, actorId);
        if (moved) {
          carriedCount += 1;
          movedCardToBoard.set(taskId, dest.boardId);
          let destRelId: number | null = null;
          let destRelName: string | null = null;
          if (release) {
            const boardRel = targetRelByBoardId.get(dest.boardId) ?? null;
            const receiverRelId = d?.targetReleaseId
              ?? (d?.targetBoardId != null ? (boardRel?.id ?? null) : (boardRel?.id ?? nextRelease?.id ?? null));
            destRelId = receiverRelId;
            const relObj = receiverRelId != null ? targetRelById.get(receiverRelId) ?? null : null;
            destRelName = relObj ? releaseLabel(relObj) : null;
            if (linkedSet.has(taskId)) {
              await moveLinkedTasksOnReleaseClose(c, acc, release.id, receiverRelId, [taskId], actorId);
            } else if (receiverRelId !== null) {
              await markCarried(c, release.id, receiverRelId, [taskId], actorId);
            }
          }
          snapshotDecisions.push({
            recordId: taskId,
            title: task.title,
            action: 'next_release',
            ...(destRelId != null ? { targetReleaseId: destRelId } : {}),
            ...(destRelName != null ? { targetReleaseName: destRelName } : {}),
            targetBoardId: dest.boardId,
          });
          recordedIds.add(taskId);
        }
      } else if (opts.forceLeaveOpen) {
        // #491: карточка явно оставлена открытой на закрытой доске — шаг 2 не должен логировать возврат в бэклог.
        recordedIds.add(taskId);
      }
    }

    // Шаг 2: остальные незакрытые задачи релиза продукта (связи dev_release_tasks и подзадачи вех).
    if (release) {
      const applyDefaultToHidden = opts.carryoverReleaseId === undefined && defaultDecision?.action !== 'drop';
      for (const task of compTasks) {
        if (recordedIds.has(task.id) || task.isDeleted || task.isDuplicate || !task.isOpen) continue;
        // Скрытые задачи не могут адресоваться индивидуально через decisions[] (HIGH-1).
        const explicit = task.isVisible ? decisionMap.get(task.id) : undefined;
        // #491: открытая карточка на закрываемой доске, оставленная при forceLeaveOpen: true (в т.ч. скрытая),
        // не должна получать ложный возврат в бэклог или привязку к следующему релизу.
        if (opts.forceLeaveOpen && task.onReleaseBoard && !explicit) {
          recordedIds.add(task.id);
          continue;
        }
        // #660: массовое правило defaultDecision с action='drop' действует только на видимые задачи с правом правки.
        const d: ReleaseCloseDecisionInput | undefined = explicit
          ?? (defaultDecision && (task.isVisible || applyDefaultToHidden)
            ? { recordId: task.id, ...defaultDecision }
            : undefined);
        const parentMovedBoard = task.parentId != null ? movedCardToBoard.get(task.parentId) ?? null : null;
        const parentDestRelId = parentMovedBoard != null ? (targetRelByBoardId.get(parentMovedBoard)?.id ?? null) : null;
        const effectiveAction = d?.action ?? (parentDestRelId != null || nextRelease != null ? 'next_release' : 'backlog');

        if (effectiveAction === 'drop') {
          if (!explicit && viewer && !task.canChange) {
            throw Object.assign(new Error(tr('Нет права менять задачу «{v0}»', { v0: task.title })), { status: 403 });
          }
          await dropTaskFromRelease(c, acc, release.id, board.name, d!, actorId, viewer);
          snapshotDecisions.push({
            recordId: task.id,
            title: task.title,
            action: 'drop',
            dropReason: d!.dropReason,
            ...(d!.dropNote ? { dropNote: d!.dropNote } : {}),
          });
        } else if (effectiveAction === 'backlog') {
          if (linkedSet.has(task.id)) {
            await moveLinkedTasksOnReleaseClose(c, acc, release.id, null, [task.id], actorId);
          } else {
            await c.query(
              `INSERT INTO record_actions (record_id, author_id, type, text, payload)
               VALUES ($1, $2, 'system', $3, $4::jsonb)`,
              [
                task.id,
                actorId,
                `возвращена в бэклог при закрытии релиза «${board.name}»`,
                JSON.stringify({ kind: 'release_close_backlog', fromBoardId: boardId, fromBoardName: board.name }),
              ],
            );
          }
          snapshotDecisions.push({ recordId: task.id, title: task.title, action: 'backlog' });
        } else {
          // #491: учитываем d.targetBoardId среди открытых релизов того же продукта.
          const boardDestRelId = d?.targetBoardId != null
            ? (targetRelByBoardId.get(d.targetBoardId)?.id ?? null)
            : null;
          if (d?.targetBoardId != null && d.targetReleaseId == null && boardDestRelId === null) {
            throw Object.assign(new Error('Релиз для переноса не найден или уже закрыт'), { status: 400 });
          }
          const fallbackTargetRelId = target ? (targetRelByBoardId.get(target.boardId)?.id ?? null) : null;
          const destRelId = d?.targetReleaseId ?? boardDestRelId ?? parentDestRelId ?? nextRelease?.id ?? fallbackTargetRelId;
          if (destRelId === null) {
            throw Object.assign(new Error('Выберите следующий релиз для переноса задачи'), { status: 400 });
          }
          const destRel = targetRelById.get(destRelId) ?? null;
          if (linkedSet.has(task.id)) {
            await moveLinkedTasksOnReleaseClose(c, acc, release.id, destRelId, [task.id], actorId);
          } else if (parentDestRelId === destRelId) {
            await markCarried(c, release.id, destRelId, [task.id], actorId);
          } else {
            await attachSubtaskToNextRelease(c, acc, release.id, destRelId, [task.id], actorId);
          }
          snapshotDecisions.push({
            recordId: task.id,
            title: task.title,
            action: 'next_release',
            targetReleaseId: destRelId,
            ...(destRel ? { targetReleaseName: releaseLabel(destRel), targetBoardId: destRel.boardId } : {}),
          });
        }
        recordedIds.add(task.id);
      }
    }

    const res = await c.query<Omit<BoardResult, 'name'>>(
      `INSERT INTO board_results
         (board_id, account_id, closed_by, planned_points, done_points,
          planned_cards, done_cards, carried_cards, goal_achieved)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       -- Итог остаётся от прошлого закрытия, если доску вернули из архива: пишем новый.
       ON CONFLICT (board_id) DO UPDATE SET
         closed_at = now(), closed_by = EXCLUDED.closed_by, planned_points = EXCLUDED.planned_points,
         done_points = EXCLUDED.done_points, planned_cards = EXCLUDED.planned_cards, done_cards = EXCLUDED.done_cards,
         carried_cards = EXCLUDED.carried_cards, goal_achieved = EXCLUDED.goal_achieved
       RETURNING board_id AS "boardId", closed_at AS "closedAt",
                 planned_points::float8 AS "plannedPoints",
                 done_points::float8 AS "donePoints",
                 planned_cards AS "plannedCards", done_cards AS "doneCards",
                 carried_cards AS "carriedCards", goal_achieved AS "goalAchieved"`,
      [boardId, acc, actorId, totalPoints, donePoints, totalCards, doneCards, carriedCount, opts.goalAchieved ?? null],
    );
    await c.query(
      `UPDATE boards SET closed_at = now(), updated_at = now() WHERE id = $1 AND account_id = $2`,
      [boardId, acc],
    );
    const row = res.rows[0]!;
    const closedAtIso = new Date(row.closedAt).toISOString();
    // Выпуск — это закрытие с итогом. Архив доски даты выпуска не ставит (GitLab #392).
    if (release) {
      const snapshot: ReleaseCloseDecisionsSnapshot = {
        decisions: snapshotDecisions,
        summary: {
          done: releaseDoneCount,
          movedToNext: snapshotDecisions.filter((x) => x.action === 'next_release').length,
          returnedToBacklog: snapshotDecisions.filter((x) => x.action === 'backlog').length,
          dropped: snapshotDecisions.filter((x) => x.action === 'drop').length,
        },
        closedAt: closedAtIso,
        closedBy: actorId,
      };
      await c.query(
        'UPDATE dev_releases SET released_at = now(), close_decisions = $2::jsonb, updated_at = now() WHERE id = $1',
        [release.id, JSON.stringify(snapshot)],
      );
    }
    return {
      boardId: Number(row.boardId),
      name: board.name,
      closedAt: closedAtIso,
      plannedPoints: Number(row.plannedPoints),
      donePoints: Number(row.donePoints),
      plannedCards: Number(row.plannedCards),
      doneCards: Number(row.doneCards),
      carriedCards: Number(row.carriedCards),
      goalAchieved: row.goalAchieved ?? null,
    };
  });

  if (release) {
    try {
      const label = [release.version, release.name].filter(Boolean).join(' · ');
      await notifyProductSubscribers(
        acc,
        release.productId,
        `Вышел релиз «${release.productName}»: ${label}`,
        actorId,
      );
    } catch (err) {
      releaseCloseLg.warn({ err, releaseId: release.id }, 'не удалось уведомить подписчиков о выходе релиза');
    }
    try {
      await onReleaseClosedGeneratePublication(
        { ...release, closedAt: result.closedAt },
        actorId,
        viewer,
        { overwriteDraft: false },
      );
    } catch (err) {
      releaseCloseLg.warn({ err, releaseId: release.id }, 'не удалось сформировать черновик «Что нового» и задачи БЗ');
    }
  }
  return result;
}
