// Доски разработки: доски, колонки и размещение записей на них.
//
// Колонка принадлежит доске, а не типу объекта: одна и та же задача стоит на
// нескольких досках и в каждой идёт своим путём. Статус при этом остаётся
// единым для всей системы — его меняет только перенос в ПЕРВИЧНОМ размещении,
// через существующую setStatus со всеми её проверками и событиями.

import type { SprintTaskDecisionInput } from './board-sprints-types.js';
import { pool, tx, type Db } from '../db.js';
import { gitCardSummaries, type CardGit } from '../git/card-summary.js';
import { normalizeGitMrRules, type GitMrRule } from '../integrations/gitlab-mr-rules.js';
import { accountId, accountTimezone } from '../metamodel.js';
import { recordReadScopeSql, setStatusInTransaction, type Viewer } from '../records.js';
import { settleOpenChildren } from '../records-open-children.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { displayNameSql } from '../user-name.js';
import { boardTaskScopeDefault, resolveTaskViewScope, taskViewScopeSql, type TaskViewOptions } from '../task-view-scope.js';
import {
  assertProjectAccess, assertProjectScopeChange, getProjectVisibility, notHiddenSql, ownReadScope, projectVisibilitySql, readScopeOf,
  type ReadScope,
} from './project-access.js';
import {
  normalizeTaskComponent, normalizeTaskDiscipline, normalizeTaskEnvironment, normalizeTaskSeverity, zonedDateStart,
  withoutEmoji, type TaskDiscipline, type TaskSeverity,
  t,
} from '@avateam/shared';
import { applySprintDue, localDay } from './sprint-due.js';
import {
  ALREADY_MOVED_CODE, closedTaskConflict, detachFromBoard, matchingColumnName, reopensClosedTask, takesOverStatus,
  type KeptProject, type PlacedTaskStatus,
} from './card-placement.js';
import { escapeLike } from '../sql-like.js';
import { assertCanEditFields, can, visibleDataSql } from '../permissions.js';
import { assertWipRoom } from './wip-limit.js';
import { assertBoardNameFree, assertBoardRenameFree } from './board-name.js';
import { plainName } from './plain-name.js';
import { boardCreateVerdict, boardManageVerdict } from './board-rights.js';
import { isManagerRole } from '../record-rights.js';
import { cardsWord, deleteDecision } from './column-delete.js';
import { assertSprintNotEmptied, assertSprintReady, normalizeCapacity } from './sprint-plan.js';
import { recordProjectHistoryEvent } from './project-history-log.js';
import {
  queryCardBlockers,
  summarizeCardBlockers,
  type CardBlockerEntry,
  type CardBlockerRow,
  type CardBlockerSummary,
} from './cross-project-blockers.js';
import { assertReleaseBoardKept, assertReleasesReturnable, dropStaleReleaseLinks } from './product-release-actions.js';
import { assertReleaseDueKept } from './release-passport.js';
import { visibleProductsOf, type ProductRef } from './products.js';
import { projectLogoUrl } from './project-logo.js';
import { visibleProjectsAmong } from './visible-projects.js';
import { estimateSql } from './estimate-sql.js';

// Снимок и перенос при закрытии спринта относятся ко всей доступной доске.
// Приватный Symbol недоступен HTTP-вводу и сохраняет прежние RBAC-проверки.
const COMPLETE_BOARD_OPERATION = Symbol('complete-board-operation');
type BoardReadOptions = TaskViewOptions & { [COMPLETE_BOARD_OPERATION]?: true };
async function boardTaskScope(viewer: Viewer, opts: BoardReadOptions) {
  return opts[COMPLETE_BOARD_OPERATION]
    ? { mode: 'all' as const, userId: null }
    : resolveTaskViewScope(viewer, { ...opts, taskScope: opts.taskScope ?? boardTaskScopeDefault(viewer) });
}

/**
 * Вид доски. 'milestones' — «Вехи» (жучок №245): карточка — веха, её
 * подзадачи — задачи вехи; колонки те же, отличается экран.
 */
export type BoardKind = 'standard' | 'sprint' | 'milestones';
export type ColumnStage = 'backlog' | 'active' | 'waiting' | 'review' | 'done' | 'cancelled';
/** Шкала оценки карточек на доске: свободное число, Фибоначчи или футболки XS–XL (GitLab #156). */
export type EstimateScale = 'number' | 'fibonacci' | 'tshirt';
export const ESTIMATE_SCALES: readonly EstimateScale[] = ['number', 'fibonacci', 'tshirt'];

export interface BoardColumn {
  id: number;
  name: string;
  color: string | null;
  position: number;
  statusKey: string | null;
  stage: ColumnStage;
  wipLimit: number | null;
  wipMinutes: number | null;
}

export interface Board {
  id: number;
  projectId: number | null;
  /**
   * Название проекта — из записи, а не из имени доски.
   *
   * Раньше проектом был префикс «Проект · Доска», и список слева строился
   * разбором строки: доска без префикса уезжала в общую кучу, даже когда
   * project_id был проставлен правильно. Имя приезжает вместе с доской, чтобы
   * фронту не приходилось догадываться.
   */
  projectName: string | null;
  /** Ключ задач проекта; null — общий AVA. */
  projectTaskKey: string | null;
  /** Адрес логотипа проекта; null — логотипа нет (GitLab #372). */
  projectLogoUrl: string | null;
  projectKind: 'internal' | 'external' | null;
  /** Проект, в который входит проект доски; null — верхний уровень или родитель смотрящему не виден. */
  projectParentId: number | null;
  /** Проект отмечен как «сам продукт» (GitLab #386). */
  projectIsProduct: boolean;
  /** Продукт, в который входит проект доски (у самого продукта — он сам); null — его нет или он смотрящему не виден. */
  projectProduct: ProductRef | null;
  /** Доска — релиз продукта; null — обычная доска. Внешнему участнику не отдаётся. */
  release: { id: number; version: string | null } | null;
  projectVisibilityMode?: 'all' | 'private' | 'selected';
  projectCanManageVisibility?: boolean;
  /**
   * Вправе ли смотрящий настраивать доску: колонки, WIP, автоматизацию, архив,
   * закрытие спринта (GitLab #133, board-rights.ts). Интерфейс прячет по нему
   * кнопки управления; сервер проверяет каждое действие сам.
   */
  canManage?: boolean;
  name: string;
  kind: BoardKind;
  startsOn: string | null;
  endsOn: string | null;
  goal: string | null;
  /** Ёмкость доски-спринта в очках; null — не указана (GitLab #391). */
  capacity: number | null;
  position: number;
  closedAt: string | null;
  /**
   * Двигать ли карточку самой, когда у задачи сменился статус.
   *
   * Выключается там, где у команды свой маршрут работы: «Found bugs» →
   * «Reviewed bugs» → «Need to check». Автоматический переезд в первую
   * колонку с тем же статусом такую раскладку ломает (жучок №55).
   */
  moveOnStatus: boolean;
  /** Автоматически закрывать родителя, когда закрыты все его подзадачи (GitLab #334). */
  autoCloseParent: boolean;
  /** Автоматически закрывать открытые подзадачи при закрытии родителя (GitLab #334). */
  autoCloseChildren: boolean;
  /** Шкала оценки задач доски: число / Фибоначчи / размеры XS–XL (GitLab #156). */
  estimateScale: EstimateScale;
  /** Правила смены статуса задачи по событиям GitLab MR и целевой ветке (GitLab #355). NULL — умолчания. */
  gitMrRules: GitMrRule[] | null;
  /**
   * Незакрытых карточек на доске — счётчик в списке досок, как в Weeek.
   *
   * Считаем работу, которая ещё предстоит: на доске с тремя выполненными и
   * нулём живых задач счётчик обещал «3 задач», человек открывал её и не
   * находил ничего (жучок №56). Выполненные никуда не делись — они видны на
   * самой доске, а в списке нужен остаток.
   */
  cardCount: number;
  /** Все карточки доски, включая выполненные: «0 открытых» при 82 в «Готово» читалось как пустая доска. */
  totalCount: number;
  columns: BoardColumn[];
}

/** Колонки по умолчанию: доска без колонок бесполезна, а придумывать их руками при каждом создании — лишний шаг. */
const DEFAULT_COLUMNS: ReadonlyArray<{ name: string; stage: ColumnStage; statusKey: string | null }> = [
  // У бэклога свой статус, а не пустота: без него карточка, вернувшаяся из
  // «В работе», оставалась «в работе» — колонка и статус расходились.
  { name: 'Бэклог', stage: 'backlog', statusKey: 'new' },
  { name: 'В работе', stage: 'active', statusKey: 'in_progress' },
  { name: 'На проверке', stage: 'review', statusKey: 'review' },
  { name: 'Готово', stage: 'done', statusKey: 'done' },
];

function toColumn(r: Record<string, unknown>): BoardColumn {
  return {
    id: Number(r.id),
    name: String(r.name),
    color: (r.color as string) ?? null,
    position: Number(r.position),
    statusKey: (r.statusKey as string) ?? null,
    stage: r.stage as ColumnStage,
    wipLimit: r.wipLimit == null ? null : Number(r.wipLimit),
    wipMinutes: r.wipMinutes == null ? null : Number(r.wipMinutes),
  };
}

/** Dropping a private board association must not publish a task from another project. */
export async function assertSafeProjectDetach(
  db: Db, boardId: number, recordId: number | null, destinationProjectId?: number | null,
): Promise<void> {
  const acc = await accountId();
  const unsafe = await db.query(
    `SELECT r.id FROM records r
       JOIN record_locations l ON l.record_id = r.id
       JOIN boards b ON b.id = l.board_id
      WHERE b.id = $1 AND b.account_id = $2 AND r.account_id = $2
        AND ($3::bigint IS NULL OR r.id = $3)
        AND NOT (${projectVisibilitySql('b.project_id', 'NULL')})
        AND r.project_id IS NOT NULL AND r.project_id <> b.project_id
        AND ($4::boolean OR b.project_id IS DISTINCT FROM $5::bigint)
      LIMIT 1`,
    [boardId, acc, recordId, destinationProjectId === undefined, destinationProjectId ?? null]
  );
  if (unsafe.rows.length) throw Object.assign(
    new Error('Перенос изменит видимость задачи. Сначала укажите её исходный проект.'), { status: 400 }
  );
}

/**
 * Хозяин проекта доски — тот же, кому listBoards даёт настраивать доступ
 * проекта: владелец строки project_access, а без неё — автор проекта.
 * Ожидает псевдонимы p (проект) и pa (project_access).
 */
const PROJECT_OWNER_SQL = `(CASE WHEN pa.project_id IS NOT NULL THEN pa.owner_id ELSE p.author_id END)`;

/**
 * Проверяем доступ к самой записи проекта доски, включая права типа и области.
 * Подзапрос ограничен проектами действующих досок, иначе планировщик просматривал
 * все записи аккаунта вместо десятков проектов (жучок №105).
 */
export function readableBoardProjectSql(readScope: string): string {
  return `AND (b.project_id IS NULL OR b.project_id IN (
    SELECT r.id FROM records r
     WHERE r.account_id=$1 AND r.deleted_at IS NULL
       AND r.id IN (SELECT bp.project_id FROM boards bp WHERE bp.account_id = $1 AND bp.archived_at IS NULL)
       ${readScope}
  ))`;
}

