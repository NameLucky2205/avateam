// Экран «Бэклог» проекта (GitLab #380): очередь принятых задач, вехи и спринты.
//
// Чтение — фиксированное число запросов на проект, сколько бы задач в нём ни
// было: ни одного запроса на строку. Видимость считается один раз (readScopeOf)
// и проверяется одним проходом по отобранным записям — как у карточек доски.
// Очередь ограничена BACKLOG_LIMIT строк; сколько всего — в total.

import { normalizeTaskComponent, normalizeTaskSeverity } from '@avateam/shared';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { visibleDataSql } from '../permissions.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { boardColumnsCte, mainPlacesOfAllSql, MILESTONE_CARD_SQL } from './backlog-sql.js';
import { canChangeCardSql } from './boards.js';
import { parseReleaseTransferCount, releaseChoices, releasesOfTasks, type ReleaseHead, type TaskRelease } from './product-releases.js';
import { openWaitingTicketExistsSql, waitingTicketCountsForTasks } from '../helpdesk/dev-feedback.js';
import { OPEN_INTAKE_PREDICATE_SQL } from './intake.js';
import { authorKindOf, labelsOf, type IntakeAuthorKind } from './intake-authors.js';
import { httpError } from './intake-common.js';
import { assertProjectAccess, readScopeOf, type ReadScope } from './project-access.js';
import { readCarries } from './sprint-carries.js';
import { estimateSql } from './estimate-sql.js';

/** Больше строк экран за раз не получает: остальное видно по total. */
export const BACKLOG_LIMIT = 1000;
const ARCHIVE_LIMIT = 200;
const MILESTONE_LIMIT = 200;
/** По скольким последним спринтам считается скорость. */
const VELOCITY_SPRINTS = 5;
/** Глубже этого веху у задачи не ищем: веха → задача → подзадача. */
const MILESTONE_DEPTH = 4;
/** Сколько знаков описания просматриваем в поисках критерия приёмки. */
const DESCRIPTION_SCAN = 20_000;

/** Отметка в ленте: задачу убрали в архив из бэклога. По ней же её находят и возвращают. */
export const BACKLOG_ARCHIVE_KIND = 'backlog_archive';

export interface BacklogItem {
  id: number;
  title: string;
  authorName: string | null;
  authorKind: IntakeAuthorKind;
  /** Кто принял из «Разбора»; null — задачу завели сразу в бэклог. */
  triagedByName: string | null;
  /** С какого дня задача в бэклоге: когда приняли, а если не разбирали — когда завели. */
  since: string;
  /** Последняя правка задачи — по ней «Не трогали 60 дней». */
  updatedAt: string;
  estimate: number | null;
  severity: string | null;
  component: string | null;
  labels: string[];
  milestoneId: number | null;
  /** Релиз продукта; null — нет или продукт смотрящему не виден (GitLab #386). */
  release: TaskRelease | null;
  /** Родитель, если это не веха: веху такой подзадаче задаёт он. */
  parentId: number | null;
  /** Запланированный спринт; null — задача в очереди. */
  sprintId: number | null;
  /** Доска, где стоит карточка; null — задача принята без доски. */
  boardId: number | null;
  hasDescription: boolean;
  hasAcceptance: boolean;
  /** Сколько открытых задач её блокируют. */
  blockers: number;
  /** Сколько закрытых спринтов задача прошла несделанной (GitLab #405). */
  carries: number;
  /** Сколько раз задачу переносили между релизами (GitLab #416). */
  releaseTransferCount: number;
  /** Сколько открытых обращений клиентов ждут эту задачу (GitLab #417). */
  waitingTicketCount: number;
  canChange: boolean;
}

export interface BacklogMilestone {
  id: number;
  title: string;
  dueAt: string | null;
  /** Всё открытое в вехе, включая взятое в работу: по нему видно, успеваем ли. */
  openTasks: number;
  openPoints: number;
  unestimated: number;
}

export interface BacklogSprint {
  id: number;
  /** board — доска-спринт прежнего образца: берут в неё переносом карточки. */
  source: 'sprint' | 'board';
  boardId: number;
  name: string;
  state: 'planned' | 'active';
  startsOn: string | null;
  endsOn: string | null;
  tasks: number;
  points: number;
  donePoints: number;
  /** Сделано задач: без оценок готовность считают ими. */
  doneTasks: number;
}

