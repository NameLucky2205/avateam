// «Моя работа» — личный экран раздела «Разработка» (GitLab #388).
//
// Блоки собираются только из того, что ERP и правда знает, включая открытые MR
// на ревью и роли сотрудника в проектах.
//
// Всё ограничено: у каждой выборки свой LIMIT, а шаг пути, блокеры и выкладки
// дочитываются одним запросом на все показанные задачи, а не по задаче.
import { sortProjectRoles, type ProjectRole, type TaskReturnReason } from '@avateam/shared';
import { pool } from '../db.js';
import { parseStoredReturnReason } from './return-reason.js';
import { deliveriesOf } from '../git/deployments.js';
import { accountId, accountTimezone } from '../metamodel.js';
import { visibleDataSql } from '../permissions.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { assigneesOfMany } from '../records/assignees.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { boardCardBlockers, readableBoardProjectSql, type CardBlockerEntry, type EstimateScale } from './boards.js';
import { isSprintRecordDone } from './board-sprints-types.js';
import { deploySchemesSeenBy } from './deploy-scheme.js';
import { OPEN_INTAKE_PREDICATE_SQL } from './intake.js';
import { isHandedOver, isOnProd, workPath, type PathCode, type PathInput, type WorkPath } from './my-work-path.js';
import { readMyReviews, type WorkReview } from './my-work-reviews.js';
import { hiddenProjectRecordIds, memberProjectIdsAmong, notHiddenSql, ownReadScope, type ReadScope } from './project-access.js';
import { readReleases, releaseHeads, releasesOfTasks } from './product-releases.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { myProjectRoles } from './project-roles.js';
import { releaseStates } from './release-state.js';
import { localDay } from './sprint-due.js';
import { estimateSql } from './estimate-sql.js';

export type { WorkReview };

/** Сколько строк показывает блок; остальное — в отборах ниже или в самом спринте. */
export const MY_WORK_LIMITS = {
  decisions: 6, reviews: 10, sprint: 50, sprintScan: 200, waiting: 20, released: 20, releasedScan: 60, releases: 4, milestones: 4,
} as const;
/** Без спринта «недавно дошло до прода» — две недели; дальше полутора месяцев не смотрим. */
const RELEASED_DAYS = 14;
const RELEASED_MAX_DAYS = 45;
/** Релиз, просроченный больше месяца, — забытая веха, а не ближайшее событие. */
const RELEASE_OVERDUE_DAYS = 30;
const DAY_MS = 86_400_000;

export interface WorkRelease {
  /** Карточка вехи; null — релиз назван полем «Исправлено в» или это релиз продукта. */
  id: number | null;
  title: string;
  dueAt: string | null;
  /** Доска релиза продукта (GitLab #386). */
  boardId?: number;
}

/** То, что знает о задаче экран сверх самой строки. */
export interface WorkDetails {
  path: WorkPath;
  /** С какого времени задача на текущем шаге; null — неизвестно. */
  since: string | null;
  /** Последняя смена статуса — возврат с проверки или из закрытых. */
  returned: boolean;
  /** Причина последнего возврата (GitLab #404), если задача сейчас в возврате. */
  returnReason?: { key: TaskReturnReason; label: string; note: string | null } | null;
  release: WorkRelease | null;
  blockedBy: CardBlockerEntry[];
  assignees: Array<{ id: number; name: string }>;
  /** Код на проде и работа сдана: с какого времени. */
  onProdSince: string | null;
}

export interface WorkTask extends WorkDetails {
  id: number;
  seq: number | null;
  title: string;
  statusKey: string | null;
  statusActive: boolean;
  dueAt: string | null;
  priority: number | null;
  estimate: number | null;
  estimateScale: EstimateScale;
  boardId: number;
  boardName: string;
  projectId: number | null;
  projectName: string | null;
  columnName: string;
  columnStage: string | null;
  sprintName?: string | null;
}

export interface WorkDecision {
  kind: 'intake' | 'delete';
  id: number;
  key: string;
  title: string;
  projectId: number | null;
  projectName: string | null;
  /** Кто просит удалить. */
  by: string | null;
  at: string | null;
}

export interface WorkSprint {
  /** null — старая доска-спринт: сам спринт и есть доска. */
  id: number | null;
  boardId: number;
  boardName: string;
  name: string;
  startsOn: string | null;
  endsOn: string | null;
  tasks: number;
  doneTasks: number;
  points: number;
  donePoints: number;
}

export interface WorkReleaseCard {
  /** Веха — номер её карточки; релиз продукта — номер релиза. */
  id: number;
  kind: 'milestone' | 'release';
  title: string;
  projectId: number | null;
  projectName: string | null;
  boardId: number;
  dueAt: string | null;
  total: number;
  completed: number;
}