/** Доски проекта вместе с колонками. Архивные не отдаём. */
export async function listBoards(projectId?: number | null, viewer?: Viewer, opts: BoardReadOptions = {}): Promise<Board[]> {
  const acc = await accountId();
  const params: unknown[] = [acc];
  let where = 'b.account_id=$1 AND b.archived_at IS NULL';
  if (projectId != null) {
    params.push(projectId);
    where += ` AND b.project_id=$${params.length}`;
  }
  let readScope = '';
  let visibilityFields = '';
  if (viewer) {
    params.push(viewer.userId);
    const userParam = `$${params.length}`;
    // Закрытые проекты и допущенные — списками один раз на запрос (readScopeOf):
    // обход проектов стоял здесь трижды — у досок, у их проектов и у карточек.
    const visibility = await readScopeOf(viewer);
    where += ` AND ${notHiddenSql('b.project_id', visibility.hiddenIds ?? [], params)}`;
    readScope = recordReadScopeSql(viewer, params, visibility);
    where += ' ' + readableBoardProjectSql(readScope);
    params.push(viewer.role === 'owner' || viewer.role === 'admin');
    const managerParam = `$${params.length}::boolean`;
    visibilityFields = `COALESCE(pa.mode, 'all') AS "projectVisibilityMode",
      CASE WHEN pa.project_id IS NOT NULL THEN COALESCE(pa.owner_id = ${userParam}, false)
           ELSE COALESCE(p.author_id = ${userParam}, p.author_id IS NULL AND ${managerParam})
      END AS "projectCanManageVisibility",
      (${managerParam} OR b.created_by IS NOT DISTINCT FROM ${userParam}::bigint
        OR ${PROJECT_OWNER_SQL} IS NOT DISTINCT FROM ${userParam}::bigint) AS "canManage",`;
  }

  const cardScope = viewer ? `${readScope} ${taskViewScopeSql(await boardTaskScope(viewer, opts), params)}` : '';
  const boards = (await pool.query(
    `WITH cards AS MATERIALIZED (
       -- Карточки всех досок одним проходом (≈5 тыс. размещений), а не
       -- подзапросом на каждую доску с полными правилами видимости.
       SELECT l.board_id, (ls.active IS DISTINCT FROM false AND ${NOT_DUPLICATE_SQL}) AS open
         FROM record_locations l
         JOIN records r ON r.id = l.record_id AND r.deleted_at IS NULL AND r.account_id = $1
         LEFT JOIN statuses ls ON ls.id = r.status_id
        WHERE l.board_id IN (SELECT id FROM boards WHERE account_id = $1 AND archived_at IS NULL) ${cardScope}
     ), counts AS (
       SELECT board_id, COUNT(*) FILTER (WHERE open)::int AS open_count, COUNT(*)::int AS total_count
         FROM cards GROUP BY board_id
     )
     SELECT b.id, b.project_id AS "projectId", p.title AS "projectName",
            pk.task_key AS "projectTaskKey",
            pk.logo_hash AS "projectLogoHash",
            pk.parent_project_id AS "projectParentId",
            pk.project_kind AS "projectKind", COALESCE(pk.is_product_root, false) AS "projectIsProduct",
            rel.id AS "releaseId", rel.version AS "releaseVersion",
            ${visibilityFields}
            b.name, b.kind, b.closed_at AS "closedAt", b.move_on_status AS "moveOnStatus",
            b.auto_close_parent AS "autoCloseParent", b.auto_close_children AS "autoCloseChildren",
            b.estimate_scale AS "estimateScale", b.git_mr_rules AS "gitMrRules",
            to_char(b.starts_on, 'YYYY-MM-DD') AS "startsOn",
            to_char(b.ends_on, 'YYYY-MM-DD') AS "endsOn", b.goal, b.capacity::float8 AS capacity, b.position,
            -- Удалённые записи с доски не считаем: размещение переживает мягкое
            -- удаление (deleteRecord только помечает deleted_at), и без этого
            -- условия счётчик обещал карточки, которых на доске уже нет.
            --
            -- Выполненные — тоже: статус с active=false означает, что работа
            -- закончена, и в остатке ей не место. Запись без статуса считаем
            -- незакрытой: неизвестное — не то же самое, что сделанное.
            COALESCE(cc.open_count, 0) AS "cardCount", COALESCE(cc.total_count, 0) AS "totalCount"
       FROM boards b
       LEFT JOIN counts cc ON cc.board_id = b.id
       LEFT JOIN records p ON p.id = b.project_id AND p.account_id = b.account_id
       LEFT JOIN project_code pk ON pk.project_id = b.project_id AND pk.account_id = b.account_id
       LEFT JOIN project_access pa ON pa.project_id = b.project_id AND pa.account_id = b.account_id
       LEFT JOIN dev_releases rel ON rel.board_id = b.id AND rel.account_id = b.account_id
      WHERE ${where} ORDER BY b.position, b.id`,
    params
  )).rows as Record<string, unknown>[];
  if (boards.length === 0) return [];

  const cols = (await pool.query(
    `SELECT id, board_id AS "boardId", name, color, position,
            status_key AS "statusKey", stage, wip_limit AS "wipLimit", wip_minutes AS "wipMinutes"
       FROM board_columns WHERE board_id = ANY($1::bigint[]) ORDER BY position, id`,
    [boards.map((b) => Number(b.id))]
  )).rows as Record<string, unknown>[];

  const byBoard = new Map<number, BoardColumn[]>();
  for (const c of cols) {
    const key = Number(c.boardId);
    byBoard.set(key, [...(byBoard.get(key) ?? []), toColumn(c)]);
  }

  // Родитель и продукт доступа не дают: закрытый от смотрящего не называем и номером.
  const parentOf = (b: Record<string, unknown>): number | null => (b.projectParentId == null ? null : Number(b.projectParentId));
  const nested = boards.filter((b) => parentOf(b) !== null || b.projectIsProduct === true);
  const [parents, products] = viewer && nested.length ? await Promise.all([
    visibleProjectsAmong(viewer, nested.map(parentOf)),
    visibleProductsOf(viewer, nested.map((b) => Number(b.projectId))),
  ]) : [null, null];

  return boards.map((b) => ({
    id: Number(b.id),
    projectId: b.projectId == null ? null : Number(b.projectId),
    projectName: b.projectName == null ? null : String(b.projectName),
    projectTaskKey: b.projectTaskKey == null ? null : String(b.projectTaskKey),
    projectLogoUrl: b.projectId == null ? null : projectLogoUrl(Number(b.projectId), b.projectLogoHash == null ? null : String(b.projectLogoHash)),
    projectKind: b.projectKind === 'internal' || b.projectKind === 'external' ? b.projectKind : null,
    projectParentId: !viewer || parents?.has(parentOf(b) ?? 0) ? parentOf(b) : null,
    projectIsProduct: b.projectIsProduct === true,
    projectProduct: (b.projectId != null && products?.get(Number(b.projectId))) || null,
    release: b.releaseId == null || viewer?.isStaff === false ? null
      : { id: Number(b.releaseId), version: b.releaseVersion == null ? null : String(b.releaseVersion) },
    ...(viewer ? {
      projectVisibilityMode: b.projectVisibilityMode as 'all' | 'private' | 'selected',
      projectCanManageVisibility: b.projectCanManageVisibility === true,
      canManage: b.canManage === true,
    } : {}),
    name: String(b.name),
    kind: b.kind as BoardKind,
    startsOn: b.startsOn == null ? null : String(b.startsOn),
    endsOn: b.endsOn == null ? null : String(b.endsOn),
    goal: (b.goal as string) ?? null,
    capacity: b.capacity == null ? null : Number(b.capacity),
    position: Number(b.position),
    closedAt: b.closedAt ? new Date(String(b.closedAt)).toISOString() : null,
    moveOnStatus: b.moveOnStatus !== false,
    autoCloseParent: b.autoCloseParent === true,
    autoCloseChildren: b.autoCloseChildren === true,
    estimateScale: (b.estimateScale === 'fibonacci' || b.estimateScale === 'tshirt' ? b.estimateScale : 'number') as EstimateScale,
    gitMrRules: normalizeGitMrRules(b.gitMrRules),
    cardCount: Number(b.cardCount ?? 0),
    totalCount: Number(b.totalCount ?? 0),
    columns: byBoard.get(Number(b.id)) ?? [],
  }));
}

export interface BoardInput {
  name: string;
  projectId?: number | null;
  kind?: BoardKind;
  startsOn?: string | null;
  endsOn?: string | null;
  goal?: string | null;
  /** Ёмкость спринта в очках (GitLab #391). */
  capacity?: number | null;
  /** Двигать карточку при смене статуса задачи (жучок №55). */
  moveOnStatus?: boolean;
  /** Автоматически закрывать родителя при закрытии всех подзадач (GitLab #334). */
  autoCloseParent?: boolean;
  /** Автоматически закрывать открытые подзадачи при закрытии родителя (GitLab #334). */
  autoCloseChildren?: boolean;
  /** Шкала оценки задач доски (GitLab #156). */
  estimateScale?: EstimateScale;
  /** Правила автоперехода по событиям GitLab MR и целевой ветке (GitLab #355). */
  gitMrRules?: GitMrRule[] | null;
}

/**
 * Автоперенос карточки по статусу у новой доски включён по умолчанию (GitLab #336).
 *
 * Новые доски рождаются со связью «статус ↔ колонка» (move_on_status = true,
 * миграция 0305), чтобы карточка и статус задачи не расходились. Команда с
 * особым маршрутом колонок может отключить флаг в настройках или автоматизации.
 * Существующие доски миграция не трогает — их переводят пакетным инструментом
 * с предпросмотром (board-move-batch.ts).
 */
export const NEW_BOARD_MOVE_ON_STATUS = true;