export interface BacklogVelocity {
  /** Среднее число очков за спринт. */
  points: number;
  sprints: number;
  /** Очков за календарный день — для прогноза до срока вехи. */
  perDay: number;
}

export interface BacklogResult {
  projectId: number;
  taskKey: string | null;
  items: BacklogItem[];
  /** Сколько задач в очереди и в запланированных спринтах на самом деле. */
  total: number;
  limit: number;
  milestones: BacklogMilestone[];
  sprints: BacklogSprint[];
  /** Незакрытые релизы продукта проекта; у проекта без продукта — пусто. */
  releases: ReleaseHead[];
  velocity: BacklogVelocity | null;
}

export interface ArchivedBacklogItem {
  id: number;
  title: string;
  archivedAt: string;
  archivedByName: string | null;
  canChange: boolean;
}

interface QueueRow {
  id: number | string;
  title: string;
  authorName: string | null;
  authorUserKind: string | null;
  authorLogin: string | null;
  authorId: number | string | null;
  triagedByName: string | null;
  since: Date | string;
  updatedAt: Date | string;
  estimate: number | string | null;
  severity: string | null;
  component: string | null;
  labels: unknown;
  milestoneId: number | string | null;
  parentId: number | string | null;
  sprintId: number | string | null;
  boardId: number | string | null;
  hasDescription: boolean;
  hasAcceptance: boolean;
  releaseTransferCount: string | null;
  /** null — у задачи нет автора, и сравнивать не с кем. */
  canChange: boolean | null;
  total: number | string;
}

const num = (v: number | string | null | undefined): number | null => (v == null ? null : Number(v));
const iso = (v: Date | string): string => new Date(v).toISOString();

export async function assertBacklogAccess(projectId: number, viewer: Viewer): Promise<void> {
  if (!viewer.isStaff) throw httpError(403, 'Доступно сотрудникам');
  await assertProjectAccess(projectId, viewer);
}

/**
 * Запись по номеру. Не «JOIN records»: OFFSET 0 не даёт базе поменять порядок. Когда она ошибалась в
 * числе задач аккаунта (ждала 2, было 4223), обычное соединение сравнивало каждую задачу проекта с
 * каждой задачей аккаунта — 12 миллионов пар и две секунды на 3000 задач (GitLab #402).
 */
const recordByIdSql = (idSql: string, alias: string): string =>
  `CROSS JOIN LATERAL (SELECT * FROM records WHERE id = ${idSql} OFFSET 0) ${alias}`;

/**
 * Вехи проекта — как в роадмапе: карточка доски вех без родителя на этой доске.
 * Задача, которую на доску вех поставила привязка к релизу, вехой не считается:
 * у неё есть рабочая доска, а своих подзадач нет.
 */
const MILESTONES_CTE = `SELECT r.id, r.title, r.due_at
     FROM boards b
     JOIN record_locations l ON l.board_id = b.id AND l.account_id = $1
     ${recordByIdSql('l.record_id', 'r')}
     JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
     LEFT JOIN statuses s ON s.id = r.status_id
    WHERE b.account_id = $1 AND b.project_id = $2 AND b.kind = 'milestones' AND r.deleted_at IS NULL
      AND b.archived_at IS NULL AND b.closed_at IS NULL
      AND ${RECORD_OPEN_SQL}
      AND ${MILESTONE_CARD_SQL}`;

/** Критерий приёмки: своё поле задачи или раздел в описании. */
const ACCEPTANCE_RE = '(критери[йи][[:space:]]+(при[её]мки|готовности)|готово,[[:space:]]*когда|acceptance criteria)';

/** Задачи, взятые в запланированный или идущий спринт открытой доски. */
const OPEN_SPRINT_SQL = `dev_sprint_records sr
             JOIN dev_board_sprints sp ON sp.id = sr.sprint_id
             JOIN boards b ON b.id = sp.board_id AND b.archived_at IS NULL AND b.closed_at IS NULL
            WHERE sr.account_id = $1 AND sp.state IN ('planned', 'active')`;