interface Block<T> { items: T[]; total: number }

export interface MyWork {
  counts: { mine: number; created: number; watching: number };
  /** Роли сотрудника в видимых ему проектах — определяют порядок блоков (GitLab #388). */
  roles: ProjectRole[];
  decisions: Block<WorkDecision>;
  /** Открытые MR, где сотрудник указан ревьюером (GitLab #388). */
  reviews: Block<WorkReview>;
  sprint: Block<WorkTask>;
  waiting: Block<WorkTask>;
  released: Block<WorkTask>;
  sprints: WorkSprint[];
  /** Только открытые релизы продуктов (GitLab #425). */
  releases: WorkReleaseCard[];
  /** Открытые вехи со сроком, отдельно от релизов продуктов (GitLab #425). */
  milestones: WorkReleaseCard[];
}

type Row = Omit<WorkTask, keyof WorkDetails> & { fixedInRelease: string | null };
/** Чего хватает, чтобы дочитать подробности: строка блока или строка общего списка. */
type DetailSource = Pick<Row, 'id' | 'statusKey' | 'columnStage' | 'fixedInRelease'> & { statusActive: boolean | null };

interface Context { acc: number; viewer: Viewer; visibility: ReadScope }

/**
 * Видимость экрана посчитана для своих записей (ownReadScope). Запрос, который
 * трогает чужие — релиз, его задачи, блокер, — сначала называет их здесь.
 */
async function seeing(ctx: Context, ids: readonly number[]): Promise<Context> {
  if (ctx.viewer.role !== 'member' || !ids.length) return ctx;
  const more = await memberProjectIdsAmong(ctx.viewer.userId, ids);
  return { ...ctx, visibility: { ...ctx.visibility, memberProjectIds: [...(ctx.visibility.memberProjectIds ?? []), ...more] } };
}

const iso = (value: Date | string | null): string | null => (value ? new Date(value).toISOString() : null);

/** Размещения задач, которые человеку видны: те же условия, что у списка досок (boardTaskPage). */
function placedSql(ctx: Context, params: unknown[]): { from: string; where: string; readScope: string } {
  params.push(ctx.acc);
  const boardScope = notHiddenSql('b.project_id', ctx.visibility.hiddenIds ?? [], params);
  const readScope = recordReadScopeSql(ctx.viewer, params, ctx.visibility);
  return {
    readScope,
    from: `FROM record_locations l
       JOIN records r ON r.id=l.record_id AND r.account_id=$1 AND r.deleted_at IS NULL
       JOIN object_types t ON t.id=r.object_type_id AND t.account_id=$1 AND t.key='task'
       JOIN boards b ON b.id=l.board_id AND b.account_id=$1 AND b.archived_at IS NULL
       JOIN board_columns c ON c.id=l.column_id AND c.board_id=b.id
       LEFT JOIN records p ON p.id=b.project_id AND p.account_id=$1
       LEFT JOIN statuses s ON s.id=r.status_id`,
    where: `${boardScope} ${readableBoardProjectSql(readScope)} ${readScope}`,
  };
}

const taskFields = (role: Viewer['role']): string => {
  const data = (key: string, expr: string): string => visibleDataSql(role, 'r.object_type_id', key, expr);
  return `r.id, r.seq, r.title, s.key AS "statusKey", ${RECORD_OPEN_SQL} AS "statusActive", r.due_at AS "dueAt",
    ${data('priority', "NULLIF(r.data->>'priority', '')::int")} AS priority,
    ${data('estimate', estimateSql())} AS estimate,
    ${data('fixedInRelease', "NULLIF(btrim(r.data->>'fixedInRelease'), '')")} AS "fixedInRelease",
    b.id AS "boardId", b.name AS "boardName", b.estimate_scale AS "estimateScale",
    b.project_id AS "projectId", p.title AS "projectName", c.name AS "columnName", c.stage AS "columnStage"`;
};

const roleSql = (role: 'assignee' | 'auditor', userParam: string): string =>
  `EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id=r.id AND ra.user_id=${userParam} AND ra.role='${role}')`;

/** Идущие спринты: активные внутри досок и старые доски-спринты, в чьи даты попадает сегодня. */
const sprintsSql = (dayParam: string): string => `
  SELECT sr.record_id, sp.board_id, sp.id AS sprint_id, sp.name, sp.starts_on, sp.ends_on
    FROM dev_board_sprints sp JOIN dev_sprint_records sr ON sr.sprint_id=sp.id AND sr.account_id=$1
   WHERE sp.account_id=$1 AND sp.state='active'
  UNION ALL
  SELECT sl.record_id, sb.id, NULL::bigint, sb.name, sb.starts_on, sb.ends_on
    FROM boards sb JOIN record_locations sl ON sl.board_id=sb.id
   WHERE sb.account_id=$1 AND sb.kind='sprint' AND sb.archived_at IS NULL AND sb.closed_at IS NULL
     AND sb.starts_on <= ${dayParam}::date AND sb.ends_on >= ${dayParam}::date`;