/** Создать доску сразу с колонками по умолчанию — одной транзакцией. */
export async function createBoard(input: BoardInput, actorId: number, viewer?: Viewer): Promise<Board> {
  if (viewer && input.projectId != null) await assertProjectAccess(input.projectId, viewer);
  if (viewer) await assertBoardCreate(input.projectId ?? null, viewer);
  const acc = await accountId();
  const name = plainName(input.name);
  const id = await tx(async (c) => {
    await assertBoardNameFree(c, acc, input.projectId ?? null, name);
    // move_on_status пишем явно последним параметром (проверено в board-automation.test.ts).
    const row = (await c.query(
      `INSERT INTO boards (account_id, project_id, name, kind, starts_on, ends_on, goal, position, created_by, estimate_scale, git_mr_rules, auto_close_parent, auto_close_children, capacity, move_on_status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,
               COALESCE((SELECT MAX(position)+1 FROM boards WHERE account_id=$1 AND project_id IS NOT DISTINCT FROM $2), 0),
               $8, $9, $10::jsonb, $11, $12, $13, $14)
       RETURNING id`,
      [acc, input.projectId ?? null, name, input.kind ?? 'standard',
       input.startsOn ?? null, input.endsOn ?? null, input.goal == null ? null : withoutEmoji(input.goal), actorId,
       input.estimateScale ?? 'number',
       input.gitMrRules == null ? null : JSON.stringify(input.gitMrRules),
       input.autoCloseParent === true,
       input.autoCloseChildren === true,
       normalizeCapacity(input.capacity),
       input.moveOnStatus ?? NEW_BOARD_MOVE_ON_STATUS]
    )).rows[0] as { id: number };

    for (const [i, col] of DEFAULT_COLUMNS.entries()) {
      await c.query(
        `INSERT INTO board_columns (account_id, board_id, name, position, stage, status_key)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [acc, row.id, col.name, i, col.stage, col.statusKey]
      );
    }
    return Number(row.id);
  });

  const board = (await listBoards(undefined, viewer)).find((b) => b.id === id);
  if (!board) throw Object.assign(new Error('Доска не найдена'), { status: 404 });
  return board;
}

/** Перенос меняет область видимости доски. Проверяем его до полей формы
 * и повторно при записи, в том числе у клиентов, которые не проходят HTTP. */
export async function assertBoardUpdate(id: number, projectId: number | null | undefined, viewer: Viewer): Promise<void> {
  const managed = await assertBoardManage(id, viewer);
  if (projectId === undefined) return;
  if (projectId != null) await assertProjectAccess(projectId, viewer);

  const current = (await pool.query(
    `SELECT project_id AS "projectId" FROM boards
      WHERE id = $1 AND account_id = $2 AND archived_at IS NULL AND closed_at IS NULL`,
    [id, await accountId()]
  )).rows[0] as { projectId: number | null } | undefined;
  if (!current) throw Object.assign(new Error('Доска не найдена или уже закрыта'), { status: 404 });
  if (current.projectId != null && Number(current.projectId) !== projectId) {
    const visibility = await getProjectVisibility(Number(current.projectId), viewer);
    if (visibility.mode !== 'all' && !visibility.canManage) throw Object.assign(
      new Error('Перенести доску из закрытого проекта может только создатель проекта'), { status: 403 }
    );
    await assertProjectScopeChange(pool, Number(current.projectId), projectId, viewer.userId);
  }
  // Перенос в другой проект — то же, что завести доску там (GitLab #133):
  // доску без проекта видят все, и выносит её туда только администратор.
  if (projectId !== managed.projectId) await assertBoardCreate(projectId, viewer);
}

/**
 * Изменить доску: имя, тип (обычная, спринт, вехи), сроки и цель спринта.
 * Закрытую доску не трогаем — её итог зафиксирован и вошёл в скорость команды.
 */
export async function updateBoard(id: number, patch: Partial<BoardInput>, viewer?: Viewer): Promise<Board> {
  if (viewer) await assertBoardUpdate(id, patch.projectId, viewer);
  await assertReleaseBoardKept(id, patch);
  await tx((c) => applyBoardPatch(c, id, patch, viewer?.userId ?? null));

  const board = (await listBoards(undefined, viewer)).find((b) => b.id === id);
  if (!board) throw Object.assign(new Error('Доска не найдена'), { status: 404 });
  return board;
}

/**
 * Правка доски в чужой транзакции: поля, правила спринта и запись о сдвиге дат в историю
 * проекта. Права проверяет вызывающий. Сроков задач правка дат не меняет.
 */
export async function applyBoardPatch(c: Db, id: number, input: Partial<BoardInput>, actorId: number | null): Promise<void> {
  const patch = { ...input };
  if (patch.name !== undefined) patch.name = plainName(patch.name);
  if (patch.goal != null) patch.goal = withoutEmoji(patch.goal);
  const acc = await accountId();
  const params: unknown[] = [acc, id];
  const sets: string[] = [];
  const set = (col: string, v: unknown): void => {
    params.push(v);
    sets.push(`${col}=$${params.length}`);
  };
  if (patch.name !== undefined) set('name', patch.name);
  // Перенос доски в другой проект. Без этой ветки схема запрос принимала, а
  // доска оставалась на месте: projectId молча терялся по дороге.
  if (patch.projectId !== undefined) set('project_id', patch.projectId);
  if (patch.kind !== undefined) set('kind', patch.kind);
  if (patch.startsOn !== undefined) set('starts_on', patch.startsOn);
  if (patch.endsOn !== undefined) set('ends_on', patch.endsOn);
  if (patch.goal !== undefined) set('goal', patch.goal);
  if (patch.capacity !== undefined) set('capacity', normalizeCapacity(patch.capacity));
  if (patch.moveOnStatus !== undefined) set('move_on_status', patch.moveOnStatus);
  if (patch.autoCloseParent !== undefined) set('auto_close_parent', patch.autoCloseParent);
  if (patch.autoCloseChildren !== undefined) set('auto_close_children', patch.autoCloseChildren);
  if (patch.estimateScale !== undefined) set('estimate_scale', patch.estimateScale);
  if (patch.gitMrRules !== undefined) {
    params.push(patch.gitMrRules == null ? null : JSON.stringify(patch.gitMrRules));
    sets.push(`git_mr_rules=$${params.length}::jsonb`);
  }
  if (!sets.length) throw Object.assign(new Error('Нечего менять'), { status: 400 });
  sets.push('updated_at = now()');

  const tracksDateShift = patch.startsOn !== undefined || patch.endsOn !== undefined;
  // Даты, цель и ёмкость доски-спринта — одно правило на все её правки (GitLab #391).
  const tracksPlan = tracksDateShift || patch.goal !== undefined || patch.capacity !== undefined || patch.kind !== undefined;
  // Имя сверяем с досками того проекта, где доска окажется (GitLab #146).
  await assertBoardRenameFree(c, acc, id, patch);
  // Срок запущенного релиза можно сдвинуть, но не стереть — каким бы путём ни правили доску (GitLab #392).
  if (patch.endsOn === null) await assertReleaseDueKept(c, id);
  const prevBoard = tracksPlan
    ? (await c.query<{
        projectId: number | null;
        name: string;
        kind: BoardKind;
        startsOn: string | null;
        endsOn: string | null;
        goal: string | null;
        capacity: number | null;
      }>(
        `SELECT project_id AS "projectId", name, kind,
                to_char(starts_on, 'YYYY-MM-DD') AS "startsOn",
                to_char(ends_on, 'YYYY-MM-DD') AS "endsOn", goal, capacity::float8 AS capacity
           FROM boards
          WHERE account_id = $1 AND id = $2 AND archived_at IS NULL AND closed_at IS NULL`,
        [acc, id],
      )).rows[0]
    : undefined;
  if (prevBoard && (patch.kind ?? prevBoard.kind) === 'sprint') {
    const next = {
      startsOn: patch.startsOn === undefined ? prevBoard.startsOn : patch.startsOn,
      endsOn: patch.endsOn === undefined ? prevBoard.endsOn : patch.endsOn,
      goal: patch.goal === undefined ? prevBoard.goal : patch.goal,
      capacity: patch.capacity === undefined ? prevBoard.capacity : patch.capacity,
    };
    if (prevBoard.kind === 'sprint') assertSprintNotEmptied(prevBoard, next);
    else assertSprintReady(next);
  }
  if (patch.projectId !== undefined) {
    await assertSafeProjectDetach(c, id, null, patch.projectId);
    // Старые задачи могут наследовать проект только от доски. При переносе
    // доски сохраняем эту связь, чтобы приватные задачи не стали публичными.
    await c.query(
      `UPDATE records r SET project_id = b.project_id
         FROM record_locations l JOIN boards b ON b.id = l.board_id
        WHERE r.id = l.record_id AND b.id = $2 AND b.account_id = $1
          AND r.account_id = $1 AND r.project_id IS NULL AND b.project_id IS NOT NULL
          AND b.project_id IS DISTINCT FROM $3::bigint
          AND b.archived_at IS NULL AND b.closed_at IS NULL`,
      [acc, id, patch.projectId]
    );
  }
  const updated = (await c.query(
    `UPDATE boards SET ${sets.join(', ')}
      WHERE account_id=$1 AND id=$2 AND archived_at IS NULL AND closed_at IS NULL
      RETURNING id`,
    params
  )).rows[0] as { id: number } | undefined;

  if (updated && prevBoard && tracksDateShift) {
    const effectiveProjectId = patch.projectId !== undefined
      ? (patch.projectId ?? null)
      : (prevBoard.projectId == null ? null : Number(prevBoard.projectId));
    const beforeStartsOn = prevBoard.startsOn ?? null;
    const afterStartsOn = patch.startsOn !== undefined ? (patch.startsOn ?? null) : beforeStartsOn;
    const beforeEndsOn = prevBoard.endsOn ?? null;
    const afterEndsOn = patch.endsOn !== undefined ? (patch.endsOn ?? null) : beforeEndsOn;
    if (effectiveProjectId != null && (beforeStartsOn !== afterStartsOn || beforeEndsOn !== afterEndsOn)) {
      await recordProjectHistoryEvent(c, {
        accountId: acc,
        projectId: effectiveProjectId,
        actorId,
        kind: 'milestone_shift',
        payload: {
          boardId: id,
          boardName: patch.name !== undefined ? patch.name.trim() : prevBoard.name,
          boardKind: patch.kind !== undefined ? patch.kind : prevBoard.kind,
          beforeStartsOn,
          afterStartsOn,
          beforeEndsOn,
          afterEndsOn,
        },
      });
    }
  }
  if (!updated) throw Object.assign(new Error('Доска не найдена или уже закрыта'), { status: 404 });
}

/*
 * Общего порядка досок больше нет.
 *
 * Он жил в колонке boards.position и правился из интерфейса перетаскиванием —
 * то есть человек, раскладывавший список под себя, менял его всем сразу
 * (найдено 13.09.2026: доска переехала у другого пользователя). Порядок —
 * отображение, а не данные: теперь он личный и лежит в настройках вида
 * (user_ui_prefs, см. apps/web/src/dev/board-prefs-store.ts).
 *
 * Колонка position осталась: по ней доски выдаются в порядке заведения — это
 * умолчание для тех, кто ничего не двигал.
 */

export async function deleteBoard(id: number, viewer?: Viewer): Promise<boolean> {
  if (viewer) await assertBoardManage(id, viewer);
  const acc = await accountId();
  // Архивируем, а не удаляем: на доске висит история переносов, и стереть её
  // вместе с доской значит потерять данные отчётов.
  const res = await pool.query(
    'UPDATE boards SET archived_at=now() WHERE id=$2 AND account_id=$1 AND archived_at IS NULL',
    [acc, id]
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Перенести запись в колонку.
 *
 * Статус меняется ТОЛЬКО когда двигают первичное размещение и у колонки задана
 * проекция: иначе перенос на вспомогательной доске переписывал бы статус,
 * который видит вся остальная система.
 */
/*
 * Закрытый спринт — только для чтения.
 *
 * После закрытия итог зафиксирован в board_results, а доска оставалась
 * редактируемой: можно было переименовать колонку, поменять WIP-лимит, оценку
 * и перетащить карточку — и «зафиксированный» итог переставал сходиться с тем,
 * что видно на доске.
 */
export async function assertBoardAccess(boardId: number, viewer: Viewer): Promise<void> {
  const acc = await accountId();
  const row = (await pool.query(
    `SELECT project_id AS "projectId" FROM boards
      WHERE id = $1 AND account_id = $2 AND archived_at IS NULL`,
    [boardId, acc]
  )).rows[0] as { projectId: number | null } | undefined;
  if (!row) throw Object.assign(new Error('Доска не найдена'), { status: 404 });
  if (row.projectId != null) {
    try { await assertProjectAccess(Number(row.projectId), viewer); }
    catch (error) {
      if ((error as { status?: number }).status !== 404) throw error;
      throw Object.assign(new Error('Доска не найдена'), { status: 404 });
    }
  }
}

/** Хозяин проекта (PROJECT_OWNER_SQL) одним запросом; null — проекта нет или хозяина нет. */
async function projectOwnerId(projectId: number, acc: number): Promise<number | null> {
  const row = (await pool.query(
    `SELECT ${PROJECT_OWNER_SQL} AS "ownerId"
       FROM records p LEFT JOIN project_access pa ON pa.project_id = p.id AND pa.account_id = p.account_id
      WHERE p.id = $1 AND p.account_id = $2`,
    [projectId, acc]
  )).rows[0] as { ownerId: number | null } | undefined;
  return row?.ownerId == null ? null : Number(row.ownerId);
}

/**
 * Право настраивать доску (GitLab #133, board-rights.ts): сначала доступ —
 * невидимая доска остаётся 404, а не 403, — затем создатель доски, хозяин её
 * проекта или администратор. Возвращает проект доски: он нужен переносу.
 */
export async function assertBoardManage(boardId: number, viewer: Viewer): Promise<{ projectId: number | null }> {
  await assertBoardAccess(boardId, viewer);
  const acc = await accountId();
  const row = (await pool.query(
    `SELECT b.created_by AS "createdBy", b.project_id AS "projectId", ${PROJECT_OWNER_SQL} AS "ownerId"
       FROM boards b
       LEFT JOIN records p ON p.id = b.project_id AND p.account_id = b.account_id
       LEFT JOIN project_access pa ON pa.project_id = b.project_id AND pa.account_id = b.account_id
      WHERE b.id = $1 AND b.account_id = $2`,
    [boardId, acc]
  )).rows[0] as { createdBy: number | null; projectId: number | null; ownerId: number | null } | undefined;
  if (!row) throw Object.assign(new Error('Доска не найдена'), { status: 404 });
  const verdict = boardManageVerdict({
    accountRole: viewer.role,
    actorId: viewer.userId,
    boardCreatedBy: row.createdBy == null ? null : Number(row.createdBy),
    projectOwnerId: row.ownerId == null ? null : Number(row.ownerId),
  });
  if (!verdict.ok) throw Object.assign(new Error(verdict.error), { status: verdict.status });
  return { projectId: row.projectId == null ? null : Number(row.projectId) };
}

/** Право завести доску в проекте (или без проекта) — board-rights.ts. */
export async function assertBoardCreate(projectId: number | null, viewer: Viewer): Promise<void> {
  // Администратору хозяин проекта не нужен — лишний запрос не делаем.
  const owner = projectId == null || isManagerRole(viewer.role) ? null : await projectOwnerId(projectId, await accountId());
  const verdict = boardCreateVerdict({
    accountRole: viewer.role,
    actorId: viewer.userId,
    hasProject: projectId != null,
    projectOwnerId: owner,
  });
  if (!verdict.ok) throw Object.assign(new Error(verdict.error), { status: verdict.status });
}

async function assertBoardOpen(boardId: number, viewer?: Viewer): Promise<void> {
  if (viewer) await assertBoardAccess(boardId, viewer);
  const acc = await accountId();
  const row = (await pool.query(
    'SELECT closed_at AS "closedAt" FROM boards WHERE id = $1 AND account_id = $2 AND archived_at IS NULL',
    [boardId, acc]
  )).rows[0] as { closedAt: Date | null } | undefined;
  if (!row) throw Object.assign(new Error('Доска не найдена'), { status: 404 });
  if (row.closedAt) {
    throw Object.assign(new Error('Спринт закрыт — его итог уже зафиксирован'), { status: 400 });
  }
}

/** Доска колонки: нужна, чтобы проверить закрытость по одному id колонки. */
async function boardIdOfColumn(columnId: number): Promise<number | null> {
  const acc = await accountId();
  const row = (await pool.query(
    'SELECT board_id AS "boardId" FROM board_columns WHERE id = $1 AND account_id = $2',
    [columnId, acc]
  )).rows[0] as { boardId: number } | undefined;
  return row?.boardId ?? null;
}

/** Отсутствующая колонка и колонка недоступной доски неразличимы.
 * При удалении проверяем также пару из URL до проверки управления (#183). */
async function checkedColumnBoard(
  columnId: number, viewer: Viewer, mode: 'view' | 'manage', expectedBoardId?: number,
): Promise<number> {
  const boardId = await boardIdOfColumn(columnId);
  const missing = () => Object.assign(new Error('Колонка не найдена'), { status: 404 });
  if (boardId == null || (expectedBoardId != null && boardId !== expectedBoardId)) throw missing();
  try {
    if (mode === 'manage') await assertBoardManage(boardId, viewer);
    else await assertBoardAccess(boardId, viewer);
  } catch (error) {
    if ((error as { status?: number }).status === 404) throw missing();
    throw error;
  }
  return boardId;
}

export async function assertColumnAccess(columnId: number, viewer: Viewer): Promise<number> {
  return checkedColumnBoard(columnId, viewer, 'view');
}

export async function assertColumnManage(columnId: number, viewer: Viewer, expectedBoardId?: number): Promise<void> {
  await checkedColumnBoard(columnId, viewer, 'manage', expectedBoardId);
}

/** Право создать задачу проверяем до состояния спринта и лимитов колонки. */
export async function assertCardCreate(columnId: number, viewer: Viewer): Promise<number> {
  const boardId = await assertColumnAccess(columnId, viewer);
  if (!(await can('task', viewer.role, 'create'))) {
    throw Object.assign(new Error('Создание записей этого типа запрещено'), { status: 403 });
  }
  return boardId;
}

/** Дополнительные условия размещения. */
export interface MoveOptions {
  /**
   * Перенос незавершённой задачи с закрытого спринта (closeBoard): срок,
   * равный концу старого спринта или уже прошедший, уезжает на конец нового.
   */
  carriedFromBoardId?: number;
  /**
   * Согласие вернуть закрытую задачу в работу, если колонка новой для неё
   * доски сменит статус. Без него сервер отвечает 409 (жучки №148, №158).
   */
  reopen?: boolean;
  /**
   * Согласие закрыть открытые подзадачи вместе с карточкой, если колонка
   * завершит задачу. Без него сервер отвечает 409 open_children (жучок №226).
   */
  closeChildren?: boolean;
  /**
   * Соблюдать WIP-лимит колонки: перенос человеком в полную колонку — 409
   * wip_limit (GitLab #107, wip-limit.ts). Системные переносы его не задают.
   */
  checkWip?: boolean;
  /** Согласие положить карточку сверх WIP-лимита. */
  overWip?: boolean;
  /** Комментарий перехода при смене статуса через перенос карточки (GitLab #153). */
  comment?: string;
  /** Причина возврата с проверки или из закрытых (GitLab #404). */
  returnReason?: import('@avateam/shared').TaskReturnReason;
  returnNote?: string;
}

/** Последний день спринта доски строкой YYYY-MM-DD — без сдвига поясом драйвера. */
async function boardEndsOn(boardId: number, acc: number): Promise<string | null> {
  const row = (await pool.query(
    `SELECT to_char(ends_on, 'YYYY-MM-DD') AS "endsOn" FROM boards WHERE id=$1 AND account_id=$2`,
    [boardId, acc]
  )).rows[0] as { endsOn: string | null } | undefined;
  return row?.endsOn ?? null;
}

export async function moveRecord(
  recordId: number, columnId: number, actorId: number, rank?: number, fromBoardId?: number, viewer?: Viewer,
  opts: MoveOptions = {}
): Promise<{ statusChanged: boolean }> {
  const acc = await accountId();

  const col = (await pool.query(
    `SELECT c.id, c.board_id AS "boardId", c.status_key AS "statusKey", c.stage, c.name AS "columnName",
            c.wip_limit AS "wipLimit", b.project_id AS "projectId", b.name AS "boardName",
            to_char(b.ends_on, 'YYYY-MM-DD') AS "endsOn"
       FROM board_columns c JOIN boards b ON b.id = c.board_id
      WHERE c.id=$1 AND c.account_id=$2`,
    [columnId, acc]
  )).rows[0] as {
    boardId: number; statusKey: string | null; projectId: number | null;
    columnName?: string; boardName?: string; endsOn?: string | null; wipLimit?: number | null;
  } | undefined;
  if (!col) throw Object.assign(new Error('Колонка не найдена'), { status: 404 });
  await assertBoardOpen(col.boardId, viewer);
  if (viewer && fromBoardId != null && fromBoardId !== col.boardId) {
    await assertBoardOpen(fromBoardId, viewer);
  }
  // Срок из спринта (№60681): пояс и конец старого спринта — до транзакции,
  // и только если у доски вообще есть дата окончания.
  const sprint = col.endsOn
    ? {
        timeZone: await accountTimezone(),
        carriedFromEndsOn: opts.carriedFromBoardId != null ? await boardEndsOn(opts.carriedFromBoardId, acc) : null,
      }
    : null;

  return tx(async (c) => {
    // Блокировка записи сериализует переносы: два запроса не должны оставить
    // два главных размещения или удалить уже перенесённую карточку.
    // Статус берём под той же блокировкой: по нему решается, не переоткроет ли
    // постановка закрытую задачу (card-placement.ts).
    const record = await c.query(
      `SELECT r.id, s.key AS "statusKey", s.name AS "statusName", s.active AS "statusActive"
         FROM records r LEFT JOIN statuses s ON s.id = r.status_id
        WHERE r.id=$1 AND r.account_id=$2 AND r.deleted_at IS NULL FOR UPDATE OF r`,
      [recordId, acc]
    );
    if (!record.rowCount) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
    const task = record.rows[0] as PlacedTaskStatus;
    let movedPrimary = false;
    if (fromBoardId != null && fromBoardId !== col.boardId) {
      await assertSafeProjectDetach(c, fromBoardId, recordId, col.projectId);
      const source = await detachFromBoard(c, {
        accountId: acc, boardId: fromBoardId, recordId, actorId, destinationProjectId: col.projectId,
      });
      // Свой код — как у closed_task: экран различает два 409 без разбора текста.
      if (!source.removed) {
        throw Object.assign(new Error('Задача уже перенесена. Обновите карточку и повторите.'), {
          status: 409, code: ALREADY_MOVED_CODE,
        });
      }
      movedPrimary = source.wasPrimary;
    }
    const prev = (await c.query(
      'SELECT is_primary AS "isPrimary", column_id AS "columnId" FROM record_locations WHERE record_id=$1 AND board_id=$2',
      [recordId, col.boardId]
    )).rows[0] as { isPrimary: boolean; columnId: number } | undefined;
    // Перестановка внутри своей колонки лимит не меняет — её не проверяем.
    if (opts.checkWip && !opts.overWip && Number(prev?.columnId) !== Number(columnId)) {
      await assertWipRoom(c, { id: columnId, name: col.columnName ?? '', wipLimit: col.wipLimit ?? null }, recordId);
    }

    // Первое размещение записи становится первичным: до него статус вообще
    // ничем на досках не управлялся.
    const primary = movedPrimary || (prev?.isPrimary ?? !(await c.query(
      'SELECT 1 FROM record_locations WHERE record_id=$1 AND is_primary', [recordId]
    )).rowCount);

    // Выполненная задача, поставленная в «Бэклог», молча становилась «Новой»
    // (жучки №148, №158). Без согласия — отказ с подсказкой колонки её статуса.
    // Касается и второстепенной карточки, куда переезжает главное место.
    if (!opts.reopen && reopensClosedTask({
      task, columnStatusKey: col.statusKey, takesOverStatus: takesOverStatus(prev, primary),
    })) {
      throw closedTaskConflict(task, col.columnName ?? '', await matchingColumnName(c, col.boardId, task.statusKey));
    }

    await c.query(
      `INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank, is_primary)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (record_id, board_id)
       DO UPDATE SET column_id=EXCLUDED.column_id, sort_rank=EXCLUDED.sort_rank, is_primary=EXCLUDED.is_primary`,
      [acc, recordId, col.boardId, columnId, rank ?? 0, primary]
    );

    await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload)
       VALUES ($1,$2,'system',NULL,$3::jsonb)`,
      [recordId, actorId, JSON.stringify({ kind: 'column_move', boardId: col.boardId, columnId })]
    );
    let statusChanged = false;
    if (primary && col.statusKey) {
      // Колонка «Готово» закрывает задачу — открытые подзадачи закрываются по
      // правилу доски (auto_close_children) или с согласием closeChildren, в той
      // же транзакции (records-open-children.ts, GitLab #334).
      await settleOpenChildren(recordId, col.statusKey, viewer ?? null, {
        closeChildren: opts.closeChildren,
        client: c,
        actorId,
        ...(opts.comment !== undefined ? { comment: opts.comment } : {}),
      });
      const statusOpts: {
        comment?: string;
        role?: Viewer['role'];
        returnReason?: import('@avateam/shared').TaskReturnReason;
        returnNote?: string;
      } = {};
      if (opts.comment !== undefined) statusOpts.comment = opts.comment;
      if (viewer?.role) statusOpts.role = viewer.role;
      if (opts.returnReason !== undefined) statusOpts.returnReason = opts.returnReason;
      if (opts.returnNote !== undefined) statusOpts.returnNote = opts.returnNote;
      if (Object.keys(statusOpts).length > 0) {
        await setStatusInTransaction(c, recordId, col.statusKey, actorId, statusOpts);
      } else {
        await setStatusInTransaction(c, recordId, col.statusKey, actorId);
      }
      statusChanged = true;
    }
    // Срок — при постановке на доску, а не при каждом перетаскивании между
    // колонками: иначе осознанно продлённый срок откатывался бы первым же
    // переносом карточки «В работу».
    // После проекции статуса: завершённой задаче срок не двигаем.
    if (sprint && (!prev || opts.carriedFromBoardId != null)) {
      await applySprintDue(c, {
        accountId: acc, recordId, actorId, timeZone: sprint.timeZone,
        carriedFromEndsOn: sprint.carriedFromEndsOn,
        board: { boardId: col.boardId, boardName: col.boardName ?? '', endsOn: col.endsOn ?? null },
      });
    }
    return { statusChanged };
  });
}