/**
 * Очередь проекта без подробностей: $1 — аккаунт, $2 — проект.
 * countOnly — для числа на вкладке (nav-counts.ts): задачи открытых спринтов сразу отброшены, sprint_id всегда NULL.
 *
 * Запись читается один раз, в own (или в task — у задач без проекта): там же права, тип и статус.
 * «Разбор» и место на доске приходят наборами и складываются группировкой, а не соединением: поиск на
 * каждую задачу дорог, а размера CTE планировщик не знает и сравнивал бы каждую задачу с каждой (GitLab #402).
 */
function queueCtes(scope: string, countOnly = false): string {
  const fields = `r.id, r.parent_id, r.data->'_dev' = 'true'::jsonb AS is_dev,
              (s.id IS NULL OR s.is_initial) AS not_started,
              -- Ждёт ли задача разбора, если строки «Разбора» у неё нет: правило то же, dis пуст.
              ${OPEN_INTAKE_PREDICATE_SQL} AS waits`;
  const joins = `JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
         LEFT JOIN statuses s ON s.id = r.status_id
        CROSS JOIN (SELECT NULL::bigint AS record_id, NULL::text AS state) dis`;
  const open = `r.deleted_at IS NULL AND r.delete_requested_at IS NULL AND ${RECORD_OPEN_SQL} ${scope}`;
  return `WITH own AS MATERIALIZED (
       SELECT ${fields}
         FROM records r
         ${joins}
        WHERE r.account_id = $1 AND r.project_id = $2 AND ${open}
     ),
     task AS MATERIALIZED (
       SELECT * FROM own
       UNION ALL
       -- Задача без проекта относится к проекту своей доски; DISTINCT — досок может быть несколько.
       SELECT DISTINCT ${fields}
         FROM boards b
         JOIN record_locations l ON l.board_id = b.id
         ${recordByIdSql('l.record_id', 'r')}
         ${joins}
        WHERE b.account_id = $1 AND b.project_id = $2 AND b.archived_at IS NULL
          AND l.record_id NOT IN (SELECT id FROM own)
          AND r.project_id IS NULL AND ${open}
     ),
     place AS MATERIALIZED (${mainPlacesOfAllSql('task')}),
     -- intake_id пуст, если строки «Разбора» нет; board_id — если нет рабочей доски.
     cand AS MATERIALIZED (
       SELECT id, max(parent_id) AS parent_id, bool_or(is_dev) AS is_dev, bool_or(not_started) AS not_started, bool_or(waits) AS waits,
              max(intake_id) AS intake_id, max(state) AS state, max(triaged_by) AS triaged_by, max(triaged_at) AS triaged_at,
              max(board_id) AS board_id, max(column_id) AS column_id, max(sort_rank) AS sort_rank
         FROM (
           SELECT id, TRUE AS mine, parent_id, is_dev, not_started, waits,
                  NULL::bigint AS intake_id, NULL::text AS state, NULL::bigint AS triaged_by, NULL::timestamptz AS triaged_at,
                  NULL::bigint AS board_id, NULL::bigint AS column_id, NULL::numeric AS sort_rank
             FROM task
           UNION ALL
           SELECT record_id, NULL, NULL, NULL, NULL, NULL, record_id, state, triaged_by, triaged_at, NULL, NULL, NULL
             FROM dev_intake_state WHERE account_id = $1
           UNION ALL
           SELECT record_id, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, board_id, column_id, sort_rank FROM place
         ) part
        GROUP BY id
       -- Строки «Разбора» читаются по всему аккаунту; чужие проекту отпадают здесь.
       HAVING bool_or(mine)
     ),
     milestone AS MATERIALIZED (${MILESTONES_CTE}),
     backlog_col AS MATERIALIZED (
       SELECT col.id FROM (${boardColumnsCte(`SELECT id FROM boards
          WHERE account_id = $1 AND kind NOT IN ('milestones', 'sprint') AND archived_at IS NULL AND closed_at IS NULL`)}) col
        WHERE col.is_backlog
     ),
     queue AS MATERIALIZED (
       SELECT c.id, c.parent_id, c.state AS intake_state, c.triaged_by, c.triaged_at,
              c.board_id, c.sort_rank, ${countOnly ? 'NULL::bigint' : 'sp.id'} AS sprint_id
         FROM cand c
         ${countOnly ? '' : `LEFT JOIN LATERAL (
           SELECT sp.id, sp.state
             FROM ${OPEN_SPRINT_SQL} AND sr.record_id = c.id
            ORDER BY (sp.state = 'active') DESC, sp.starts_on NULLS LAST, sp.id
            LIMIT 1
         ) sp ON TRUE`}
        WHERE c.id NOT IN (SELECT id FROM milestone)
          AND COALESCE(c.state, '') <> 'snoozed'
          -- Не «NOT (…)»: waits бывает NULL, и NOT NULL выкинул бы из очереди
          -- каждую задачу, которая просто стоит на доске.
          AND (CASE WHEN c.intake_id IS NOT NULL THEN c.state = 'open' ELSE c.waits END) IS NOT TRUE
          AND ${countOnly ? `c.id NOT IN (SELECT sr.record_id FROM ${OPEN_SPRINT_SQL})` : "sp.state IS DISTINCT FROM 'active'"}
          AND CASE
            WHEN c.board_id IS NOT NULL THEN c.column_id IN (SELECT id FROM backlog_col)
            -- Без доски: только задачи разработки, ещё не начатые. Подзадачи
            -- видны в своей задаче, отдельной строкой очереди они не становятся.
            ELSE (c.state = 'accepted' OR c.is_dev)
                 AND c.not_started
                 AND (c.parent_id IS NULL OR c.parent_id IN (SELECT id FROM milestone))
          END
     )`;
}