function toRow<T extends Row>(raw: T): T {
  return {
    ...raw, id: Number(raw.id), seq: raw.seq == null ? null : Number(raw.seq), boardId: Number(raw.boardId),
    projectId: raw.projectId == null ? null : Number(raw.projectId), dueAt: iso(raw.dueAt),
  };
}

type SprintRow = Row & {
  sprintId: number | null; sprintName: string; startsOn: string | null; endsOn: string | null;
};

/** Мои задачи идущих спринтов, включая сделанные: по ним считается «сделано из всего». */
async function sprintRows(ctx: Context, today: string): Promise<SprintRow[]> {
  const params: unknown[] = [];
  const { from, where } = placedSql(ctx, params);
  const user = `$${params.push(ctx.viewer.userId)}`;
  const day = `$${params.push(today)}`;
  const { rows } = await pool.query<SprintRow>(
    `WITH sprints AS MATERIALIZED (${sprintsSql(day)})
     SELECT picked.* FROM (
       SELECT DISTINCT ON (r.id) ${taskFields(ctx.viewer.role)},
              sp.sprint_id AS "sprintId", sp.name AS "sprintName",
              to_char(sp.starts_on, 'YYYY-MM-DD') AS "startsOn", to_char(sp.ends_on, 'YYYY-MM-DD') AS "endsOn"
         ${from} JOIN sprints sp ON sp.record_id=r.id AND sp.board_id=b.id
        WHERE ${roleSql('assignee', user)} AND ${NOT_DUPLICATE_SQL} AND ${where}
        ORDER BY r.id, l.is_primary DESC, sp.sprint_id DESC NULLS LAST, l.board_id
     ) picked
     ORDER BY picked."statusActive" DESC, picked.priority ASC NULLS LAST, picked."dueAt" ASC NULLS LAST, picked.id
     LIMIT ${MY_WORK_LIMITS.sprintScan}`, params);
  return rows.map((r) => ({ ...toRow(r), sprintId: r.sprintId == null ? null : Number(r.sprintId) }));
}

/** Есть ли у задачи picked.id открытый блокер. Только для порядка строк: сам блокер показываем по правам. */
const BLOCKED_SQL = `EXISTS (
  SELECT 1 FROM (
    SELECT from_id AS other FROM record_links WHERE to_id=picked.id AND kind='blocks'
    UNION ALL SELECT to_id FROM record_links WHERE from_id=picked.id AND kind='depends') k
    JOIN records r ON r.id=k.other AND r.deleted_at IS NULL
    LEFT JOIN statuses s ON s.id=r.status_id
   WHERE ${RECORD_OPEN_SQL})`;

/** Поставил я, делает другой (или пока никто), и работа уже начата или стоит в спринте. */
async function waitingRows(ctx: Context, today: string): Promise<Block<Row>> {
  const params: unknown[] = [];
  const { from, where } = placedSql(ctx, params);
  const user = `$${params.push(ctx.viewer.userId)}`;
  const day = `$${params.push(today)}`;
  const { rows } = await pool.query<Row & { total: number; unassigned: boolean }>(
    `WITH sprints AS MATERIALIZED (${sprintsSql(day)})
     SELECT picked.*, COUNT(*) OVER ()::int AS total FROM (
       SELECT DISTINCT ON (r.id) ${taskFields(ctx.viewer.role)},
              NOT EXISTS (SELECT 1 FROM record_assignees na WHERE na.record_id=r.id AND na.role='assignee') AS unassigned
         ${from}
        WHERE r.author_id=${user} AND NOT ${roleSql('assignee', user)} AND ${RECORD_OPEN_SQL}
          AND (c.stage NOT IN ('backlog','done','cancelled')
               OR EXISTS (SELECT 1 FROM sprints sp WHERE sp.record_id=r.id AND sp.board_id=b.id))
          AND b.kind <> 'milestones' AND ${where}
        ORDER BY r.id, l.is_primary DESC, l.board_id
     ) picked
     ORDER BY ${BLOCKED_SQL} DESC, picked.unassigned DESC, (picked."columnStage"='review') DESC,
              picked."dueAt" ASC NULLS LAST, picked.id
     LIMIT ${MY_WORK_LIMITS.waiting}`, params);
  return { total: rows[0]?.total ?? 0, items: rows.map(({ total: _t, unassigned: _u, ...r }) => toRow(r)) };
}