/** Карточка на доске — минимум, который нужен колонке, без тела записи. */
export interface BoardCard {
  id: number;
  columnId: number;
  rank: number;
  title: string;
  seq: number | null;
  typeKey: string;
  statusKey: string | null;
  statusName: string | null;
  /** Статус ещё рабочий? false — задача завершена, где бы ни стояла карточка. */
  statusActive: boolean | null;
  dueAt: string | null;
  /** Когда создана задача (для расчёта доли окна SLA, GitLab #333). */
  createdAt?: string | null;
  /** Дедлайн SLA по серьёзности (ISO, GitLab #333). */
  slaDeadlineAt?: string | null;
  /** Итог SLA при закрытии ('met' | 'breached', GitLab #333). */
  slaOutcome?: string | null;
  estimate: number | null;
  /** Приоритет — конвенция модуля задач: 1 высокий, 2 средний, 3 низкий. */
  priority: number | null;
  /** Серьёзность задачи разработки: P0–P3 (GitLab #331, #338). */
  severity: TaskSeverity | null;
  /** Компонент задачи разработки (api, web, db, security, qa и др.). */
  component: string | null;
  /** Окружение (prod, staging, dev, local или стенд). */
  environment: string | null;
  /** Направление работы: frontend, backend, design, management и др. (GitLab #359). */
  discipline: TaskDiscipline | null;
  /** Замороженная задача (Weeek): синяя карточка, в работу не берут. */
  frozen: boolean;
  /** Подзадачи: всего и в конечных статусах — счётчик «2/4» на карточке. */
  subtasks: number;
  subtasksDone: number;
  /** Родитель: по нему переключатель «Подзадачи» убирает с доски сами карточки подзадач. */
  parentId: number | null;
  assignees: Array<{ id: number; name: string; role: 'assignee' | 'participant' | 'auditor' }>;
  /** Смотрящий вправе двигать карточку и менять задачу (жучки №228, №230). */
  canChange: boolean;
  /** Первичное размещение на этой доске (перенос меняет статус задачи). */
  isPrimary?: boolean;
  /** Сколько открытых не удалённых записей блокируют карточку (GitLab #155). */
  blockedByCount: number;
  /** Названия открытых блокирующих записей для подсказки на карточке. */
  blockedByTitles?: string[];
  /** Ключи открытых блокирующих записей («AVA-61234», GitLab #335). */
  blockedByKeys?: string[];
  /** Структурированный список открытых блокеров (id, ключ, название). */
  blockedBy?: Array<{ id: number; key: string; title: string }>;
  /** Сколько открытых записей блокирует эта карточка (для фильтра «Блокирует», GitLab #335). */
  blockingCount: number;
  /** Код задачи коротко: MR, пайплайн, выкладка (GitLab #164–#166). Нет связей — нет поля. */
  git?: CardGit;
}

/** Разрешённый переход статуса для перетаскивания карточки на доске (GitLab #153). */
export interface BoardStatusTransitionTarget {
  toStatusId: number;
  toStatusKey: string;
  requireComment: boolean;
}

/** Граф переходов статусов задач доски с учётом роли смотрящего (GitLab #153). */
export interface BoardStatusTransitions {
  /** false — переходы не настроены, разрешены любые переходы без комментария. */
  hasGraph: boolean;
  /** По id исходного статуса: допустимые целевые статусы для роли смотрящего. */
  byFromStatusId: Record<number, BoardStatusTransitionTarget[]>;
  /** По ключу исходного статуса (card.statusKey): допустимые целевые статусы. */
  byFromStatusKey: Record<string, BoardStatusTransitionTarget[]>;
  /** Переходы «из любого статуса» (from_status_id IS NULL) — для карточек без статуса. */
  wildcard: BoardStatusTransitionTarget[];
}

/**
 * Собрать граф разрешённых переходов по таблице status_transitions тем же правилом,
 * что setStatusInTransaction: конкретный from_status_id приоритетнее wildcard (NULL),
 * затем применяется гвард allowed_roles.
 */
export function buildBoardTransitions(
  statuses: ReadonlyArray<{ id: number; key: string }>,
  transitions: ReadonlyArray<{
    fromStatusId: number | null;
    toStatusId: number;
    requireComment: boolean;
    allowedRoles: string[] | null;
  }>,
  viewerRole?: string,
): BoardStatusTransitions {
  if (transitions.length === 0) {
    return { hasGraph: false, byFromStatusId: {}, byFromStatusKey: {}, wildcard: [] };
  }
  const roleAllowed = (allowedRoles: string[] | null): boolean => {
    if (!allowedRoles || allowedRoles.length === 0) return true;
    return Boolean(viewerRole && allowedRoles.includes(viewerRole));
  };
  const specificMap = new Map<string, (typeof transitions)[number]>();
  const wildcardMap = new Map<number, (typeof transitions)[number]>();
  for (const tr of transitions) {
    const toId = Number(tr.toStatusId);
    if (tr.fromStatusId == null) {
      if (!wildcardMap.has(toId)) wildcardMap.set(toId, tr);
    } else {
      const key = `${Number(tr.fromStatusId)}:${toId}`;
      if (!specificMap.has(key)) specificMap.set(key, tr);
    }
  }
  const targetsFor = (fromId: number | null): BoardStatusTransitionTarget[] => {
    const out: BoardStatusTransitionTarget[] = [];
    for (const to of statuses) {
      const toId = Number(to.id);
      const tr = (fromId != null ? specificMap.get(`${fromId}:${toId}`) : undefined)
        ?? wildcardMap.get(toId);
      if (!tr || !roleAllowed(tr.allowedRoles)) continue;
      out.push({ toStatusId: toId, toStatusKey: to.key, requireComment: Boolean(tr.requireComment) });
    }
    return out;
  };
  const byFromStatusId: Record<number, BoardStatusTransitionTarget[]> = {};
  const byFromStatusKey: Record<string, BoardStatusTransitionTarget[]> = {};
  for (const s of statuses) {
    const id = Number(s.id);
    const targets = targetsFor(id);
    byFromStatusId[id] = targets;
    byFromStatusKey[s.key] = targets;
  }
  return {
    hasGraph: true,
    byFromStatusId,
    byFromStatusKey,
    wildcard: targetsFor(null),
  };
}

/**
 * Граф допустимых переходов статусов для типа задач доски (GitLab #153).
 * Отфильтровывается по роли смотрящего, чтобы доска не обещала запрещённый переход.
 */
export async function boardTransitions(boardId: number, viewer?: Viewer): Promise<BoardStatusTransitions> {
  if (viewer) await assertBoardAccess(boardId, viewer);
  const acc = await accountId();
  const typeRow = (await pool.query(
    `SELECT ot.status_set_id AS "statusSetId"
       FROM boards b
       JOIN object_types ot
         ON ot.id = COALESCE(
              b.object_type_id,
              (SELECT id FROM object_types WHERE account_id = $1 AND key = 'task' LIMIT 1)
            )
      WHERE b.id = $2 AND b.account_id = $1 AND b.archived_at IS NULL`,
    [acc, boardId]
  )).rows[0] as { statusSetId: number | null } | undefined;
  if (!typeRow) throw Object.assign(new Error('Доска не найдена'), { status: 404 });
  if (typeRow.statusSetId == null) {
    return { hasGraph: false, byFromStatusId: {}, byFromStatusKey: {}, wildcard: [] };
  }
  const [statusesRes, transitionsRes] = await Promise.all([
    pool.query(
      `SELECT id, key FROM statuses WHERE status_set_id = $1 ORDER BY position, id`,
      [typeRow.statusSetId]
    ),
    pool.query(
      `SELECT from_status_id AS "fromStatusId", to_status_id AS "toStatusId",
              require_comment AS "requireComment", allowed_roles AS "allowedRoles"
         FROM status_transitions
        WHERE status_set_id = $1
        ORDER BY id`,
      [typeRow.statusSetId]
    ),
  ]);
  return buildBoardTransitions(
    statusesRes.rows as Array<{ id: number; key: string }>,
    transitionsRes.rows as Array<{
      fromStatusId: number | null;
      toStatusId: number;
      requireComment: boolean;
      allowedRoles: string[] | null;
    }>,
    viewer?.role,
  );
}

export {
  summarizeCardBlockers,
  type CardBlockerEntry,
  type CardBlockerRow,
  type CardBlockerSummary,
};

/**
 * Одним пакетным запросом найти открытые блокирующие записи (включая кросс-проектные
 * с RBAC-маскировкой закрытых проектов, #432) И открытые задачи, которые блокирует
 * сама карточка (GitLab #155, #335).
 */
export async function boardCardBlockers(
  cardIds: readonly number[], acc: number, viewer?: Viewer, visibility?: ReadScope,
): Promise<Map<number, CardBlockerSummary>> {
  return queryCardBlockers(cardIds, acc, viewer, visibility);
}

/**
 * Может ли смотрящий двигать карточку (жучки №228, №230): то же правило, что
 * у assertMayChangeTask (record-rights.ts) — наблюдатель записи не может
 * ничего, задачу меняют администратор, постановщик, исполнитель и участник.
 * Доска по нему не даёт тащить карточку; сервер всё равно проверит перенос.
 * Алиасы r (records) и t (object_types) — из запроса boardCards.
 */
export function canChangeCardSql(viewer: Viewer, params: unknown[]): string {
  params.push(viewer.userId);
  const u = `$${params.length}`;
  const manager = viewer.role === 'owner' || viewer.role === 'admin' ? 'TRUE' : 'FALSE';
  return `(NOT EXISTS (SELECT 1 FROM record_assignees x WHERE x.record_id = r.id AND x.user_id = ${u} AND x.role = 'auditor')
    AND (t.key <> 'task' OR ${manager} OR r.author_id = ${u}
         OR EXISTS (SELECT 1 FROM record_assignees x WHERE x.record_id = r.id AND x.user_id = ${u}
                     AND x.role IN ('assignee', 'participant'))))`;
}

/**
 * Какие карточки доски смотрящий видит: права чтения записи и срез задач.
 * Одно условие у карточек и у сводки — числа сводки не разъедутся с доской.
 * Видимость проектов — списками один раз на запрос (readScopeOf).
 */
export async function boardCardScopeSql(
  viewer: Viewer, params: unknown[], opts: BoardReadOptions, visibility?: ReadScope,
): Promise<string> {
  const read = recordReadScopeSql(viewer, params, visibility ?? await readScopeOf(viewer));
  return `${read}
    ${taskViewScopeSql(await boardTaskScope(viewer, opts), params)}`;
}

/**
 * Карточки доски одним запросом.
 *
 * Исполнители собираются агрегатом, а не отдельным запросом на карточку:
 * колонка спринта легко держит полсотни задач, и запрос на каждую превратил
 * бы открытие доски в полсотни походов в базу.
 * Подзадачи из Корзины исключаются и из счётчиков, и ДО LIMIT превью: иначе
 * удалённые первые три записи скрывают живые и завышают прогресс (#60310).
 */