/** Сколько задач в очереди — без подробностей строк и без уже запланированных в спринт. */
export async function countQueue(acc: number, projectId: number, viewer: Viewer, visibility: ReadScope): Promise<number> {
  const params: unknown[] = [acc, projectId];
  const scope = recordReadScopeSql(viewer, params, visibility);
  const { rows } = await pool.query<{ n: number }>(
    `${queueCtes(scope, true)} SELECT count(*)::int AS n FROM queue`, params);
  return rows[0]?.n ?? 0;
}

/**
 * Числа вкладок «Разбор» и «Бэклог» одним чтением: по отдельности countOpenIntake и countQueue дважды читали
 * бы одни и те же задачи проекта и дважды проверяли на них права. Условие разбора — то же, что в countOpenIntake:
 * только задачи самого проекта; задача без проекта с его доски входящей не считается.
 */
export async function countTabs(
  acc: number, projectId: number, viewer: Viewer, visibility: ReadScope,
): Promise<{ intake: number; backlog: number }> {
  const params: unknown[] = [acc, projectId];
  const scope = recordReadScopeSql(viewer, params, visibility);
  const { rows } = await pool.query<{ intake: number; backlog: number }>(
    `${queueCtes(scope, true)}
     SELECT (SELECT count(*)::int FROM queue) AS backlog,
            (SELECT count(*)::int FROM cand c
              WHERE (CASE WHEN c.intake_id IS NOT NULL THEN c.state = 'open' ELSE c.waits END) IS TRUE
                AND c.id IN (SELECT id FROM own)) AS intake`, params);
  return { intake: rows[0]?.intake ?? 0, backlog: rows[0]?.backlog ?? 0 };
}