/** Мои задачи с недавней выкладкой. Прод это или нет, решает схема проекта — её смотрим после. */
async function deliveredRows(ctx: Context, since: Date): Promise<Row[]> {
  const params: unknown[] = [];
  const { from, where } = placedSql(ctx, params);
  const user = `$${params.push(ctx.viewer.userId)}`;
  const after = `$${params.push(since.toISOString())}`;
  const { rows } = await pool.query<Row & { lastDeploy: Date }>(
    `SELECT picked.* FROM (
       SELECT DISTINCT ON (r.id) ${taskFields(ctx.viewer.role)}, dl.at AS "lastDeploy"
         ${from}
         JOIN (SELECT record_id, max(deployed_at) AS at FROM git_record_deliveries
                WHERE account_id=$1 AND deployed_at >= ${after}::timestamptz GROUP BY record_id) dl ON dl.record_id=r.id
        WHERE ${roleSql('assignee', user)} AND ${where}
        ORDER BY r.id, l.is_primary DESC, l.board_id
     ) picked
     ORDER BY picked."lastDeploy" DESC, picked.id DESC
     LIMIT ${MY_WORK_LIMITS.releasedScan}`, params);
  return rows.map(({ lastDeploy: _l, ...r }) => toRow(r));
}

/** Решения, о которых ERP знает: разбор входящих на мне и просьбы удалить мою задачу. */
async function decisions(ctx: Context): Promise<Block<WorkDecision>> {
  const params: unknown[] = [ctx.acc, ctx.viewer.userId];
  const readScope = recordReadScopeSql(ctx.viewer, params, ctx.visibility);
  const base = `FROM records r
       JOIN object_types ot ON ot.id=r.object_type_id AND ot.account_id=$1 AND ot.key='task'
       LEFT JOIN statuses s ON s.id=r.status_id
       LEFT JOIN records p ON p.id=r.project_id AND p.account_id=$1`;
  const { rows } = await pool.query<Omit<WorkDecision, 'key'> & { total: number }>(
    `SELECT found.*, COUNT(*) OVER ()::int AS total FROM (
       SELECT 'delete' AS kind, r.id, r.title, r.project_id AS "projectId", p.title AS "projectName",
              ${displayNameSql('du')} AS by, r.delete_requested_at AS at
         ${base} LEFT JOIN users du ON du.id=r.delete_requested_by AND du.account_id=$1
        WHERE r.account_id=$1 AND r.deleted_at IS NULL AND r.delete_requested_at IS NOT NULL
          AND r.author_id=$2 AND r.delete_requested_by IS DISTINCT FROM $2
          AND EXISTS (SELECT 1 FROM record_locations dl WHERE dl.record_id=r.id) ${readScope}
       UNION ALL
       SELECT 'intake', r.id, r.title, r.project_id, p.title, NULL, r.created_at
         ${base} LEFT JOIN dev_intake_state dis ON dis.record_id=r.id AND dis.account_id=r.account_id
        WHERE r.account_id=$1 AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
          AND r.id IN (SELECT ia.record_id FROM record_assignees ia WHERE ia.user_id=$2 AND ia.role='assignee')
          AND ${RECORD_OPEN_SQL} AND ${OPEN_INTAKE_PREDICATE_SQL} ${readScope}
     ) found
     ORDER BY found.kind, found.at, found.id
     LIMIT ${MY_WORK_LIMITS.decisions}`, params);
  const keyOf = taskKeyFormatter(await projectKeysOfRecords(rows.map((r) => Number(r.id)), ctx.acc));
  return {
    total: rows[0]?.total ?? 0,
    items: rows.map(({ total: _t, ...r }) => ({
      ...r, id: Number(r.id), key: keyOf(Number(r.id)), at: iso(r.at),
      projectId: r.projectId == null ? null : Number(r.projectId),
    })),
  };
}

/** Числа на отборах. Считаем открытые задачи досок — столько же покажет сам список. */
async function counts(ctx: Context): Promise<MyWork['counts']> {
  const params: unknown[] = [];
  const { from, where } = placedSql(ctx, params);
  const user = `$${params.push(ctx.viewer.userId)}`;
  const { rows } = await pool.query<MyWork['counts']>(
    `WITH roles AS MATERIALIZED (
       SELECT record_id, bool_or(role='assignee') AS mine, bool_or(role='auditor') AS watching
         FROM record_assignees WHERE user_id=${user} AND role IN ('assignee','auditor') GROUP BY record_id)
     SELECT COUNT(DISTINCT r.id) FILTER (WHERE ro.mine)::int AS mine,
            COUNT(DISTINCT r.id) FILTER (WHERE r.author_id=${user})::int AS created,
            COUNT(DISTINCT r.id) FILTER (WHERE ro.watching)::int AS watching
       ${from} LEFT JOIN roles ro ON ro.record_id=r.id
      WHERE (ro.record_id IS NOT NULL OR r.author_id=${user}) AND ${RECORD_OPEN_SQL} AND ${where}`, params);
  return rows[0] ?? { mine: 0, created: 0, watching: 0 };
}