export async function boardCards(boardId: number, viewer?: Viewer, opts: BoardReadOptions = {}): Promise<BoardCard[]> {
  if (viewer) await assertBoardAccess(boardId, viewer);
  const acc = await accountId();
  const params: unknown[] = [acc, boardId];
  const visibility = viewer ? await readScopeOf(viewer) : undefined;
  const readScope = viewer ? await boardCardScopeSql(viewer, params, opts, visibility) : '';
  const canChange = viewer ? canChangeCardSql(viewer, params) : 'TRUE';
  /*
   * Видимость считается ОДИН раз на доску.
   *
   * Было: условие видимости (приватность проектов — рекурсивный обход,
   * права типа, область задач) стояло и в основном запросе, и в трёх
   * подзапросах на каждую карточку (превью, счётчики подзадач). Планировщик
   * сначала отбирал все ~30 тыс. записей аккаунта, а сложность запроса
   * включала JIT-компиляцию: доска открывалась 5–17 секунд (13.10.2026).
   *
   * Стало: кандидаты — записи доски и их подзадачи; видимость проверяется
   * для них одним проходом (vis), подзадачи считаются одной агрегацией.
   */
  const { rows } = await pool.query(
    `WITH loc AS MATERIALIZED (
       SELECT l.record_id, l.column_id, l.sort_rank, l.is_primary FROM record_locations l
        WHERE l.account_id = $1 AND l.board_id = $2
     ),
     cand AS MATERIALIZED (
       SELECT record_id AS id FROM loc
       UNION
       SELECT c.id FROM records c JOIN loc ON c.parent_id = loc.record_id WHERE c.deleted_at IS NULL
     ),
     vis AS MATERIALIZED (
       SELECT r.id FROM records r
        WHERE r.id IN (SELECT id FROM cand) AND r.deleted_at IS NULL ${readScope}
     ),
     kids AS (
       SELECT ch.parent_id, ch.id, ch.title, cs.active,
              row_number() OVER (PARTITION BY ch.parent_id ORDER BY ch.id) AS rn
         FROM records ch
         JOIN vis ON vis.id = ch.id
         LEFT JOIN statuses cs ON cs.id = ch.status_id
        WHERE ch.parent_id IN (SELECT record_id FROM loc) AND ch.deleted_at IS NULL
     ),
     kagg AS (
       SELECT parent_id,
              json_agg(json_build_object('id', id, 'title', title, 'done', NOT active) ORDER BY id)
                FILTER (WHERE rn <= 3) AS preview,
              COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE active = false)::int AS done
         FROM kids GROUP BY parent_id
     )
     SELECT r.id,
            r.parent_id AS "parentId",
            l.column_id AS "columnId",
            l.sort_rank::float8 AS "rank",
            l.is_primary AS "isPrimary",
            r.title,
            r.seq,
            t.key AS "typeKey",
            s.key AS "statusKey",
            s.name AS "statusName",
            s.active AS "statusActive",
            r.due_at AS "dueAt",
            r.created_at AS "createdAt",
            NULLIF(btrim(COALESCE(r.data->>'slaDeadlineAt', '')), '') AS "slaDeadlineAt",
            NULLIF(btrim(COALESCE(r.data->>'slaOutcome', '')), '') AS "slaOutcome",
            -- Поля записи — с правами роли на поля: скрытое участнику — пусто.
            ${visibleDataSql(viewer?.role, 'r.object_type_id', 'estimate', estimateSql())} AS estimate,
            ${visibleDataSql(viewer?.role, 'r.object_type_id', 'priority', "NULLIF(r.data->>'priority', '')::int")} AS priority,
            ${visibleDataSql(viewer?.role, 'r.object_type_id', 'severity', "NULLIF(btrim(COALESCE(r.data->>'severity', '')), '')")} AS severity,
            ${visibleDataSql(viewer?.role, 'r.object_type_id', 'component', "NULLIF(btrim(COALESCE(r.data->>'component', '')), '')")} AS component,
            ${visibleDataSql(viewer?.role, 'r.object_type_id', 'environment', "NULLIF(btrim(COALESCE(r.data->>'environment', '')), '')")} AS environment,
            ${visibleDataSql(viewer?.role, 'r.object_type_id', 'discipline', "NULLIF(btrim(COALESCE(r.data->>'discipline', '')), '')")} AS discipline,
            COALESCE((r.data->'_weeekFrozen')::text::int, 0) = 1 AS frozen,
            COALESCE(${visibleDataSql(viewer?.role, 'r.object_type_id', 'tags', "r.data->'tags'")}, '[]'::jsonb) AS tags,
            r.data->>'_weeekType' AS ttype,
            COALESCE(k.preview, '[]'::json) AS "subtaskPreview",
            COALESCE(k.total, 0) AS subtasks,
            COALESCE(k.done, 0) AS "subtasksDone",
            COALESCE(
              (SELECT json_agg(json_build_object('id', u.id, 'name', ${displayNameSql('u')}, 'role', ra.role) ORDER BY u.name, u.surname)
                 FROM record_assignees ra JOIN users u ON u.id = ra.user_id
                WHERE ra.record_id = r.id),
              '[]'::json
            ) AS assignees,
            ${canChange} AS "canChange"
       FROM loc l
       -- deleted_at IS NULL: запись в Корзине на доске не показывается. Мягкое
       -- удаление оставляет строку record_locations живой (физически её уберёт
       -- зачистка через 30 дней), поэтому удалённая задача продолжала рисоваться
       -- карточкой, а клик по ней отдавал 404 — запись getRecord уже не отдаёт.
       JOIN records r ON r.id = l.record_id AND r.deleted_at IS NULL
       JOIN vis ON vis.id = r.id
       JOIN object_types t ON t.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
       LEFT JOIN kagg k ON k.parent_id = r.id
      ORDER BY l.column_id, l.sort_rank, r.id`,
    params
  );
  const cards = rows as BoardCard[];
  if (cards.length === 0) return [];
  const cardIds = cards.map((c) => Number(c.id));
  // Отдельными пакетными запросами, а не в основной запрос доски: связи с кодом
  // и блокировки есть у немногих карточек (без N+1).
  const [git, blockers] = await Promise.all([
    gitCardSummaries(cardIds, viewer),
    boardCardBlockers(cardIds, acc, viewer, visibility),
  ]);
  return cards.map((c) => {
    const id = Number(c.id);
    const blocked = blockers.get(id);
    const gitSummary = git.get(id);
    return {
      ...c,
      severity: normalizeTaskSeverity(c.severity),
      component: normalizeTaskComponent(c.component),
      environment: normalizeTaskEnvironment(c.environment),
      discipline: normalizeTaskDiscipline(c.discipline),
      blockedByCount: blocked?.blockedByCount ?? 0,
      blockingCount: blocked?.blockingCount ?? 0,
      ...(blocked && blocked.blockedByCount > 0 ? {
        blockedByTitles: blocked.blockedByTitles,
        blockedByKeys: blocked.blockedByKeys,
        blockedBy: blocked.blockedBy,
      } : {}),
      ...(gitSummary ? { git: gitSummary } : {}),
    };
  });
}

/** Строка раздела «Мои задачи»: сама задача плюс место, где она лежит. */
export interface MyCard {
  id: number;
  seq: number | null;
  title: string;
  statusKey: string | null;
  statusName: string | null;
  statusActive: boolean | null;
  dueAt: string | null;
  /** Когда создана задача (для расчёта доли окна SLA, GitLab #333). */
  createdAt?: string | null;
  /** Серьёзность задачи разработки (P0/P1/P2/P3, GitLab #333). */
  severity?: string | null;
  /** Дедлайн SLA по серьёзности (ISO, GitLab #333). */
  slaDeadlineAt?: string | null;
  /** Итог SLA при закрытии ('met' | 'breached', GitLab #333). */
  slaOutcome?: string | null;
  priority: number | null;
  boardId: number;
  boardName: string;
  projectName: string | null;
  columnName: string;
  /** Этап этой же колонки: по нему «Моя работа» видит, что колонка и статус говорят о разном (GitLab #402). */
  columnStage: ColumnStage | null;
}

/**
 * Задачи, где человек — исполнитель, со всех досок сразу.
 *
 * Это подмножество «Задачи → Мои», а не другой список: тот же исполнитель
 * (role = 'assignee') и то же «открыта» (RECORD_OPEN_SQL), но только задачи,
 * лежащие на досках (docs/agent/domain.md). Экран так и подписан — «Мои задачи
 * на досках» (GitLab #147); на боевом 21.10.2026 вся разница между списками —
 * задачи вне досок: у владельца 446 из 508.
 *
 * Жучок №68: «Не хватает раздела „Мои задачи“… Ходить по проектам и искать в
 * досках неудобно». Досок под сотню, и своя работа была размазана по ним: её
 * собирали глазами.
 *
 * Берём ОДНУ строку на задачу, даже если её карточка стоит на нескольких
 * досках: человеку нужен список дел, а не список размещений. Показываем то
 * место, которое считается главным (первичное размещение), — статус задачи
 * управляется именно им.
 */
export async function myCards(userId: number, includeDone: boolean, viewer: Viewer): Promise<MyCard[]> {
  // Старый API возвращает плоский массив. Экран использует страницы в обоих режимах.
  if (viewer.userId !== userId) throw Object.assign(new Error('Доступен только личный список'), { status: 403 });
  return (await boardTaskPage(viewer, { scope: 'mine', includeDone, offset: 0 }, 300)).items;
}

export interface BoardTaskOptions {
  scope: 'mine' | 'all' | 'user' | 'created' | 'watching';
  /** Сотрудник среза user. */
  userId?: number;
  includeDone: boolean;
  offset: number;
  /** Задачи, уже показанные блоками «Моей работы» (GitLab #388): второй раз в списке не нужны. */
  exclude?: readonly number[];
}

/**
 * Сначала отбираем доступные размещения, затем выбираем одно на задачу.
 * Личная и общая выдачи различаются только фильтром исполнителя. Права
 * проекта доски и самой задачи действуют независимо, в том числе у владельца.
 */
export async function boardTaskPage(viewer: Viewer, opts: BoardTaskOptions, limit = 100): Promise<{
  items: MyCard[]; total: number; limit: number;
}> {
  const scope = await resolveTaskViewScope(viewer, {
    taskScope: opts.scope, ...(opts.userId == null ? {} : { taskUserId: opts.userId }),
  });
  // Постановщик и наблюдатель — отдельным условием ниже: $2 отбирает только исполнителя.
  const byRole = scope.mode === 'created' || scope.mode === 'watching';
  const visibility = await (byRole || scope.mode === 'mine' ? ownReadScope(viewer) : readScopeOf(viewer));
  const params: unknown[] = [await accountId(), byRole ? null : scope.userId, opts.includeDone];
  const boardScope = notHiddenSql('b.project_id', visibility.hiddenIds ?? [], params);
  const readScope = recordReadScopeSql(viewer, params, visibility);
  const roleScope = byRole ? taskViewScopeSql(scope, params, true) : '';
  const excluded = opts.exclude?.length ? `AND NOT (r.id = ANY($${params.push([...opts.exclude])}::bigint[]))` : '';
  const from = `FROM record_locations l
       JOIN records r ON r.id=l.record_id AND r.account_id=$1 AND r.deleted_at IS NULL
       JOIN object_types t ON t.id=r.object_type_id AND t.account_id=$1 AND t.key='task'
       JOIN boards b ON b.id=l.board_id AND b.account_id=$1 AND b.archived_at IS NULL
       JOIN board_columns c ON c.id=l.column_id AND c.board_id=b.id
       LEFT JOIN records p ON p.id=b.project_id AND p.account_id=$1
       LEFT JOIN statuses s ON s.id=r.status_id
      WHERE ($2::bigint IS NULL OR EXISTS (
              SELECT 1 FROM record_assignees ra
               WHERE ra.record_id=r.id AND ra.user_id=$2 AND ra.role = 'assignee'
            ))
        AND ($3::boolean OR ${RECORD_OPEN_SQL})
        AND ${boardScope} ${readableBoardProjectSql(readScope)}
        ${readScope} ${roleScope} ${excluded}`;
  const { rows } = await pool.query<MyCard & { total: number }>(
    `SELECT picked.*, COUNT(*) OVER ()::int AS total FROM (
       SELECT DISTINCT ON (r.id)
            r.id, r.seq, r.title,
            s.key AS "statusKey", s.name AS "statusName", ${RECORD_OPEN_SQL} AS "statusActive",
            r.due_at AS "dueAt", r.created_at AS "createdAt",
            ${visibleDataSql(viewer.role, 'r.object_type_id', 'severity', "NULLIF(btrim(COALESCE(r.data->>'severity', '')), '')")} AS severity,
            ${visibleDataSql(viewer.role, 'r.object_type_id', 'slaDeadlineAt', "NULLIF(btrim(r.data->>'slaDeadlineAt'), '')")} AS "slaDeadlineAt",
            ${visibleDataSql(viewer.role, 'r.object_type_id', 'slaOutcome', "NULLIF(btrim(r.data->>'slaOutcome'), '')")} AS "slaOutcome",
            ${visibleDataSql(viewer.role, 'r.object_type_id', 'priority', "NULLIF(r.data->>'priority', '')::int")} AS priority,
            b.id AS "boardId", b.name AS "boardName", p.title AS "projectName", c.name AS "columnName", c.stage AS "columnStage"
       ${from}
      ORDER BY r.id, l.is_primary DESC, l.board_id
    ) picked
    ORDER BY picked."statusActive" IS DISTINCT FROM false DESC,
             picked.priority ASC NULLS LAST, picked."dueAt" ASC NULLS LAST, picked.id
    LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, opts.offset],
  );
  // На пустой странице нет строки со значением COUNT OVER. Пересчитываем
  // только при ненулевом смещении и с тем же отбором доступных размещений.
  let total = rows[0]?.total ?? 0;
  if (!rows.length && opts.offset > 0) {
    const count = await pool.query<{ total: number }>(
      `SELECT COUNT(DISTINCT r.id)::int AS total ${from}`, params,
    );
    total = count.rows[0]?.total ?? 0;
  }
  return {
    limit,
    total,
    items: rows.map(({ total: _total, ...r }) => ({
      ...r, dueAt: r.dueAt ? new Date(r.dueAt).toISOString() : null,
    })),
  };
}

/**
 * Задачи, которых на доске ещё нет, — для добавления карточки.
 *
 * Через общий список записей это делать нельзя: задач десятки тысяч, и
 * выборка «первые 500 по id» не покажет ту, которую ищут. Поэтому ищем по
 * номеру и заголовку и отдаём короткий список.
 */
export interface BoardCandidate {
  id: number;
  seq: number | null;
  title: string;
  statusName: string | null;
  statusKey: string | null;
  /** false — задача закрыта: постановка в колонку с другим статусом спросит согласия. */
  statusActive: boolean | null;
  /**
   * Задача уже стоит на другой доске и статус ведёт то размещение: здесь
   * колонка её статус не сменит (жучки №148, №158).
   */
  placed: boolean;
}

export async function boardCandidates(boardId: number, q: string, viewer: Viewer): Promise<BoardCandidate[]> {
  await assertBoardAccess(boardId, viewer);
  const acc = await accountId();
  const term = q.trim();
  const seq = /^#?\d+$/.test(term) ? Number(term.replace('#', '')) : null;
  // Название ищем буквально: % и _ из ввода — не подстановка (жучок №186).
  const params: unknown[] = [acc, boardId, seq, seq === null ? escapeLike(term) : ''];
  const readScope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
  const { rows } = await pool.query(
    `SELECT r.id, r.seq, r.title, s.name AS "statusName", s.key AS "statusKey", s.active AS "statusActive",
            EXISTS (SELECT 1 FROM record_locations pl WHERE pl.record_id = r.id AND pl.is_primary) AS placed
       FROM records r
       JOIN object_types t ON t.id = r.object_type_id AND t.key = 'task'
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.account_id = $1
        -- Запись в Корзине не предлагаем: положить её на доску можно было бы,
        -- но карточка тут же исчезла бы из выдачи как удалённая.
        AND r.deleted_at IS NULL
        ${readScope}
        AND NOT EXISTS (
          SELECT 1 FROM record_locations l
           WHERE l.record_id = r.id AND l.board_id = $2
        )
        AND ($3::bigint IS NOT NULL AND (r.seq = $3::bigint OR r.id = $3::bigint)
             OR $4 <> '' AND r.title ILIKE '%' || $4 || '%')
      ORDER BY r.id DESC
      LIMIT 30`,
    params
  );
  return rows;
}

/**
 * Убрать карточку с доски.
 *
 * Статус записи не трогаем: задача не перестаёт быть в работе оттого, что её
 * сняли с доски, а молчаливый откат статуса выглядел бы потерей данных.
 *
 * Проект доски задаче не навязываем: раньше снятие проставляло его всегда, и
 * #60732 после «Добавить → Снять» молча оказалась в «Проектном офисе»
 * (жучок №158). Сохраняем только проект закрытой доски — иначе задача стала
 * бы видна всем — и пишем это в ленту (card-placement.ts).
 */
export interface RemoveCardResult {
  removed: boolean;
  /** Проект, оставленный задаче, чтобы она не открылась всем; null — проект не менялся. */
  keptProject: KeptProject | null;
}

export async function removeCard(
  boardId: number, recordId: number, actorId: number, viewer?: Viewer,
): Promise<RemoveCardResult> {
  const acc = await accountId();
  // Перенос по закрытому спринту сервер уже не пускает, а снятие карточки
  // пускал — и состав спринта расходился с зафиксированным итогом.
  await assertBoardOpen(boardId, viewer);
  return tx(async (c) => {
    await assertSafeProjectDetach(c, boardId, recordId);
    const res = await detachFromBoard(c, { accountId: acc, boardId, recordId, actorId });
    if (!res.removed) return { removed: false, keptProject: null };
    await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload)
       VALUES ($1,$2,'system',NULL,$3::jsonb)`,
      [recordId, actorId, JSON.stringify({ kind: 'board_remove', boardId })]
    );
    return { removed: true, keptProject: res.keptProject };
  });
}