async function readQueue(
  acc: number, projectId: number, viewer: Viewer, visibility: ReadScope, opts: { hasWaitingTickets?: boolean } = {},
): Promise<{ items: BacklogItem[]; total: number }> {
  const params: unknown[] = [acc, projectId, BACKLOG_LIMIT];
  const scope = recordReadScopeSql(viewer, params, visibility);
  const canChange = canChangeCardSql(viewer, params);
  const field = (key: string, expr: string): string => visibleDataSql(viewer.role, 'r.object_type_id', key, expr);
  const text = (key: string): string => `NULLIF(btrim(COALESCE(r.data->>'${key}', '')), '')`;
  const waitingFilter = opts.hasWaitingTickets
    ? `WHERE ${openWaitingTicketExistsSql('wr', '$1')}`
    : '';

  const { rows } = await pool.query<QueueRow>(
    `${queueCtes(scope)},
     filtered_queue AS MATERIALIZED (
       SELECT q.*
         FROM queue q
         ${opts.hasWaitingTickets ? `${recordByIdSql('q.id', 'wr')} ${waitingFilter}` : ''}
     ),
     page AS MATERIALIZED (
       SELECT q.*, count(*) OVER () AS total FROM filtered_queue q
        ORDER BY q.sort_rank NULLS LAST, q.id LIMIT $3
     )
     SELECT r.id, r.title,
            r.author_id AS "authorId", ${displayNameSql('au')} AS "authorName",
            au.kind AS "authorUserKind", au.login AS "authorLogin",
            ${displayNameSql('tu')} AS "triagedByName",
            CASE WHEN page.intake_state = 'accepted' AND page.triaged_at IS NOT NULL
                 THEN page.triaged_at ELSE r.created_at END AS since,
            r.updated_at AS "updatedAt",
            ${field('estimate', estimateSql())} AS estimate,
            ${field('severity', text('severity'))} AS severity,
            COALESCE(${field('component', text('component'))}, ${field('area', text('area'))}, ${field('module', text('module'))}) AS component,
            r.data->'_gitlabIssue'->'labels' AS labels,
            im.id AS "milestoneId",
            CASE WHEN r.parent_id IS DISTINCT FROM im.id THEN r.parent_id END AS "parentId",
            page.sprint_id AS "sprintId", page.board_id AS "boardId",
            btrim(COALESCE(rp.plain, '')) <> '' AS "hasDescription",
            (${text('acceptance')} IS NOT NULL
              OR left(COALESCE(rp.plain, ''), ${DESCRIPTION_SCAN}) ~* '${ACCEPTANCE_RE}') AS "hasAcceptance",
            r.data->>'releaseTransferCount' AS "releaseTransferCount",
            ${canChange} AS "canChange",
            page.total
       FROM page
       ${recordByIdSql('page.id', 'r')}
       JOIN object_types t ON t.id = r.object_type_id
       LEFT JOIN users au ON au.id = r.author_id AND au.account_id = r.account_id
       LEFT JOIN users tu ON tu.id = page.triaged_by AND tu.account_id = r.account_id
       LEFT JOIN LATERAL (
         SELECT plain FROM record_pages WHERE record_id = r.id AND account_id = r.account_id OFFSET 0
       ) rp ON TRUE
       -- Веха — ближайшая среди родителей: сама задача вехи или её подзадача.
       LEFT JOIN LATERAL (
         WITH RECURSIVE up(id, depth) AS (
           SELECT page.parent_id, 1 WHERE page.parent_id IS NOT NULL
           UNION ALL
           SELECT pr.parent_id, up.depth + 1
             FROM up ${recordByIdSql('up.id', 'pr')}
            WHERE pr.parent_id IS NOT NULL AND up.depth < ${MILESTONE_DEPTH}
              AND up.id NOT IN (SELECT id FROM milestone)
         )
         SELECT up.id FROM up WHERE up.id IN (SELECT id FROM milestone) ORDER BY up.depth LIMIT 1
       ) im ON TRUE
      ORDER BY page.sort_rank NULLS LAST, r.id`,
    params,
  );

  const ids = rows.map((r) => Number(r.id));
  const [blockers, releases, carries, waitingTickets] = await Promise.all([
    countBlockers(acc, ids),
    releasesOfTasks(viewer, ids),
    readCarries(acc, ids),
    waitingTicketCountsForTasks(acc, ids),
  ]);
  return {
    total: Number(rows[0]?.total ?? 0),
    items: rows.map((row) => ({
      id: Number(row.id),
      title: row.title,
      authorName: row.authorName ?? null,
      authorKind: authorKindOf(row),
      triagedByName: row.triagedByName ?? null,
      since: iso(row.since),
      updatedAt: iso(row.updatedAt),
      estimate: num(row.estimate),
      severity: normalizeTaskSeverity(row.severity),
      component: normalizeTaskComponent(row.component),
      labels: labelsOf(row.labels),
      milestoneId: num(row.milestoneId),
      release: releases.get(Number(row.id)) ?? null,
      parentId: num(row.parentId),
      sprintId: num(row.sprintId),
      boardId: num(row.boardId),
      hasDescription: row.hasDescription,
      hasAcceptance: row.hasAcceptance,
      blockers: blockers.get(Number(row.id)) ?? 0,
      carries: carries.get(Number(row.id)) ?? 0,
      releaseTransferCount: parseReleaseTransferCount(row.releaseTransferCount),
      waitingTicketCount: waitingTickets.get(Number(row.id)) ?? 0,
      canChange: row.canChange === true,
    })),
  };
}