/**
 * Релизы продуктов и вехи раздельно (GitLab #425): в «Релизах» только открытые
 * релизы продуктов (чтобы совпадать с «Проектами», «Релизами» и «Отчётами»),
 * а вехи со сроком идут отдельным списком. Доска релиза — это он сам, поэтому
 * её карточки в вехи не попадают. Сначала то, где у человека есть работа.
 */
async function releasesAndMilestones(
  ctx: Context, projectIds: readonly number[],
): Promise<{ releases: WorkReleaseCard[]; milestones: WorkReleaseCard[] }> {
  const heads = await releaseHeads(ctx.viewer, 'all', { openOnly: true });
  const [milestones, products] = await Promise.all([
    milestoneCards(ctx, projectIds, heads.map((h) => h.boardId)),
    readReleases(ctx.viewer, { releaseIds: heads.map((h) => h.id) }, { openOnly: true }),
  ]);
  const mine = new Set<number | null>(projectIds);
  const byDate = (a: WorkReleaseCard, b: WorkReleaseCard): number =>
    (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999') || a.id - b.id;
  const releases = products.map((r) => ({
    mine: mine.has(r.productId) || r.projects.some((p) => p.projectId !== null && mine.has(p.projectId)),
    card: {
      id: r.id, kind: 'release' as const, title: r.name, projectId: r.productId, projectName: r.productName, boardId: r.boardId,
      dueAt: r.endsOn ? `${r.endsOn}T00:00:00.000Z` : null, total: r.total, completed: r.closed,
    },
  }))
    .sort((a, b) => Number(b.mine) - Number(a.mine) || byDate(a.card, b.card))
    .slice(0, MY_WORK_LIMITS.releases).map((x) => x.card).sort(byDate);
  return { releases, milestones };
}

/** Ближайшие открытые вехи со сроком: сначала проекты, где у человека есть работа. */
async function milestoneCards(
  own: Context, projectIds: readonly number[], releaseBoardIds: readonly number[],
): Promise<WorkReleaseCard[]> {
  const oldest = new Date(Date.now() - RELEASE_OVERDUE_DAYS * DAY_MS).toISOString();
  // Вехи и их задачи — чаще чужие: право на них проверяем поимённо.
  const { rows: cards } = await pool.query<{ id: string }>(
    `WITH cards AS MATERIALIZED (
       SELECT l.record_id AS id
         FROM boards b JOIN record_locations l ON l.board_id=b.id JOIN records r ON r.id=l.record_id
        WHERE b.account_id=$1 AND b.kind='milestones' AND b.archived_at IS NULL AND b.closed_at IS NULL
          AND NOT (b.id = ANY($3::bigint[])) AND r.deleted_at IS NULL AND r.due_at >= $2::timestamptz)
     SELECT id FROM cards
     UNION SELECT r.id FROM records r WHERE r.parent_id IN (SELECT id FROM cards) AND r.deleted_at IS NULL`,
    [own.acc, oldest, [...releaseBoardIds]]);
  if (!cards.length) return [];
  const ctx = await seeing(own, cards.map((r) => Number(r.id)));
  const params: unknown[] = [];
  const { from, where, readScope } = placedSql(ctx, params);
  const mine = `$${params.push([...projectIds])}`;
  const since = `$${params.push(oldest)}`;
  const skipped = `$${params.push([...releaseBoardIds])}`;
  const { rows } = await pool.query<Omit<WorkReleaseCard, 'kind'>>(
    `WITH picked AS MATERIALIZED (
       SELECT m.* FROM (
         SELECT DISTINCT ON (r.id) r.id, r.title, r.due_at AS "dueAt", b.id AS "boardId",
                b.project_id AS "projectId", p.title AS "projectName"
           ${from}
          WHERE b.kind='milestones' AND b.closed_at IS NULL AND NOT (b.id = ANY(${skipped}::bigint[])) AND r.due_at >= ${since}::timestamptz AND ${RECORD_OPEN_SQL}
            AND NOT EXISTS (SELECT 1 FROM record_locations pl WHERE pl.board_id=b.id AND pl.record_id=r.parent_id)
            AND ${where}
          ORDER BY r.id, l.is_primary DESC, l.board_id) m
        ORDER BY (m."projectId" = ANY(${mine}::bigint[])) IS TRUE DESC, m."dueAt", m.id
        LIMIT ${MY_WORK_LIMITS.milestones})
     SELECT picked.*, COALESCE(ch.total, 0)::int AS total, COALESCE(ch.completed, 0)::int AS completed
       FROM picked LEFT JOIN LATERAL (
         SELECT count(*) AS total, count(*) FILTER (WHERE NOT ${RECORD_OPEN_SQL}) AS completed
           FROM records r JOIN object_types ot ON ot.id=r.object_type_id AND ot.key='task'
           LEFT JOIN statuses s ON s.id=r.status_id
          WHERE r.account_id=$1 AND r.parent_id=picked.id AND r.deleted_at IS NULL AND ${NOT_DUPLICATE_SQL} ${readScope}
       ) ch ON true
      ORDER BY picked."dueAt", picked.id`, params);
  return rows.map((r) => ({
    ...r, kind: 'milestone' as const, id: Number(r.id), boardId: Number(r.boardId),
    dueAt: r.dueAt ? new Date(r.dueAt).toISOString() : null,
    projectId: r.projectId == null ? null : Number(r.projectId),
  }));
}

/** Последняя смена статуса каждой задачи и был ли это возврат с проверки или из закрытых. */
async function lastStatusChanges(ids: readonly number[], acc: number): Promise<Map<number, {
  at: string;
  returned: boolean;
  returnReason: { key: TaskReturnReason; label: string; note: string | null } | null;
}>> {
  const { rows } = await pool.query<{
    id: string; at: Date; returned: boolean; returnReason: string | null; returnNote: string | null;
  }>(
    `SELECT last.record_id AS id, last.created_at AS at,
            COALESCE(t.active IS NOT FALSE AND (f.active IS FALSE OR (f.key='review' AND t.position < f.position)), false) AS returned,
            last.payload->>'returnReason' AS "returnReason",
            last.payload->>'returnNote' AS "returnNote"
       FROM (SELECT DISTINCT ON (a.record_id) a.record_id, a.created_at, a.payload
               FROM record_actions a WHERE a.record_id = ANY($1::bigint[]) AND a.type='status_change'
              ORDER BY a.record_id, a.id DESC) last
       JOIN records r ON r.id=last.record_id AND r.account_id=$2
       JOIN object_types ot ON ot.id=r.object_type_id
       LEFT JOIN statuses f ON f.status_set_id=ot.status_set_id AND f.key=last.payload->>'fromKey'
       LEFT JOIN statuses t ON t.status_set_id=ot.status_set_id AND t.key=last.payload->>'toKey'`,
    [[...ids], acc]);
  return new Map(rows.map((r) => [Number(r.id), {
    at: r.at.toISOString(),
    returned: r.returned,
    returnReason: r.returned ? parseStoredReturnReason(r.returnReason, r.returnNote) : null,
  }]));
}

/** Веха, в которую входит задача: её карточка-родитель на доске вех. */
async function milestonesOf(ids: readonly number[], ctx: Context): Promise<Map<number, WorkRelease>> {
  const params: unknown[] = [ctx.acc, [...ids]];
  const readScope = recordReadScopeSql(ctx.viewer, params, ctx.visibility);
  const { rows } = await pool.query<{ child: string; id: string; title: string; dueAt: Date | null }>(
    `SELECT child.id AS child, r.id, r.title, r.due_at AS "dueAt"
       FROM records child JOIN records r ON r.id=child.parent_id AND r.account_id=$1 AND r.deleted_at IS NULL
      WHERE child.account_id=$1 AND child.id = ANY($2::bigint[])
        AND EXISTS (SELECT 1 FROM record_locations ml JOIN boards mb ON mb.id=ml.board_id
                     WHERE ml.record_id=r.id AND mb.kind='milestones' AND mb.archived_at IS NULL) ${readScope}`, params);
  return new Map(rows.map((r) => [Number(r.child), { id: Number(r.id), title: r.title, dueAt: iso(r.dueAt) }]));
}

/** Чужие записи, которые назовёт строка задачи: родитель-веха и другой конец связи «блокирует». */
async function neighbours(ids: readonly number[]): Promise<number[]> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT parent_id AS id FROM records WHERE id = ANY($1::bigint[]) AND parent_id IS NOT NULL
     UNION SELECT from_id FROM record_links WHERE to_id = ANY($1::bigint[]) AND kind IN ('blocks','depends')
     UNION SELECT to_id FROM record_links WHERE from_id = ANY($1::bigint[]) AND kind IN ('blocks','depends')`, [[...ids]]);
  return rows.map((r) => Number(r.id));
}

/** Шаг пути, релиз, блокеры и исполнители — по одному запросу на все показанные задачи. */
async function detailsOf(rows: readonly DetailSource[], own: Context): Promise<Map<number, WorkDetails>> {
  const out = new Map<number, WorkDetails>();
  const ids = [...new Set(rows.map((r) => r.id))];
  if (!ids.length) return out;
  const [schemes, changes, people, ctx] = await Promise.all([
    deploySchemesSeenBy(ids, own.viewer),
    lastStatusChanges(ids, own.acc),
    assigneesOfMany(ids),
    neighbours(ids).then((around) => seeing(own, around)),
  ]);
  const [states, deliveries, milestones, productReleases, blockers] = await Promise.all([
    releaseStates(ids, schemes),
    deliveriesOf(ids, schemes),
    milestonesOf(ids, ctx),
    releasesOfTasks(own.viewer, ids),
    boardCardBlockers(ids, ctx.acc, ctx.viewer, ctx.visibility),
  ]);
  for (const row of rows) {
    const state = states.get(row.id);
    const delivered = (deliveries.get(row.id) ?? []).filter((d) => d.deployedAt && !d.failedLast);
    const code: PathCode = {
      stages: schemes.get(row.id)?.stages.map((s) => s.name) ?? null,
      reached: state?.reached ?? null, live: state?.live ?? false, endsOnProd: state?.kind === 'prod',
      delivered: [...new Set(delivered.map((d) => d.stage))],
    };
    const input: PathInput = { open: row.statusActive !== false, statusKey: row.statusKey, columnStage: row.columnStage, code };
    const onProd = isHandedOver(input) && isOnProd(code);
    const prodAt = state?.since ?? delivered.filter((d) => d.stage === 'prod').map((d) => d.deployedAt!).sort().at(-1) ?? null;
    const change = changes.get(row.id);
    const path = workPath(input);
    const product = productReleases.get(row.id);
    out.set(row.id, {
      path,
      // На этапах выкладки время смены статуса ни о чём не говорит — там своё «с какого дня».
      since: onProd ? prodAt : path.current <= 2 ? change?.at ?? null : null,
      returned: input.open && (change?.returned ?? false),
      returnReason: input.open && change?.returned ? (change.returnReason ?? null) : null,
      release: milestones.get(row.id)
        ?? (product ? { id: null, title: product.name, dueAt: product.endsOn, boardId: product.boardId } : null)
        ?? (row.fixedInRelease ? { id: null, title: row.fixedInRelease, dueAt: null } : null),
      blockedBy: blockers.get(row.id)?.blockedBy ?? [],
      assignees: (people.get(row.id) ?? []).filter((p) => p.role === 'assignee').map((p) => ({ id: p.id, name: p.name })),
      onProdSince: onProd ? prodAt : null,
    });
  }
  return out;
}

/** Мои идущие спринты с моим «сделано из всего». */
export function sprintTotals(rows: readonly SprintRow[]): WorkSprint[] {
  const out = new Map<string, WorkSprint>();
  for (const r of rows) {
    if (r.statusKey === 'cancelled' || r.columnStage === 'cancelled') continue;
    const key = `${r.boardId}:${r.sprintId ?? ''}`;
    const sum = out.get(key) ?? {
      id: r.sprintId, boardId: r.boardId, boardName: r.boardName, name: r.sprintName, startsOn: r.startsOn, endsOn: r.endsOn,
      tasks: 0, doneTasks: 0, points: 0, donePoints: 0,
    };
    const points = r.estimate != null && Number.isFinite(Number(r.estimate)) ? Number(r.estimate) : 0;
    const done = isSprintRecordDone(r);
    sum.tasks += 1;
    sum.points += points;
    if (done) { sum.doneTasks += 1; sum.donePoints += points; }
    out.set(key, sum);
  }
  return [...out.values()].sort((a, b) => b.tasks - b.doneTasks - (a.tasks - a.doneTasks) || a.boardId - b.boardId);
}

/** Весь экран одним ответом. Встречи — отдельно (calendar/model.ts): сбой календаря не должен прятать работу. */
export async function readMyWork(viewer: Viewer): Promise<MyWork> {
  const ctx: Context = { acc: await accountId(), viewer, visibility: await ownReadScope(viewer) };
  const today = localDay(new Date(), await accountTimezone());
  const staff = viewer.isStaff !== false;
  const [sprintAll, waiting, decided, reviews, projectRoles, numbers] = await Promise.all([
    sprintRows(ctx, today),
    // Клиенту срезы постановщика, разбор, ревью и роли не показываем — как и в списках задач (task-view-scope.ts).
    staff ? waitingRows(ctx, today) : { items: [] as Row[], total: 0 },
    staff ? decisions(ctx) : { items: [], total: 0 },
    staff ? readMyReviews(ctx.acc, viewer, MY_WORK_LIMITS.reviews, ctx.visibility.hiddenIds ?? []) : { items: [] as WorkReview[], total: 0 },
    staff ? myProjectRoles(viewer, ctx.visibility) : [],
    counts(ctx),
  ]);
  const roles = sortProjectRoles(projectRoles.flatMap((p) => p.roles));
  const sprints = sprintTotals(sprintAll);
  const now = Date.now();
  const started = sprints.map((s) => Date.parse(s.startsOn ?? '')).filter((at) => at <= now);
  const sprintStart = started.length ? Math.min(...started) : now - RELEASED_DAYS * DAY_MS;
  const since = new Date(Math.max(now - RELEASED_MAX_DAYS * DAY_MS, sprintStart));
  const openSprint = sprintAll.filter((r) => r.statusActive && r.columnStage !== 'done' && r.columnStage !== 'cancelled');
  const projectIds = [...new Set([...sprintAll, ...waiting.items].flatMap((r) => r.projectId ?? []))];
  const [delivered, { releases: releaseCards, milestones: milestoneList }] = await Promise.all([
    deliveredRows(ctx, since), releasesAndMilestones(ctx, projectIds),
  ]);

  const details = await detailsOf([...openSprint, ...waiting.items, ...delivered], ctx);
  const withDetails = <T extends Row>({ fixedInRelease: _f, ...row }: T): Omit<T, 'fixedInRelease'> & WorkDetails =>
    ({ ...row, ...details.get(row.id)! });
  const released = delivered.map(withDetails)
    .filter((t) => t.onProdSince && Date.parse(t.onProdSince) >= since.getTime())
    .sort((a, b) => b.onProdSince!.localeCompare(a.onProdSince!));
  // Доехавшее до прода ждёт не работы, а «Завершить» — в спринте второй раз не повторяем.
  const shown = new Set(released.map((t) => t.id));
  const sprint = openSprint.filter((r) => !shown.has(r.id)).map(withDetails)
    .sort((a, b) => Number(b.returned) - Number(a.returned));
  return {
    counts: staff ? numbers : { ...numbers, created: 0, watching: 0 },
    roles,
    decisions: decided,
    reviews,
    sprint: {
      total: sprint.length,
      items: sprint.slice(0, MY_WORK_LIMITS.sprint)
        .map(({ sprintId: _i, startsOn: _s, endsOn: _e, ...task }) => task),
    },
    waiting: { total: waiting.total, items: waiting.items.map(withDetails) },
    released: { total: released.length, items: released.slice(0, MY_WORK_LIMITS.released) },
    sprints,
    releases: releaseCards,
    milestones: milestoneList,
  };
}

/** Те же подробности для страницы общего списка (до ста строк), чтобы строки везде выглядели одинаково. */
export async function withWorkDetails<T extends { id: number; statusKey: string | null; statusActive: boolean | null }>(
  viewer: Viewer, rows: readonly T[],
): Promise<Array<T & WorkDetails & { estimate: number | null; estimateScale: EstimateScale }>> {
  if (!rows.length) return [];
  // Сами строки уже отобраны по правам; проверять остаётся соседей — их назовёт detailsOf.
  const ctx: Context = {
    acc: await accountId(), viewer, visibility: { hiddenIds: await hiddenProjectRecordIds(viewer.userId), memberProjectIds: [] },
  };
  const { rows: extra } = await pool.query<{
    id: string; estimate: number | null; fixedInRelease: string | null; estimateScale: EstimateScale; columnStage: string | null;
  }>(
    `SELECT DISTINCT ON (r.id) r.id,
            ${visibleDataSql(viewer.role, 'r.object_type_id', 'estimate', estimateSql())} AS estimate,
            ${visibleDataSql(viewer.role, 'r.object_type_id', 'fixedInRelease', "NULLIF(btrim(r.data->>'fixedInRelease'), '')")} AS "fixedInRelease",
            b.estimate_scale AS "estimateScale", c.stage AS "columnStage"
       FROM records r JOIN record_locations l ON l.record_id=r.id
       JOIN boards b ON b.id=l.board_id AND b.archived_at IS NULL JOIN board_columns c ON c.id=l.column_id
      WHERE r.account_id=$1 AND r.id = ANY($2::bigint[])
      ORDER BY r.id, l.is_primary DESC, l.board_id`, [ctx.acc, rows.map((r) => Number(r.id))]);
  const extraOf = new Map(extra.map((e) => [Number(e.id), e]));
  const details = await detailsOf(rows.map((r) => ({
    id: Number(r.id), statusKey: r.statusKey, statusActive: r.statusActive,
    columnStage: extraOf.get(Number(r.id))?.columnStage ?? null, fixedInRelease: extraOf.get(Number(r.id))?.fixedInRelease ?? null,
  })), ctx);
  return rows.map((r) => ({
    ...r, ...details.get(Number(r.id))!,
    estimate: extraOf.get(Number(r.id))?.estimate ?? null, estimateScale: extraOf.get(Number(r.id))?.estimateScale ?? 'number',
  }));
}