/** Настройки колонки, которые правит человек. Остальное — порядок и доска — не меняем. */
export interface ColumnPatch {
  name?: string;
  color?: string | null;
  /**
   * Что колонка значит: бэклог, работа, проверка, готово. От стадии зависит
   * поведение, а не вид — кружок «выполнить» на карточке ищет колонку именно
   * со стадией `done`, а не с названием «Готово».
   *
   * До 14.09.2026 стадию нельзя было изменить нигде: её задавал только шаблон
   * при создании доски, а «+ Добавить колонку» жёстко ставила `active`. Доски,
   * приехавшие импортом из Weeek (где стадий нет вовсе), получили все колонки
   * `active` — и колонка «Готово» на них не работала, починить это было нечем.
   */
  stage?: ColumnStage;
  statusKey?: string | null;
  wipLimit?: number | null;
}

/** Стадии колонки — те же, что принимает шаблон доски. */
export const COLUMN_STAGES: readonly ColumnStage[] = [
  'backlog', 'active', 'waiting', 'review', 'done', 'cancelled',
];

/**
 * Изменить колонку.
 *
 * Проекция статуса — главное здесь: сняв statusKey, человек делает колонку
 * чисто визуальной, поставив — заставляет перенос менять статус задачи во
 * всей системе. Поэтому ключ проверяем по существующим статусам, а не
 * принимаем любую строку.
 */
export async function updateColumn(id: number, patch: ColumnPatch, viewer?: Viewer): Promise<boolean> {
  const boardOfColumn = await boardIdOfColumn(id);
  if (boardOfColumn == null) return false;
  if (viewer) await assertBoardManage(boardOfColumn, viewer);
  await assertBoardOpen(boardOfColumn);
  const acc = await accountId();
  if (patch.statusKey) {
    const ok = await pool.query(
      'SELECT 1 FROM statuses WHERE account_id=$1 AND key=$2 LIMIT 1', [acc, patch.statusKey]
    );
    if (!ok.rowCount) throw Object.assign(new Error('Неизвестный статус'), { status: 400 });
  }
  const res = await pool.query(
    `UPDATE board_columns SET
       name = COALESCE($3, name),
       color = CASE WHEN $4::boolean THEN $5 ELSE color END,
       status_key = CASE WHEN $6::boolean THEN $7 ELSE status_key END,
       wip_limit = CASE WHEN $8::boolean THEN $9 ELSE wip_limit END,
       stage = COALESCE($10, stage)
     WHERE id=$1 AND account_id=$2`,
    [id, acc,
     patch.name == null ? null : plainName(patch.name),
     'color' in patch, patch.color ?? null,
     'statusKey' in patch, patch.statusKey ?? null,
     'wipLimit' in patch, patch.wipLimit ?? null,
     patch.stage ?? null]
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Проверить заказанный порядок колонок против того, что есть на доске.
 *
 * Набор обязан совпадать целиком: список, в котором колонки не хватает, молча
 * оставил бы её с прежней позицией — то есть в случайном месте доски. Чужая
 * колонка означает, что фронт показывает не ту доску, и переставлять по такому
 * списку нельзя вовсе.
 *
 * Отдельная чистая функция, потому что ошибка тут тихая: порядок «почти
 * правильный» никто не заметит, а маршрут работы у команды разъедется.
 */
export function checkedColumnOrder(
  current: readonly number[], requested: readonly number[]
): number[] {
  const unknown = requested.filter((id) => !current.includes(id));
  if (unknown.length > 0) {
    throw Object.assign(
      new Error(t('Колонки нет на этой доске: {v0}', { v0: unknown.join(', ') })), { status: 400 }
    );
  }
  if (new Set(requested).size !== requested.length) {
    throw Object.assign(new Error('Колонка указана дважды'), { status: 400 });
  }
  const missing = current.filter((id) => !requested.includes(id));
  if (missing.length > 0) {
    throw Object.assign(
      new Error('В порядке перечислены не все колонки доски'), { status: 400 }
    );
  }
  return [...requested];
}

/**
 * Переставить колонки доски.
 *
 * Порядок колонок правился только при заведении: добавленная позже «Можно
 * тестировать» навсегда оставалась правее «Готово», и выстроить маршрут работы
 * слева направо было нечем (жучок №57).
 *
 * В отличие от порядка ДОСОК, который с 13.09.2026 личный, порядок колонок —
 * общий: колонка задаёт этап работы, и он у команды один. Позиции переписываем
 * целиком одним UPDATE на список: сдвигать соседей по одной — это гонка, в
 * которой две одновременные перестановки дают дырки и дубли позиций.
 */
export async function reorderColumns(
  boardId: number, orderedIds: readonly number[], viewer?: Viewer
): Promise<BoardColumn[]> {
  if (viewer) await assertBoardManage(boardId, viewer);
  await assertBoardOpen(boardId);
  const acc = await accountId();
  const current = (await pool.query(
    'SELECT id FROM board_columns WHERE board_id=$1 AND account_id=$2 ORDER BY position, id',
    [boardId, acc]
  )).rows as Array<{ id: string }>;
  if (current.length === 0) throw Object.assign(new Error('Доска не найдена'), { status: 404 });

  const order = checkedColumnOrder(current.map((r) => Number(r.id)), orderedIds);
  await pool.query(
    `UPDATE board_columns AS c SET position = o.pos
       FROM unnest($3::bigint[]) WITH ORDINALITY AS o(id, pos)
      WHERE c.id = o.id AND c.board_id = $1 AND c.account_id = $2`,
    [boardId, acc, order]
  );

  const cols = (await pool.query(
    `SELECT id, name, color, position, status_key AS "statusKey", stage,
            wip_limit AS "wipLimit", wip_minutes AS "wipMinutes"
       FROM board_columns WHERE board_id=$1 AND account_id=$2 ORDER BY position, id`,
    [boardId, acc]
  )).rows as Record<string, unknown>[];
  return cols.map(toColumn);
}

/**
 * Удалить колонку доски.
 *
 * Карточки не пропадают: если в колонке кто-то есть, их нужно куда-то перевести,
 * и вызывающий обязан сказать куда (moveTo). Без этого — отказ с числом карточек,
 * а не тихое удаление вместе с работой людей.
 *
 * Последнюю колонку удалить нельзя: доска без колонок не доска, а ошибка,
 * из которой в интерфейсе нет выхода — добавить колонку было бы некуда.
 */
export async function deleteColumn(
  boardId: number, columnId: number, moveTo?: number | null, viewer?: Viewer
): Promise<{ moved: number }> {
  if (viewer) await assertColumnManage(columnId, viewer, boardId);
  else if (await boardIdOfColumn(columnId) !== boardId) {
    throw Object.assign(new Error('Колонка не найдена'), { status: 404 });
  }
  await assertBoardOpen(boardId);
  const acc = await accountId();
  return tx(async (c) => {
    const col = (await c.query(
      'SELECT id FROM board_columns WHERE id=$1 AND board_id=$2 AND account_id=$3',
      [columnId, boardId, acc]
    )).rows[0] as { id: number } | undefined;
    if (!col) throw Object.assign(new Error('Колонка не найдена'), { status: 404 });

    const total = Number((await c.query(
      'SELECT count(*)::int AS n FROM board_columns WHERE board_id=$1 AND account_id=$2', [boardId, acc]
    )).rows[0].n);
    if (total <= 1) throw Object.assign(new Error('Нельзя удалить последнюю колонку доски'), { status: 400 });

    // Видимые карточки и записи из Корзины считаем отдельно (жучок №242).
    const counts = (await c.query(
      `SELECT count(*) FILTER (WHERE r.deleted_at IS NULL)::int AS live,
              count(*) FILTER (WHERE r.deleted_at IS NOT NULL)::int AS trashed
         FROM record_locations l JOIN records r ON r.id = l.record_id
        WHERE l.column_id = $1`, [columnId]
    )).rows[0] as { live: number; trashed: number };
    const live = Number(counts.live);
    const trashed = Number(counts.trashed);
    const decision = deleteDecision({ columnsOnBoard: total, live, trashed, moveTo: moveTo ?? null });
    if (decision.ask) {
      throw Object.assign(
        new Error(t('В колонке {v0} — укажите, куда перенести', { v0: cardsWord(live) })),
        { status: 409 }
      );
    }

    let moved = 0;
    if (decision.relocate) {
      let targetId: number | undefined;
      if (moveTo != null) {
        targetId = ((await c.query(
          'SELECT id FROM board_columns WHERE id=$1 AND board_id=$2 AND account_id=$3',
          [moveTo, boardId, acc]
        )).rows[0] as { id: number } | undefined)?.id;
        if (targetId == null) throw Object.assign(new Error('Колонка для переноса не найдена'), { status: 400 });
        if (Number(targetId) === columnId) throw Object.assign(new Error('Переносить некуда: та же колонка'), { status: 400 });
      } else {
        // Остались только записи из Корзины: человека не спрашиваем, кладём в
        // первую из оставшихся колонок — восстановленная запись будет на доске.
        targetId = ((await c.query(
          'SELECT id FROM board_columns WHERE board_id=$1 AND account_id=$2 AND id<>$3 ORDER BY position, id LIMIT 1',
          [boardId, acc, columnId]
        )).rows[0] as { id: number } | undefined)?.id;
      }
      if (targetId != null) {
        const res = await c.query(
          `UPDATE record_locations l SET column_id=$1
            WHERE l.column_id=$2
              AND EXISTS (SELECT 1 FROM records r WHERE r.id = l.record_id AND r.deleted_at IS NULL)`,
          [targetId, columnId]
        );
        moved = res.rowCount ?? 0;
        await c.query('UPDATE record_locations SET column_id=$1 WHERE column_id=$2', [targetId, columnId]);
      }
    }

    await c.query('DELETE FROM board_columns WHERE id=$1 AND account_id=$2', [columnId, acc]);
    return { moved };
  });
}

/**
 * Оценка задачи в очках.
 *
 * Пишем отдельной ручкой, а не общим изменением записи: у задач, перенесённых
 * из Planfix, часто нет исполнителя, и общее изменение такую задачу отвергает
 * — оценить её стало бы невозможно ровно там, где это нужнее всего.
 */
export async function setEstimate(recordId: number, points: number | null, viewer?: Viewer): Promise<boolean> {
  // Оценка меняет итог спринта — в закрытом её трогать нельзя.
  const acc0 = await accountId();
  const loc = (await pool.query(
    'SELECT board_id AS "boardId" FROM record_locations WHERE record_id = $1 AND account_id = $2 AND is_primary',
    [recordId, acc0]
  )).rows[0] as { boardId: number } | undefined;
  if (loc) await assertBoardOpen(loc.boardId, viewer);
  const acc = await accountId();
  // Оценка — поле записи: запрет правки (и скрытие) поля действует и здесь,
  // а не только в карточке. Запрос мимо updateRecord этого не проверял.
  if (viewer) {
    const ot = (await pool.query(
      'SELECT object_type_id AS "otId" FROM records WHERE id = $1 AND account_id = $2', [recordId, acc]
    )).rows[0] as { otId: number } | undefined;
    if (ot) await assertCanEditFields(Number(ot.otId), viewer.role, ['estimate']);
  }
  const res = await pool.query(
    `UPDATE records
        SET data = CASE WHEN $3::numeric IS NULL
                        THEN data - 'estimate'
                        ELSE jsonb_set(data, '{estimate}', to_jsonb($3::numeric)) END,
            updated_at = now()
      WHERE id = $1 AND account_id = $2`,
    [recordId, acc, points]
  );
  return (res.rowCount ?? 0) > 0;
}

/** Точка сгорания: сколько очков закрыто к концу дня. */
export interface BurnPoint { date: string; done: number }

export interface BoardSummary {
  totalPoints: number;
  donePoints: number;
  totalCards: number;
  doneCards: number;
  unestimated: number;
  startsOn: string | null;
  endsOn: string | null;
  burn: BurnPoint[];
  /** Итог закрытой доски; null — доска открыта. */
  closing: BoardClosing | null;
}

/** Куда ушли задачи закрытой доски: доска, где теперь их главное место. */
export interface BoardCarryTarget { boardId: number; name: string; cards: number }

/**
 * Закрытая доска: чем закончилась и где теперь её задачи (GitLab #139).
 *
 * Было: закрытый спринт показывал «0» открытых и пустые для участника колонки,
 * а итог закрытия (board_results) и перенос незакрытых на другую доску лежали
 * в базе, но на экране доски не было ни того, ни другого — доска выглядела
 * потерянной работой.
 */
export interface BoardClosing {
  closedAt: string;
  /**
   * Снимок, записанный «Закрыть спринт». null — доску закрыли «В архив»:
   * там итог не фиксируется, и показывать «итог вошёл в скорость» нельзя.
   */
  result: Pick<BoardResult, 'plannedPoints' | 'donePoints' | 'plannedCards' | 'doneCards' | 'carriedCards' | 'goalAchieved'> | null;
  /** Карточки сейчас: незакрытые и отменённые (остальные закрытые — выполнены). */
  openCards: number;
  cancelledCards: number;
  /**
   * Доски, на которых теперь главное место задач этой доски, — только видимые
   * смотрящему: имя чужой скрытой доски — уже утечка.
   */
  movedTo: BoardCarryTarget[];
}

/** Что сводке нужно о карточке — без исполнителей, подзадач и полей карточки. */
type CardFact = Pick<BoardCard, 'id' | 'columnId' | 'estimate' | 'statusKey' | 'statusActive'>;

/**
 * Доска для сводки: даты, закрытие и колонки готовности — одной доски.
 *
 * Было: сводка брала их из listBoards — списка ВСЕХ досок аккаунта со
 * счётчиками карточек каждой, ради одной строки. Права — те же, что у
 * карточек (assertBoardAccess): сводка не видит больше доски.
 */
async function summaryBoardHead(boardId: number, acc: number, viewer?: Viewer): Promise<{
  id: number; closedAt: string | null; startsOn: string | null; endsOn: string | null; doneColumnIds: number[];
}> {
  if (viewer) await assertBoardAccess(boardId, viewer);
  const row = (await pool.query(
    `SELECT b.id, b.closed_at AS "closedAt",
            to_char(b.starts_on, 'YYYY-MM-DD') AS "startsOn", to_char(b.ends_on, 'YYYY-MM-DD') AS "endsOn",
            COALESCE((SELECT array_agg(c.id ORDER BY c.position, c.id) FROM board_columns c
                       WHERE c.board_id = b.id AND c.stage = 'done'), '{}') AS "doneColumnIds"
       FROM boards b
      WHERE b.id = $1 AND b.account_id = $2 AND b.archived_at IS NULL`,
    [boardId, acc]
  )).rows[0] as { id: number; closedAt: Date | string | null; startsOn: string | null; endsOn: string | null; doneColumnIds: Array<number | string> } | undefined;
  if (!row) throw Object.assign(new Error('Доска не найдена'), { status: 404 });
  return {
    id: Number(row.id),
    closedAt: row.closedAt ? new Date(row.closedAt).toISOString() : null,
    startsOn: row.startsOn,
    endsOn: row.endsOn,
    doneColumnIds: row.doneColumnIds.map(Number),
  };
}

/**
 * Карточки доски для сводки — те же, что отдаёт boardCards (то же условие
 * видимости boardCardScopeSql), но только номер, колонка, статус и оценка.
 *
 * Было: сводка звала boardCards целиком — с исполнителями, превью подзадач и
 * правами на каждую карточку — параллельно с тем же запросом самой доски, и
 * так раз в 20 секунд; на большой доске (504 карточки, доска 25) это кончалось
 * 504 Gateway Timeout (аудит 22.10.2026).
 */
async function boardCardFacts(boardId: number, acc: number, viewer: Viewer | undefined, opts: BoardReadOptions): Promise<CardFact[]> {
  const params: unknown[] = [acc, boardId];
  const readScope = viewer ? await boardCardScopeSql(viewer, params, opts) : '';
  const { rows } = await pool.query(
    `-- boardCardFacts: только то, что нужно сводке
     SELECT r.id, l.column_id AS "columnId", s.key AS "statusKey", s.active AS "statusActive",
            ${visibleDataSql(viewer?.role, 'r.object_type_id', 'estimate', estimateSql())} AS estimate
       FROM record_locations l
       JOIN records r ON r.id = l.record_id AND r.deleted_at IS NULL
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE l.account_id = $1 AND l.board_id = $2 ${readScope}
      ORDER BY l.column_id, l.sort_rank, r.id`,
    params
  );
  return (rows as Array<CardFact & { id: number | string; columnId: number | string; estimate: number | string | null }>).map((c) => ({
    id: Number(c.id),
    columnId: Number(c.columnId),
    statusKey: c.statusKey,
    statusActive: c.statusActive,
    estimate: c.estimate == null ? null : Number(c.estimate),
  }));
}

/**
 * Сводка по доске: сколько очков закрыто и как они закрывались по дням.
 *
 * Дни восстанавливаем по журналу переносов, а не по одному лишь текущему
 * положению карточек: иначе график показал бы, что всё закрылось в последний
 * день, и по нему нельзя было бы понять, шла работа ровно или встала.
 */
export async function boardSummary(boardId: number, viewer?: Viewer, opts: BoardReadOptions = {}): Promise<BoardSummary> {
  const acc = await accountId();
  const board = await summaryBoardHead(boardId, acc, viewer);
  const doneColumns = new Set(board.doneColumnIds);
  const cards = await boardCardFacts(boardId, acc, viewer, opts);
  const points = new Map(cards.map((c) => [c.id, Number(c.estimate ?? 0)]));

  /*
   * Сделано — это «в колонке готовности ИЛИ статус завершён», кроме отмены.
   *
   * Сводка считала только по колонкам, а чек-лист закрывает подзадачу статусом,
   * не трогая колонку: выполнены две из трёх, а на экране «1/3». Два способа
   * закрыть работу — два источника правды, и сводка верила только одному.
   */
  const isDone = (c: CardFact): boolean =>
    c.statusKey !== 'cancelled' && (doneColumns.has(c.columnId) || c.statusActive === false);

  const totalPoints = [...points.values()].reduce((a, b) => a + b, 0);
  const donePoints = cards
    .filter(isDone)
    .reduce((a, c) => a + Number(c.estimate ?? 0), 0);

  // Журнал переносов по карточкам этой доски: по нему видно, в какой колонке
  // карточка была на конец каждых суток.
  const ids = cards.map((c) => c.id);
  const moves = ids.length === 0 ? { rows: [] } : await pool.query(
    `SELECT a.record_id AS "recordId", a.created_at AS "at",
            (a.payload->>'columnId')::bigint AS "columnId"
       FROM record_actions a
       JOIN records r ON r.id = a.record_id AND r.account_id = $1
      WHERE a.record_id = ANY($2::bigint[])
        AND a.payload->>'kind' = 'column_move'
        AND (a.payload->>'boardId')::bigint = $3
      ORDER BY a.created_at`,
    [acc, ids, boardId]
  );

  const burn = buildBurn(
    moves.rows as Array<{ recordId: number; at: Date; columnId: number }>,
    // Отменённая задача не приносит выполненных очков, даже если её раньше
    // положили в «Готово». Плановые очки выше сохраняются: это исходный объём.
    new Map(cards.filter((c) => c.statusKey !== 'cancelled').map((c) => [c.id, points.get(c.id)!])),
    doneColumns, board.startsOn, board.endsOn, await accountTimezone()
  );

  return {
    totalPoints,
    donePoints,
    totalCards: cards.length,
    doneCards: cards.filter(isDone).length,
    unestimated: cards.filter((c) => c.estimate == null).length,
    startsOn: board.startsOn,
    endsOn: board.endsOn,
    burn,
    // Имена досок-получателей нужны только закрытой доске — её и спрашиваем
    // о видимых досках; открытая (её опрашивают раз в полминуты) — нет.
    closing: board.closedAt
      ? await boardClosing(board.id, board.closedAt, await listBoards(undefined, viewer, opts), cards, isDone)
      : null,
  };
}

/**
 * Итог закрытой доски: снимок закрытия и куда переехали её задачи.
 *
 * Куда — по главному размещению, а не по журналу закрытия: «Закрыть спринт»
 * доски-получателя не запоминает, а главное место задачи и есть ответ на
 * вопрос «где её теперь ведут» — в том числе если её потом переложили ещё раз.
 */
async function boardClosing(
  boardId: number, closedAt: string, visibleBoards: readonly Board[],
  cards: readonly CardFact[], isDone: (c: CardFact) => boolean,
): Promise<BoardClosing> {
  const acc = await accountId();
  const snapshot = (await pool.query(
    `SELECT planned_points::float8 AS "plannedPoints", done_points::float8 AS "donePoints",
            planned_cards AS "plannedCards", done_cards AS "doneCards",
            carried_cards AS "carriedCards", goal_achieved AS "goalAchieved"
       FROM board_results
      WHERE board_id = $1 AND account_id = $2
      ORDER BY closed_at DESC
      LIMIT 1`,
    [boardId, acc]
  )).rows[0] as BoardClosing['result'] | undefined;

  // Только карточки, которые смотрящий и так видит на доске: чужие задачи
  // не должны проступать даже числом.
  const ids = cards.map((c) => c.id);
  const elsewhere = ids.length === 0 ? [] : (await pool.query(
    `SELECT board_id AS "boardId", COUNT(*)::int AS cards
       FROM record_locations
      WHERE account_id = $1 AND record_id = ANY($2::bigint[]) AND is_primary AND board_id <> $3
      GROUP BY board_id`,
    [acc, ids, boardId]
  )).rows as Array<{ boardId: number | string; cards: number | string }>;

  const names = new Map(visibleBoards.map((b) => [b.id, b.name]));
  const movedTo: BoardCarryTarget[] = [];
  for (const row of elsewhere) {
    const id = Number(row.boardId);
    const name = names.get(id);
    if (name !== undefined) movedTo.push({ boardId: id, name, cards: Number(row.cards) });
  }

  return {
    closedAt,
    result: snapshot ?? null,
    openCards: cards.filter((c) => c.statusKey !== 'cancelled' && !isDone(c)).length,
    cancelledCards: cards.filter((c) => c.statusKey === 'cancelled').length,
    movedTo: movedTo.sort((a, b) => b.cards - a.cards || a.boardId - b.boardId),
  };
}

const MAX_BURN_DAYS = 120;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Календарный день YYYY-MM-DD плюс n дней — арифметика дат, без поясов. */
function addDays(day: string, n: number): string | null {
  const m = DAY_RE.exec(day);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + n));
  return d.toISOString().slice(0, 10);
}