/** Сколько открытых задач блокирует каждую строку: одним запросом на всю очередь. */
async function countBlockers(acc: number, ids: readonly number[]): Promise<Map<number, number>> {
  if (ids.length === 0) return new Map();
  const { rows } = await pool.query<{ id: number | string; n: number }>(
    `SELECT b.task_id AS id, count(DISTINCT b.other_id)::int AS n
       FROM (
         SELECT l.to_id AS task_id, l.from_id AS other_id FROM record_links l
          WHERE l.to_id = ANY($2::bigint[]) AND l.kind = 'blocks'
         UNION ALL
         SELECT l.from_id, l.to_id FROM record_links l
          WHERE l.from_id = ANY($2::bigint[]) AND l.kind = 'depends'
       ) b
       ${recordByIdSql('b.other_id', 'r')}
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.account_id = $1 AND r.deleted_at IS NULL AND ${RECORD_OPEN_SQL}
      GROUP BY b.task_id`,
    [acc, [...ids]],
  );
  return new Map(rows.map((r) => [Number(r.id), Number(r.n)]));
}

async function readMilestones(
  acc: number, projectId: number, viewer: Viewer, visibility: ReadScope,
): Promise<BacklogMilestone[]> {
  const params: unknown[] = [acc, projectId, MILESTONE_LIMIT];
  const scope = recordReadScopeSql(viewer, params, visibility);
  const estimate = visibleDataSql(viewer.role, 'r.object_type_id', 'estimate', estimateSql());
  const { rows } = await pool.query<{
    id: number | string; title: string; dueAt: Date | string | null;
    openTasks: number; openPoints: number; unestimated: number;
  }>(
    `WITH milestone AS MATERIALIZED (
       SELECT m.id, m.title, m.due_at FROM (${MILESTONES_CTE}) m
         JOIN records r ON r.id = m.id
        WHERE TRUE ${scope}
        ORDER BY m.due_at NULLS LAST, m.id LIMIT $3
     ), child AS (
       SELECT r.parent_id, ${estimate} AS estimate
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE r.parent_id IN (SELECT id FROM milestone) AND r.account_id = $1
          AND r.deleted_at IS NULL AND ${RECORD_OPEN_SQL} ${scope}
     )
     SELECT m.id, m.title, m.due_at AS "dueAt",
            count(c.parent_id)::int AS "openTasks",
            COALESCE(sum(c.estimate), 0)::float8 AS "openPoints",
            (count(c.parent_id) FILTER (WHERE c.estimate IS NULL))::int AS unestimated
       FROM milestone m LEFT JOIN child c ON c.parent_id = m.id
      GROUP BY m.id, m.title, m.due_at
      ORDER BY m.due_at NULLS LAST, m.id`,
    params,
  );
  return rows.map((m) => ({
    id: Number(m.id), title: m.title, dueAt: m.dueAt ? iso(m.dueAt) : null,
    openTasks: Number(m.openTasks), openPoints: Number(m.openPoints), unestimated: Number(m.unestimated),
  }));
}