/** Начало календарного дня в поясе — момент времени, мс. */
function dayStartMs(day: string, timeZone: string): number {
  const m = DAY_RE.exec(day);
  if (!m) return Number.NaN;
  try {
    return zonedDateStart(timeZone, Number(m[1]), Number(m[2]), Number(m[3])).getTime();
  } catch {
    return Number.NaN;
  }
}

/**
 * Линия сгорания по дням спринта.
 *
 * Сутки — по календарю организации, а не UTC (жучок №214): в Якутске карточку,
 * закрытую в 08:00 утра, график относил ко вчерашнему дню, а «сегодня» на нём
 * появлялось только в 09:00 по местному.
 */
export function buildBurn(
  moves: ReadonlyArray<{ recordId: number; at: Date; columnId: number }>,
  points: ReadonlyMap<number, number>,
  doneColumns: ReadonlySet<number>,
  startsOn: string | null,
  endsOn: string | null,
  timeZone = 'UTC',
  now: Date = new Date(),
): BurnPoint[] {
  if (moves.length === 0) return [];
  const first = startsOn ?? localDay(moves[0]!.at, timeZone);
  const last = endsOn ?? localDay(moves[moves.length - 1]!.at, timeZone);
  if (!DAY_RE.test(first) || !DAY_RE.test(last) || last < first) return [];

  const result: BurnPoint[] = [];
  const where = new Map<number, number>();
  let cursor = 0;
  /*
   * Линия заканчивается сегодняшним днём.
   *
   * Раньше она продолжалась до конца спринта горизонтально — будущие дни
   * выглядели как «уже посчитано, дальше ничего не изменится», хотя данных за
   * них попросту нет. Ждущие дни оставляем пустыми.
   */
  const today = localDay(now, timeZone);

  for (let i = 0; i < MAX_BURN_DAYS; i += 1) {
    const day = addDays(first, i);
    if (!day || day > last || day > today) break;
    const next = addDays(day, 1);
    const endOfDay = next ? dayStartMs(next, timeZone) : Number.NaN;
    if (!Number.isFinite(endOfDay)) break;
    while (cursor < moves.length && moves[cursor]!.at.getTime() < endOfDay) {
      const m = moves[cursor]!;
      where.set(m.recordId, m.columnId);
      cursor += 1;
    }
    let done = 0;
    for (const [recordId, columnId] of where) {
      if (doneColumns.has(columnId)) done += points.get(recordId) ?? 0;
    }
    result.push({ date: day, done });
  }
  return result;
}

export interface BoardResult {
  boardId: number;
  name: string;
  closedAt: string;
  plannedPoints: number;
  donePoints: number;
  plannedCards: number;
  doneCards: number;
  carriedCards: number;
  /** Достигнута ли цель спринта (отметка при закрытии); null — без отметки. */
  goalAchieved: boolean | null;
}

/**
 * Закрыть спринт.
 *
 * Итог пишем снимком: после закрытия карточки продолжают жить — их доделывают
 * и переносят, и пересчёт «как сейчас» показал бы не ту скорость, с которой
 * команда закончила спринт. Планировать по такой цифре нельзя.
 *
 * Незакрытые карточки переносим на указанную доску, а не бросаем: работа,
 * которую не успели, должна оказаться в следующем спринте сама, иначе её
 * переносят руками и часть теряется.
 */
export async function closeBoard(
  boardId: number, actorId: number, carryToBoardId: number | null,
  goalAchieved: boolean | null = null, viewer?: Viewer,
  opts?: {
    carryoverRelease?: string | null; carryoverReleaseId?: number | null; forceLeaveOpen?: boolean;
    /** Решение по каждой незаконченной задаче (GitLab #428); нет — все идут на carryToBoardId. */
    decisions?: readonly SprintTaskDecisionInput[];
  }
): Promise<BoardResult> {
  const acc = await accountId();
  if (viewer) {
    // Закрыть спринт — управление доской; доска-приёмник незавершённых
    // принимает карточки, как при обычной постановке: достаточно доступа.
    await assertBoardManage(boardId, viewer);
    if (carryToBoardId != null) await assertBoardAccess(carryToBoardId, viewer);
  }
  const operation: BoardReadOptions = { [COMPLETE_BOARD_OPERATION]: true };
  const boards = await listBoards(undefined, viewer, operation);
  const board = boards.find((b) => b.id === boardId);
  if (!board) throw Object.assign(new Error('Доска не найдена'), { status: 404 });
  if (board.closedAt) throw Object.assign(new Error('Спринт уже закрыт'), { status: 400 });

  // Доска вех (релиз) не может закрыться с брошенными открытыми задачами (GitLab #342).
  if (board.kind === 'milestones') {
    const { closeReleaseBoard } = await import('./release-close.js');
    return closeReleaseBoard(boardId, actorId, {
      carryoverBoardId: carryToBoardId,
      carryoverRelease: opts?.carryoverRelease ?? null,
      ...(opts?.carryoverReleaseId === undefined ? {} : { carryoverReleaseId: opts.carryoverReleaseId }),
      forceLeaveOpen: opts?.forceLeaveOpen,
      goalAchieved,
    }, viewer);
  }

  const summary = await boardSummary(boardId, viewer, operation);
  const doneColumns = new Set(board.columns.filter((c) => c.stage === 'done').map((c) => c.id));
  const cards = await boardCards(boardId, viewer, operation);
  // Незакрытой считаем по тому же правилу, что и сводка: колонка ИЛИ статус.
  // Иначе при закрытии спринта задача, выполненная чек-листом, уезжала бы в
  // следующий спринт как недоделанная.
  const unfinished = cards.filter((c) => !doneColumns.has(c.columnId) && c.statusActive !== false);

  let target: BoardColumn | null = null;
  if (carryToBoardId !== null) {
    const to = boards.find((b) => b.id === carryToBoardId);
    if (!to) throw Object.assign(new Error('Доска для переноса не найдена'), { status: 400 });
    if (to.closedAt) throw Object.assign(new Error('Нельзя переносить в закрытый спринт'), { status: 400 });
    target = to.columns.find((c) => c.stage === 'backlog') ?? to.columns[0] ?? null;
    if (!target) throw Object.assign(new Error('У доски для переноса нет колонок'), { status: 400 });
  }

  const decided = viewer && opts?.decisions
    ? await (await import('./sprint-board-close.js')).prepareBoardClose(
      board, acc, unfinished.map((card) => card.id), opts.decisions, target !== null, viewer)
    : null;
  const carried = decided ? unfinished.filter((card) => decided.carryIds.has(card.id)) : unfinished;

  const row = await tx(async (c) => {
    await decided?.apply(c);
    const res = await c.query(
      `INSERT INTO board_results
         (board_id, account_id, closed_by, planned_points, done_points,
          planned_cards, done_cards, carried_cards, goal_achieved)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING board_id AS "boardId", closed_at AS "closedAt",
                 planned_points::float8 AS "plannedPoints",
                 done_points::float8 AS "donePoints",
                 planned_cards AS "plannedCards", done_cards AS "doneCards",
                 carried_cards AS "carriedCards", goal_achieved AS "goalAchieved"`,
      [boardId, acc, actorId, summary.totalPoints, summary.donePoints,
       summary.totalCards, summary.doneCards, target ? carried.length : 0,
       goalAchieved]
    );
    await c.query('UPDATE boards SET closed_at = now() WHERE id=$1 AND account_id=$2', [boardId, acc]);
    return res.rows[0] as Omit<BoardResult, 'name'>;
  });

  // Перенос делаем после закрытия и по одной карточке: moveRecord умеет
  // проецировать статус и вести журнал, и дублировать это здесь значило бы
  // завести вторую, расходящуюся со временем реализацию.
  if (target) {
    for (const card of carried) {
      await moveRecord(card.id, target.id, actorId, undefined, undefined, viewer, { carriedFromBoardId: boardId });
      /*
       * Главное размещение переезжает вместе с карточкой — без смены статуса.
       *
       * Было (аудит 16.10.2026): главным оставалось место на закрытом спринте,
       * а двигать там нельзя (assertBoardOpen) — перенос на новом спринте
       * больше никогда не менял статус задачи. Статус при этом не трогаем:
       * задача «В работе» не должна откатиться в «Новую» из-за переноса.
       */
      // Два шага в одной транзакции: «одно главное на запись» держит
      // уникальный индекс, и снимать признак надо раньше, чем ставить.
      await tx(async (c) => {
        const was = await c.query(
          'UPDATE record_locations SET is_primary = false WHERE record_id = $1 AND board_id = $2 AND is_primary',
          [card.id, boardId]);
        if (was.rowCount) {
          await c.query('UPDATE record_locations SET is_primary = true WHERE record_id = $1 AND column_id = $2', [card.id, target!.id]);
        }
      });
    }
  }

  return { ...row, name: board.name };
}