/** Открытые спринты проекта: внутри постоянных досок и доски-спринты прежнего образца. */
async function readSprints(
  acc: number, projectId: number, viewer: Viewer, visibility: ReadScope,
): Promise<BacklogSprint[]> {
  const params: unknown[] = [acc, projectId];
  const scope = recordReadScopeSql(viewer, params, visibility);
  const estimate = visibleDataSql(viewer.role, 'r.object_type_id', 'estimate', estimateSql());
  const { rows } = await pool.query<{
    id: number | string; source: 'sprint' | 'board'; boardId: number | string; name: string; state: 'planned' | 'active';
    startsOn: string | null; endsOn: string | null; tasks: number; points: number; donePoints: number; doneTasks: number;
  }>(
    `WITH sprint AS MATERIALIZED (
       SELECT sp.id, 'sprint' AS source, sp.board_id, sp.name, sp.state, sp.starts_on, sp.ends_on
         FROM dev_board_sprints sp JOIN boards b ON b.id = sp.board_id
        WHERE sp.account_id = $1 AND b.project_id = $2 AND b.archived_at IS NULL AND b.closed_at IS NULL
          AND sp.state IN ('planned', 'active')
       UNION ALL
       SELECT b.id, 'board', b.id, b.name,
              CASE WHEN b.starts_on > CURRENT_DATE THEN 'planned' ELSE 'active' END, b.starts_on, b.ends_on
         FROM boards b
        WHERE b.account_id = $1 AND b.project_id = $2 AND b.kind = 'sprint'
          AND b.archived_at IS NULL AND b.closed_at IS NULL
     ), member AS MATERIALIZED (
       SELECT sp.source, sp.id AS sprint_id, sp.board_id, sr.record_id
         FROM sprint sp JOIN dev_sprint_records sr ON sp.source = 'sprint' AND sr.sprint_id = sp.id
       UNION ALL
       SELECT sp.source, sp.id, sp.board_id, l.record_id
         FROM sprint sp JOIN record_locations l ON sp.source = 'board' AND l.board_id = sp.id
     ), tally AS (
       SELECT m.source, m.sprint_id, count(*)::int AS tasks,
              COALESCE(sum(${estimate}), 0)::float8 AS points,
              COALESCE(sum(${estimate}) FILTER (
                WHERE s.key IS DISTINCT FROM 'cancelled' AND (bc.stage = 'done' OR s.active = false)
              ), 0)::float8 AS done_points,
              count(*) FILTER (WHERE s.key IS DISTINCT FROM 'cancelled' AND (bc.stage = 'done' OR s.active = false))::int AS done_tasks
         FROM member m
         JOIN records r ON r.id = m.record_id AND r.deleted_at IS NULL
         -- Снятая с доски задача в спринте не считается — как в полосе спринтов доски.
         JOIN record_locations l ON l.record_id = r.id AND l.board_id = m.board_id
         LEFT JOIN board_columns bc ON bc.id = l.column_id
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE r.account_id = $1 ${scope}
        GROUP BY m.source, m.sprint_id
     )
     SELECT sp.id, sp.source, sp.board_id AS "boardId", sp.name, sp.state,
            to_char(sp.starts_on, 'YYYY-MM-DD') AS "startsOn", to_char(sp.ends_on, 'YYYY-MM-DD') AS "endsOn",
            COALESCE(t.tasks, 0) AS tasks, COALESCE(t.points, 0) AS points, COALESCE(t.done_points, 0) AS "donePoints", COALESCE(t.done_tasks, 0) AS "doneTasks"
       FROM sprint sp LEFT JOIN tally t ON t.source = sp.source AND t.sprint_id = sp.id
      ORDER BY (sp.state = 'active') DESC, sp.starts_on NULLS LAST, sp.id
      LIMIT 50`,
    params,
  );
  return rows.map((s) => ({
    ...s, id: Number(s.id), boardId: Number(s.boardId),
    tasks: Number(s.tasks), points: Number(s.points), donePoints: Number(s.donePoints), doneTasks: Number(s.doneTasks),
  }));
}

/** Скорость команды: последние закрытые спринты проекта с датами и хоть одним сделанным очком. Этот же расчёт — на экране «Спринт». */
export async function readVelocity(acc: number, projectId: number, viewer: Viewer): Promise<BacklogVelocity | null> {
  const row = (await pool.query<{ points: number | null; sprints: number; days: number | null }>(
    `WITH closed AS (
       SELECT sp.closed_at, NULLIF(sp.summary->>'completedEstimate', '')::float8 AS points,
              sp.ends_on - sp.starts_on + 1 AS days
         FROM dev_board_sprints sp JOIN boards b ON b.id = sp.board_id
        WHERE sp.account_id = $1 AND b.project_id = $2 AND sp.state = 'closed'
       UNION ALL
       SELECT br.closed_at, br.done_points::float8, b.ends_on - b.starts_on + 1
         FROM board_results br JOIN boards b ON b.id = br.board_id
        WHERE br.account_id = $1 AND b.project_id = $2 AND b.kind = 'sprint'
     ), last AS (
       SELECT points, days FROM closed WHERE points > 0 AND days > 0 ORDER BY closed_at DESC LIMIT ${VELOCITY_SPRINTS}
     )
     SELECT sum(points)::float8 AS points, count(*)::int AS sprints, sum(days)::float8 AS days
       FROM last
      -- Оценку скрыли от роли — скорость, сложенную из оценок, тоже не показываем.
      WHERE (SELECT ${visibleDataSql(viewer.role, 'ot.id', 'estimate', 'true')}
               FROM object_types ot WHERE ot.account_id = $1 AND ot.key = 'task')`,
    [acc, projectId],
  )).rows[0];
  if (!row?.sprints || !row.points || !row.days) return null;
  return { points: row.points / row.sprints, sprints: Number(row.sprints), perDay: row.points / row.days };
}

/** Очередь проекта вместе с вехами, открытыми спринтами и скоростью. */
/** Только строки очереди: для подбора задач в релиз (GitLab #392). */
export async function readBacklogItems(projectId: number, viewer: Viewer): Promise<BacklogItem[]> {
  await assertBacklogAccess(projectId, viewer);
  return (await readQueue(await accountId(), projectId, viewer, await readScopeOf(viewer))).items;
}

export async function readBacklog(
  projectId: number,
  viewer: Viewer,
  opts: { hasWaitingTickets?: boolean } = {},
): Promise<BacklogResult> {
  await assertBacklogAccess(projectId, viewer);
  const acc = await accountId();
  const visibility = await readScopeOf(viewer);
  const [queue, milestones, sprints, releases, velocity, keys] = await Promise.all([
    readQueue(acc, projectId, viewer, visibility, opts),
    readMilestones(acc, projectId, viewer, visibility),
    readSprints(acc, projectId, viewer, visibility),
    releaseChoices(viewer, projectId),
    readVelocity(acc, projectId, viewer),
    pool.query<{ key: string | null }>(
      'SELECT task_key AS key FROM project_code WHERE account_id = $1 AND project_id = $2', [acc, projectId],
    ),
  ]);
  return {
    projectId, taskKey: keys.rows[0]?.key ?? null, ...queue, limit: BACKLOG_LIMIT, milestones, sprints, releases, velocity,
  };
}

/** Что убрали в архив из бэклога и до сих пор не вернули; новые сверху. */
export async function readBacklogArchive(projectId: number, viewer: Viewer): Promise<{ items: ArchivedBacklogItem[] }> {
  await assertBacklogAccess(projectId, viewer);
  const acc = await accountId();
  const params: unknown[] = [acc, projectId, BACKLOG_ARCHIVE_KIND];
  const scope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
  const canChange = canChangeCardSql(viewer, params);
  const { rows } = await pool.query<{
    id: number | string; title: string; archivedAt: Date | string; archivedByName: string | null; canChange: boolean;
  }>(
    `SELECT r.id, r.title, mark.created_at AS "archivedAt", ${displayNameSql('u')} AS "archivedByName",
            ${canChange} AS "canChange"
       FROM records r
       JOIN object_types t ON t.id = r.object_type_id AND t.key = 'task'
       JOIN statuses s ON s.id = r.status_id AND s.key = 'cancelled'
       JOIN LATERAL (
         SELECT a.created_at, a.author_id FROM record_actions a
          WHERE a.record_id = r.id AND a.type = 'system' AND a.payload->>'kind' = $3
          ORDER BY a.id DESC LIMIT 1
       ) mark ON true
       LEFT JOIN users u ON u.id = mark.author_id AND u.account_id = r.account_id
      WHERE r.account_id = $1 AND r.deleted_at IS NULL AND ${NOT_DUPLICATE_SQL}
        -- Проект — как в очереди: свой, а у задачи без проекта — проект её доски.
        AND (r.project_id = $2 OR (r.project_id IS NULL AND EXISTS (
          SELECT 1 FROM record_locations l JOIN boards b ON b.id = l.board_id
           WHERE l.record_id = r.id AND b.project_id = $2)))
        ${scope}
      ORDER BY mark.created_at DESC, r.id DESC
      LIMIT ${ARCHIVE_LIMIT}`,
    params,
  );
  return { items: rows.map((r) => ({ ...r, id: Number(r.id), archivedAt: iso(r.archivedAt), canChange: r.canChange === true })) };
}