/** Итоги закрытых спринтов — от свежих к старым. */
export async function boardResults(limit = 12, viewer?: Viewer): Promise<BoardResult[]> {
  const acc = await accountId();
  const safeLimit = Number.isFinite(limit) ? Math.min(50, Math.max(1, Math.trunc(limit))) : 12;
  const params: unknown[] = [acc, safeLimit];
  let scope = '';
  if (viewer) {
    params.push(viewer.userId);
    scope = `AND ${projectVisibilitySql('b.project_id', `$${params.length}`)}`;
    const projectReadScope = recordReadScopeSql(viewer, params);
    scope += ` AND (b.project_id IS NULL OR EXISTS (
      SELECT 1 FROM records r WHERE r.id = b.project_id AND r.deleted_at IS NULL ${projectReadScope}
    ))`;
  }
  const { rows } = await pool.query(
    `SELECT r.board_id AS "boardId", b.name, r.closed_at AS "closedAt",
            r.planned_points::float8 AS "plannedPoints",
            r.done_points::float8 AS "donePoints",
            r.planned_cards AS "plannedCards", r.done_cards AS "doneCards",
            r.carried_cards AS "carriedCards", r.goal_achieved AS "goalAchieved"
       FROM board_results r JOIN boards b ON b.id = r.board_id
      WHERE r.account_id = $1 AND b.account_id = $1 ${scope}
      ORDER BY r.closed_at DESC
      LIMIT $2`,
    params
  );
  return rows as BoardResult[];
}

/**
 * Быстрое создание задачи прямо в колонке — цепочка Weeek «название →
 * исполнитель → срок».
 *
 * Идём через общий createRecord, а не пишем в records напрямую: там живут
 * правила домена — постановщик, обязательный исполнитель и срок, журнал.
 * Обойти его значило бы получить на доске задачи, которые остальная ERP
 * считает неполноценными.
 */
/**
 * Создать карточку прямо в колонке доски.
 *
 * Исполнитель и срок здесь не обязательны: в «Разработке» задачу заводят в
 * бэклог и разбирают на планировании — требование заранее мешало записать
 * мысль. Метка `_dev` остаётся в записи и снимает то же требование при правке.
 */
export async function createCardInColumn(
  input: {
    columnId: number; title: string;
    assigneeId?: number | null;
    /** Несколько исполнителей сразу; одиночный assigneeId остаётся для совместимости. */
    assigneeIds?: readonly number[];
    dueAt?: string | null; estimate?: number | null;
    /** Согласие завести карточку сверх WIP-лимита колонки (GitLab #107). */
    overWip?: boolean;
  },
  actorId: number, viewer?: Viewer
): Promise<{ recordId: number; statusChanged: boolean }> {
  if (viewer) {
    const boardId = await assertCardCreate(input.columnId, viewer);
    await assertBoardOpen(boardId);
  }
  const { createRecord } = await import('../records.js');
  /*
   * Задача, заведённая на доске проекта, принадлежит этому проекту.
   *
   * Проект был прибит к null: у новой карточки в панели стояло «Проекты —»,
   * тогда как у соседних карточек той же доски проект был заполнен.
   */
  const acc = await accountId();
  const boardProject = (await pool.query(
    `SELECT b.project_id AS "projectId", c.name, c.wip_limit AS "wipLimit"
       FROM board_columns c JOIN boards b ON b.id = c.board_id
      WHERE c.id = $1 AND c.account_id = $2`,
    [input.columnId, acc]
  )).rows[0] as { projectId: number | null; name: string; wipLimit: number | null } | undefined;
  // Лимит — до создания задачи: иначе отказ переноса оставил бы её вне доски.
  if (boardProject && !input.overWip) {
    await assertWipRoom(pool, { id: input.columnId, name: boardProject.name, wipLimit: boardProject.wipLimit }, null);
  }

  const rec = await createRecord({
    objectTypeKey: 'task',
    title: input.title,
    data: { _dev: true, ...(input.estimate != null ? { estimate: input.estimate } : {}) },
    // Список сильнее одиночного поля, но пустой список не должен стирать его:
    // старый клиент шлёт только assigneeId.
    assigneeIds: input.assigneeIds?.length
      ? [...new Set(input.assigneeIds)]
      : (input.assigneeId ? [input.assigneeId] : []),
    dueAt: input.dueAt ?? null,
    teamId: null, projectId: boardProject?.projectId ?? null, counterpartyId: null, parentId: null,
  }, actorId);
  /*
   * Новая карточка встаёт в НАЧАЛО колонки.
   *
   * Раньше ей доставался ранг 0, а порядок внутри колонки — «ранг, затем id»:
   * свежая задача с самым большим id оказывалась в самом низу, и её приходилось
   * искать прокруткой сразу после создания. Жучок №41.
   */
  const top = (await pool.query(
    'SELECT COALESCE(MIN(sort_rank), 0) AS "minRank" FROM record_locations WHERE column_id = $1',
    [input.columnId]
  )).rows[0] as { minRank: number } | undefined;

  const moved = await moveRecord(rec.id, input.columnId, actorId, Number(top?.minRank ?? 0) - 1, undefined, viewer);
  return { recordId: rec.id, statusChanged: moved.statusChanged };
}

/**
 * Добавить колонку в конец доски — «+ Добавить колонку», как в Weeek.
 *
 * Стадию принимаем от вызывающего. Раньше она была жёстко `active`, и колонка,
 * названная человеком «Готово», готовой не становилась: кружок «выполнить» ищет
 * колонку по стадии, а не по имени, и просто не находил её (жучок №55).
 * `active` осталась умолчанием — это верно для большинства новых колонок.
 */
export async function createColumn(
  boardId: number, name: string, stage: ColumnStage = 'active', viewer?: Viewer
): Promise<BoardColumn> {
  if (viewer) await assertBoardManage(boardId, viewer);
  await assertBoardOpen(boardId);
  const acc = await accountId();
  const row = (await pool.query(
    `INSERT INTO board_columns (account_id, board_id, name, position, stage)
     SELECT $1, $2, $3,
            COALESCE((SELECT MAX(position)+1 FROM board_columns WHERE board_id=$2), 0),
            $4
      WHERE EXISTS (SELECT 1 FROM boards b WHERE b.id=$2 AND b.account_id=$1)
     RETURNING id, name, color, position, status_key AS "statusKey", stage,
               wip_limit AS "wipLimit", wip_minutes AS "wipMinutes"`,
    [acc, boardId, plainName(name), stage]
  )).rows[0] as BoardColumn | undefined;
  if (!row) throw Object.assign(new Error('Доска не найдена'), { status: 404 });
  return row;
}

/**
 * Архивировать доски проекта перетаскиванием на «Архив».
 *
 * Каскад: доски закрываются, незакрытые задачи этих досок и все их подзадачи
 * (по дереву parent_id) переводятся в конечный статус «Отменена». Статус
 * меняется одним UPDATE, но каждая смена пишется в журнал записи — массовость
 * операции не повод терять аудит.
 *
 * Если в наборе статусов задач НЕТ ключа 'cancelled' (состав статусов задаёт
 * пользователь в «Настройке»), задачи не трогаются вовсе: без охраны
 * `EXISTS (SELECT 1 FROM target)` подзапрос давал NULL и закрытие доски
 * обнуляло статус всем её задачам и подзадачам. Доски при этом закрываются,
 * а вернувшееся tasks=0 показывает, что переводить было некуда.
 */
export async function archiveBoards(
  boardIds: readonly number[], actorId: number, viewer?: Viewer
): Promise<{ boards: number; tasks: number }> {
  if (boardIds.length === 0) return { boards: 0, tasks: 0 };
  // Архив отменяет все задачи доски — это управление ею (GitLab #133).
  if (viewer) for (const id of new Set(boardIds)) await assertBoardManage(id, viewer);
  const acc = await accountId();
  const taskParams: unknown[] = [acc, [...boardIds], actorId];
  const taskScope = viewer ? recordReadScopeSql(viewer, taskParams) : '';
  return tx(async (c) => {
    const closed = await c.query(
      `UPDATE boards SET closed_at = now()
        WHERE account_id = $1 AND id = ANY($2::bigint[]) AND closed_at IS NULL`,
      [acc, [...boardIds]]
    );

    // Задачи досок + их подзадачи любого уровня, ещё не в конечном статусе.
    const moved = await c.query(
      `WITH RECURSIVE roots AS (
         SELECT DISTINCT l.record_id AS id
           FROM record_locations l
          WHERE l.account_id = $1 AND l.board_id = ANY($2::bigint[])
         UNION
         SELECT r.id FROM records r JOIN roots ON r.parent_id = roots.id WHERE r.account_id = $1
       ), target AS (
         SELECT s.id FROM statuses s
           JOIN status_sets ss ON ss.id = s.status_set_id
           JOIN object_types t ON t.status_set_id = ss.id
          WHERE t.account_id = $1 AND t.key = 'task' AND s.key = 'cancelled'
          LIMIT 1
       ), affected AS (
         SELECT r.id, r.status_id AS old_status
           FROM records r
           JOIN statuses s ON s.id = r.status_id
          WHERE r.id IN (SELECT id FROM roots) AND r.account_id = $1 AND r.deleted_at IS NULL AND s.active ${taskScope}
       ), upd AS (
         UPDATE records r SET status_id = (SELECT id FROM target), status_since = now(), updated_at = now()
          WHERE r.id IN (SELECT id FROM affected)
            AND EXISTS (SELECT 1 FROM target)
          RETURNING r.id
       )
       INSERT INTO record_actions (record_id, author_id, type, payload)
       SELECT a.id, $3, 'status_change',
              jsonb_build_object('from', a.old_status, 'to', (SELECT id FROM target),
                                 'toKey', 'cancelled', 'reason', 'archive')
         FROM affected a
        WHERE EXISTS (SELECT 1 FROM target)
       RETURNING record_id`,
      taskParams
    );

    return { boards: closed.rowCount ?? 0, tasks: moved.rowCount ?? 0 };
  });
}

/**
 * Вернуть доски из архива.
 *
 * Открыть доску мало: архивация отменила её задачи, и без них вернулась бы
 * пустая разметка. Прежний статус не угадывается, а читается — архивация
 * записала его в ленту (`payload.from`, `reason: 'archive'`), и здесь берётся
 * последняя такая запись по каждой задаче. Возвращаем только те, что до сих
 * пор отменены: если человек уже перевёл задачу руками, его решение важнее.
 */
export async function unarchiveBoards(
  boardIds: readonly number[], actorId: number, viewer?: Viewer
): Promise<{ boards: number; tasks: number }> {
  if (boardIds.length === 0) return { boards: 0, tasks: 0 };
  // Возврат из архива меняет статусы всех задач доски — тоже управление ею.
  if (viewer) for (const id of new Set(boardIds)) await assertBoardManage(id, viewer);
  const acc = await accountId();
  const taskParams: unknown[] = [acc, [...boardIds], actorId];
  const taskScope = viewer ? recordReadScopeSql(viewer, taskParams) : '';
  return tx(async (c) => {
    await assertReleasesReturnable(c, boardIds);
    const opened = await c.query(
      `UPDATE boards SET closed_at = NULL, updated_at = now()
        WHERE account_id = $1 AND id = ANY($2::bigint[]) AND closed_at IS NOT NULL`,
      [acc, [...boardIds]]
    );
    await dropStaleReleaseLinks(c, boardIds);
    // Вернувшийся релиз снова не выпущен; запущенный остаётся в работе (GitLab #392).
    await c.query(
      'UPDATE dev_releases SET released_at = NULL, updated_at = now() WHERE account_id = $1 AND board_id = ANY($2::bigint[]) AND released_at IS NOT NULL',
      [acc, [...boardIds]]);

    const restored = await c.query(
      `WITH RECURSIVE roots AS (
         SELECT DISTINCT l.record_id AS id
           FROM record_locations l
          WHERE l.account_id = $1 AND l.board_id = ANY($2::bigint[])
         UNION
         SELECT r.id FROM records r JOIN roots ON r.parent_id = roots.id WHERE r.account_id = $1
       ), last_archive AS (
         SELECT DISTINCT ON (ra.record_id)
                ra.record_id, (ra.payload->>'from')::bigint AS from_status
           FROM record_actions ra
          WHERE ra.record_id IN (SELECT id FROM roots)
            AND ra.type = 'status_change'
            AND ra.payload->>'reason' = 'archive'
          ORDER BY ra.record_id, ra.created_at DESC, ra.id DESC
       ), affected AS (
         SELECT r.id, r.status_id AS cur_status, la.from_status
           FROM records r
           JOIN last_archive la ON la.record_id = r.id
           JOIN statuses s ON s.id = r.status_id
          WHERE s.key = 'cancelled' AND la.from_status IS NOT NULL
            AND r.account_id = $1 AND r.deleted_at IS NULL ${taskScope}
       ), upd AS (
         UPDATE records r
            SET status_id = a.from_status, status_since = now(), updated_at = now()
           FROM affected a
          WHERE r.id = a.id
          RETURNING r.id
       )
       INSERT INTO record_actions (record_id, author_id, type, payload)
       SELECT a.id, $3, 'status_change',
              jsonb_build_object('from', a.cur_status, 'to', a.from_status, 'reason', 'unarchive')
         FROM affected a
       RETURNING record_id`,
      taskParams
    );

    return { boards: opened.rowCount ?? 0, tasks: restored.rowCount ?? 0 };
  });
}
