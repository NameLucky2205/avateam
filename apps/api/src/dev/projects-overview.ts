// Экран «Проекты» раздела «Разработка» (GitLab #389): продукты и сводная строка каждого проекта.
//
// Числа — по тем же правилам, что на экранах проекта: «Разбор» и «Бэклог» как на вкладках
// (nav-counts.ts), ход спринта как у доски (board-sprints.ts), доля как в релизе продукта
// (product-releases.ts), задачи и просрочка как в аналитике (project-analytics.ts). Правило
// одно, а считается оно сразу по всему списку: число запросов не зависит ни от числа
// проектов, ни от числа задач. Всё посчитано правами смотрящего — в общий кеш класть нельзя.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { overdueBefore } from '../overdue.js';
import { runWithActorPermissions } from '../permission-context.js';
import { visibleDataSql } from '../permissions.js';
import { TASK_PROJECT_SQL } from '../project-progress.js';
import { RECORD_OPEN_SQL } from '../record-open.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { boardColumnsCte, mainPlacesOfAllSql, MILESTONE_CARD_SQL } from './backlog-sql.js';
import { estimateSql } from './estimate-sql.js';
import { OPEN_INTAKE_PREDICATE_SQL } from './intake.js';
import { visibleProductsOf, type ProductRef } from './products.js';
import { readReleases, type ProductRelease } from './product-releases.js';
import { readScopeOf, type ReadScope } from './project-access.js';
import { projectLogoUrl } from './project-logo.js';
import { getProjectsHealthSummary, type ProjectHealthSummaryItem } from './project-updates.js';
import { forecastReleases, type ReleaseForecast } from './release-forecast.js';
import { visibleProjectsAmong } from './visible-projects.js';

export interface OverviewSprint {
  name: string;
  boardId: number;
  startsOn: string | null;
  endsOn: string | null;
  tasks: number;
  doneTasks: number;
  /** 0 — оценок нет или они человеку закрыты: ход считают задачами. */
  points: number;
  donePoints: number;
}

export interface OverviewFlow {
  /** Карточек в колонках «В работе». */
  inWork: number;
  /** Сумма пределов этих колонок; null — предел задан не у всех. */
  limit: number | null;
  /** Спринты на досках проекта бывают, просто сейчас ни один не идёт. */
  usesSprints: boolean;
}

export interface OverviewReleaseShare {
  boardId: number;
  name: string;
  version: string | null;
  total: number;
  closed: number;
  percent: number;
}

export interface OverviewProject {
  id: number;
  title: string;
  status: string | null;
  /** Статус проекта закрывающий: в списке по умолчанию не показываем. */
  finished: boolean;
  kind: 'internal' | 'external' | null;
  codeMode: string | null;
  taskKey: string | null;
  logoUrl: string | null;
  /** Родитель «в составе»; null — верхний уровень или родитель смотрящему не виден. */
  parentId: number | null;
  isProductRoot: boolean;
  product: ProductRef | null;
  /** Путь репозитория; null — не привязан. */
  repo: string | null;
  repos: number;
  hasOwner: boolean;
  people: number;
  agents: number;
  /** Смотрящий в команде проекта. */
  mine: boolean;
  tasks: { total: number; open: number; overdue: number; unsorted: number };
  intake: number;
  backlog: number;
  /** Идущий спринт; если их несколько — тот, что кончается раньше. */
  sprint: OverviewSprint | null;
  activeSprints: number;
  /** null — у проекта нет открытых рабочих досок. */
  flow: OverviewFlow | null;
  release: OverviewReleaseShare | null;
  health: Pick<ProjectHealthSummaryItem, 'health' | 'summary' | 'updatedAt' | 'updateOverdue' | 'dueShiftsCount'> | null;
}

export interface OverviewStand {
  /** Название этапа из схемы выкладки. */
  stage: string;
  /** Номер версии, если выложен тег; null — выложена ветка, тогда говорит sha. */
  version: string | null;
  sha: string;
  at: string | null;
  repo: string;
}

export interface OverviewProduct {
  id: number;
  title: string;
  logoUrl: string | null;
  hasOwner: boolean;
  /** Сколько проектов в составе, вместе с самим продуктом. */
  projects: number;
  /** Чья схема выкладки: самого продукта или вложенного проекта; null — схемы нет. */
  schemeProjectId: number | null;
  /** Какие этапы есть в схеме выкладки: без «test» карточке не нужен шаг «ТЕСТ» (GitLab #426). */
  stages: Array<'prod' | 'test'>;
  prod: OverviewStand | null;
  test: OverviewStand | null;
  release: (Pick<ProductRelease, 'id' | 'boardId' | 'name' | 'version' | 'endsOn' | 'total' | 'closed' | 'percent'>) | null;
  openReleases: number;
  /** Прогноз по темпу команды продукта; p85 — дата прогноза, p50 — в лучшем случае. */
  forecast: ReleaseForecast | null;
}

export interface ProjectsOverview {
  products: OverviewProduct[];
  projects: OverviewProject[];
}

const num = (v: unknown): number => Number(v ?? 0);
const numOrNull = (v: unknown): number | null => (v == null ? null : Number(v));
const recordById = (idSql: string, alias: string): string =>
  `CROSS JOIN LATERAL (SELECT * FROM records WHERE id = ${idSql} OFFSET 0) ${alias}`;

/** Номер версии в имени ветки или тега: v1.2.0, 0.7.0-rc2. Имя ветки наружу не отдаём — оно может выдать чужую работу. */
export function versionOfRef(ref: string): string | null {
  return /^v?(\d+(?:\.\d+)+(?:[-+][0-9a-z.-]+)?)$/i.exec(ref.trim())?.[1] ?? null;
}

/** Всё, что нужно одному чтению: аккаунт, человек и его видимость, посчитанная один раз. */
interface Ctx { acc: number; viewer: Viewer; scope: ReadScope }
interface BaseRow {
  id: string; title: string; status: string | null; finished: boolean; kind: 'internal' | 'external' | null; codeMode: string | null;
  taskKey: string | null; logoHash: string | null; parentId: string | null; isProductRoot: boolean | null;
  hasOwner: boolean; people: number; agents: number; mine: boolean; repo: string | null; repos: number;
}

/**
 * Проекты разработки: есть открытая доска либо настройка проекта. Проект, у которого
 * закрыты все доски, — в «Архиве»; без досок и настроек — только в «Аналитике».
 */
async function readBase({ acc, viewer, scope }: Ctx): Promise<BaseRow[]> {
  const params: unknown[] = [acc, viewer.userId];
  const readScope = recordReadScopeSql(viewer, params, scope);
  const { rows } = await pool.query<BaseRow>(
    `WITH board AS MATERIALIZED (
       SELECT project_id, bool_or(closed_at IS NULL) AS open FROM boards
        WHERE account_id = $1 AND project_id IS NOT NULL AND archived_at IS NULL GROUP BY project_id
     ),
     team AS MATERIALIZED (
       SELECT ra.record_id, count(DISTINCT u.id) FILTER (WHERE u.kind <> 'agent')::int AS people,
              count(DISTINCT u.id) FILTER (WHERE u.kind = 'agent')::int AS agents, bool_or(u.id = $2) AS mine,
              bool_or(ra.role = 'assignee' AND u.is_staff) AS has_owner
         FROM record_assignees ra JOIN users u ON u.id = ra.user_id AND u.account_id = $1 AND u.status = 'active'
        WHERE ra.record_id IN (SELECT project_id FROM board UNION SELECT project_id FROM project_code WHERE account_id = $1)
        GROUP BY ra.record_id
     ),
     repo AS MATERIALIZED (
       SELECT pr.project_id, count(*)::int AS n, (array_agg(g.project_path ORDER BY g.is_primary DESC, lower(g.project_path)))[1] AS path
         FROM project_repos pr JOIN git_repos g ON g.id = pr.repo_id AND g.account_id = $1
        WHERE pr.account_id = $1 GROUP BY pr.project_id
     )
     SELECT r.id, r.title, s.name AS status, COALESCE(NOT s.active, false) AS finished,
            pc.project_kind AS kind, pc.code_mode AS "codeMode", pc.task_key AS "taskKey", pc.logo_hash AS "logoHash",
            pc.parent_project_id AS "parentId", pc.is_product_root AS "isProductRoot",
            COALESCE(team.has_owner, false) AS "hasOwner", COALESCE(team.people, 0) AS people, COALESCE(team.agents, 0) AS agents,
            COALESCE(team.mine, false) AS mine, repo.path AS repo, COALESCE(repo.n, 0) AS repos
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'project'
       LEFT JOIN statuses s ON s.id = r.status_id
       LEFT JOIN project_code pc ON pc.project_id = r.id AND pc.account_id = $1
       LEFT JOIN board ON board.project_id = r.id
       LEFT JOIN team ON team.record_id = r.id
       LEFT JOIN repo ON repo.project_id = r.id
      WHERE r.account_id = $1 AND r.deleted_at IS NULL
        AND COALESCE(board.open, pc.project_id IS NOT NULL) ${readScope}
      ORDER BY lower(r.title), r.id`, params);
  return rows;
}

/** Задачи, просрочка и неразобранный хвост переноса — как в аналитике проектов. */
async function readTasks({ acc, viewer, scope }: Ctx, ids: readonly number[]): Promise<Map<number, OverviewProject['tasks']>> {
  const params: unknown[] = [acc, [...ids], (await overdueBefore()).toISOString()];
  const readScope = recordReadScopeSql(viewer, params, scope);
  const fields = `${RECORD_OPEN_SQL} AS is_open, r.due_at < $3 AS late,
            ((r.data ? '_planfix' OR r.data ? '_weeekId')
              AND NOT EXISTS (SELECT 1 FROM record_assignees na WHERE na.record_id = r.id AND na.role = 'assignee')) AS unsorted`;
  const { rows } = await pool.query<{ project_id: string; total: number; open: number; overdue: number; unsorted: number }>(
    `SELECT project_id, count(*)::int AS total, count(*) FILTER (WHERE is_open)::int AS open,
            count(*) FILTER (WHERE is_open AND late AND NOT unsorted)::int AS overdue,
            count(*) FILTER (WHERE is_open AND late AND unsorted)::int AS unsorted
       FROM (
         SELECT r.project_id, ${fields}
           FROM records r
           JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
           LEFT JOIN statuses s ON s.id = r.status_id
          WHERE r.account_id = $1 AND r.project_id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${readScope}
         UNION ALL
         -- Задача без проекта относится к проекту своей доски.
         SELECT ${TASK_PROJECT_SQL}, ${fields}
           FROM (SELECT DISTINCT l.record_id FROM record_locations l JOIN boards b ON b.id = l.board_id
                  WHERE b.account_id = $1 AND b.project_id = ANY($2::bigint[])) placed
           ${recordById('placed.record_id', 'r')}
           JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
           LEFT JOIN statuses s ON s.id = r.status_id
          WHERE r.account_id = $1 AND r.project_id IS NULL AND r.deleted_at IS NULL ${readScope}
       ) t
      GROUP BY project_id`, params);
  return new Map(rows.map((r) => [num(r.project_id), {
    total: num(r.total), open: num(r.open), overdue: num(r.overdue), unsorted: num(r.unsorted),
  }]));
}

/**
 * «Разбор» и «Бэклог» всех проектов разом. Условия — countOpenIntake и countQueue
 * (совпадение чисел сторожит projects-overview.test.ts). Задача без проекта стоит в очереди
 * каждого проекта, на чьей доске лежит, поэтому её проекты едут с ней списком: соединять
 * наборы между собой нельзя — их размера планировщик не знает (GitLab #402).
 */
async function readQueues({ acc, viewer, scope }: Ctx, ids: readonly number[]): Promise<Map<number, { intake: number; backlog: number }>> {
  const params: unknown[] = [acc, [...ids]];
  const readScope = recordReadScopeSql(viewer, params, scope);
  const fields = `r.id, r.parent_id, r.data->'_dev' = 'true'::jsonb AS is_dev, (s.id IS NULL OR s.is_initial) AS not_started,
              ${OPEN_INTAKE_PREDICATE_SQL} AS waits`;
  const joins = `JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
         LEFT JOIN statuses s ON s.id = r.status_id
        CROSS JOIN (SELECT NULL::bigint AS record_id, NULL::text AS state) dis`;
  const open = `r.deleted_at IS NULL AND r.delete_requested_at IS NULL AND ${RECORD_OPEN_SQL} ${readScope}`;
  const openBoard = 'b.archived_at IS NULL AND b.closed_at IS NULL';
  const { rows } = await pool.query<{ project_id: string; intake: number; backlog: number }>(
    `WITH own AS MATERIALIZED (
       SELECT ${fields}, ARRAY[r.project_id] AS projects, TRUE AS own
         FROM records r ${joins}
        WHERE r.account_id = $1 AND r.project_id = ANY($2::bigint[]) AND ${open}
     ),
     placed AS MATERIALIZED (
       SELECT l.record_id, array_agg(DISTINCT b.project_id) AS projects
         FROM boards b JOIN record_locations l ON l.board_id = b.id
        WHERE b.account_id = $1 AND b.project_id = ANY($2::bigint[]) AND b.archived_at IS NULL
          AND l.record_id NOT IN (SELECT id FROM own)
        GROUP BY l.record_id
     ),
     task AS MATERIALIZED (
       SELECT * FROM own
       UNION ALL
       SELECT ${fields}, placed.projects, FALSE
         FROM placed ${recordById('placed.record_id', 'r')} ${joins}
        WHERE r.account_id = $1 AND r.project_id IS NULL AND ${open}
     ),
     place AS MATERIALIZED (${mainPlacesOfAllSql('task')}),
     cand AS MATERIALIZED (
       SELECT id, max(projects) AS projects, bool_or(own) AS own, max(parent_id) AS parent_id, bool_or(is_dev) AS is_dev,
              bool_or(not_started) AS not_started, bool_or(waits) AS waits, max(intake_id) AS intake_id, max(state) AS state,
              max(board_id) AS board_id, max(column_id) AS column_id
         FROM (
           SELECT id, projects, own, parent_id, is_dev, not_started, waits,
                  NULL::bigint AS intake_id, NULL::text AS state, NULL::bigint AS board_id, NULL::bigint AS column_id FROM task
           UNION ALL
           SELECT record_id, NULL, NULL, NULL, NULL, NULL, NULL, record_id, state, NULL, NULL FROM dev_intake_state WHERE account_id = $1
           UNION ALL
           SELECT record_id, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, board_id, column_id FROM place
         ) part
        GROUP BY id
       HAVING bool_or(own) IS NOT NULL
     ),
     milestone AS MATERIALIZED (
       SELECT DISTINCT r.id, b.project_id
         FROM boards b
         JOIN record_locations l ON l.board_id = b.id AND l.account_id = $1
         ${recordById('l.record_id', 'r')}
         JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE b.account_id = $1 AND b.project_id = ANY($2::bigint[]) AND b.kind = 'milestones' AND ${openBoard}
          AND r.deleted_at IS NULL AND ${RECORD_OPEN_SQL} AND ${MILESTONE_CARD_SQL}
     ),
     backlog_col AS MATERIALIZED (
       SELECT col.id FROM (${boardColumnsCte(`SELECT b.id FROM boards b
          WHERE b.account_id = $1 AND b.kind NOT IN ('milestones', 'sprint') AND ${openBoard}`)}) col
        WHERE col.is_backlog
     ),
     in_sprint AS MATERIALIZED (
       SELECT sr.record_id FROM dev_sprint_records sr
         JOIN dev_board_sprints sp ON sp.id = sr.sprint_id AND sp.state IN ('planned', 'active')
         JOIN boards b ON b.id = sp.board_id AND ${openBoard}
        WHERE sr.account_id = $1
     ),
     marked AS MATERIALIZED (
       SELECT c.*, (CASE WHEN c.intake_id IS NOT NULL THEN c.state = 'open' ELSE c.waits END) IS TRUE AS waiting FROM cand c
     )
     SELECT project_id, count(*) FILTER (WHERE waits_here)::int AS intake, count(*) FILTER (WHERE queued)::int AS backlog
       FROM (
         SELECT p.id AS project_id, m.own AND m.waiting AS waits_here,
                NOT m.waiting AND COALESCE(m.state, '') <> 'snoozed'
                  AND (m.id, p.id) NOT IN (SELECT id, project_id FROM milestone)
                  AND m.id NOT IN (SELECT record_id FROM in_sprint)
                  AND CASE
                    WHEN m.board_id IS NOT NULL THEN m.column_id IN (SELECT id FROM backlog_col)
                    ELSE (m.state = 'accepted' OR m.is_dev) AND m.not_started
                         AND (m.parent_id IS NULL OR (m.parent_id, p.id) IN (SELECT id, project_id FROM milestone))
                  END AS queued
           FROM marked m CROSS JOIN LATERAL unnest(m.projects) AS p(id)
       ) t
      GROUP BY project_id`, params);
  return new Map(rows.map((r) => [num(r.project_id), { intake: num(r.intake), backlog: num(r.backlog) }]));
}

interface SprintHead { source: 'sprint' | 'board'; id: string; name: string; projectId: string; boardId: string; startsOn: string | null; endsOn: string | null }

/** Идущие спринты: и внутри постоянных досок, и доски-спринты прежнего образца. Раньше кончается — раньше в списке. */
async function readSprints({ acc, viewer, scope }: Ctx, ids: readonly number[]): Promise<Map<number, OverviewSprint[]>> {
  const out = new Map<number, OverviewSprint[]>();
  const heads = (await pool.query<SprintHead>(
    `SELECT * FROM (
       SELECT 'sprint' AS source, sp.id, sp.name, b.project_id AS "projectId", b.id AS "boardId",
              to_char(sp.starts_on, 'YYYY-MM-DD') AS "startsOn", to_char(sp.ends_on, 'YYYY-MM-DD') AS "endsOn"
         FROM dev_board_sprints sp JOIN boards b ON b.id = sp.board_id
        WHERE sp.account_id = $1 AND sp.state = 'active' AND b.project_id = ANY($2::bigint[]) AND b.archived_at IS NULL AND b.closed_at IS NULL
       UNION ALL
       SELECT 'board', b.id, b.name, b.project_id, b.id, to_char(b.starts_on, 'YYYY-MM-DD'), to_char(b.ends_on, 'YYYY-MM-DD')
         FROM boards b
        WHERE b.account_id = $1 AND b.kind = 'sprint' AND b.project_id = ANY($2::bigint[]) AND b.archived_at IS NULL AND b.closed_at IS NULL
          AND (b.starts_on IS NULL OR b.starts_on <= CURRENT_DATE)
     ) t ORDER BY "endsOn" NULLS LAST, id`, [acc, [...ids]])).rows;
  if (!heads.length) return out;

  const params: unknown[] = [acc, heads.filter((h) => h.source === 'sprint').map((h) => h.id), heads.filter((h) => h.source === 'board').map((h) => h.id)];
  const readScope = recordReadScopeSql(viewer, params, scope);
  const estimate = visibleDataSql(viewer.role, 'r.object_type_id', 'estimate', estimateSql());
  const { rows } = await pool.query<{ source: string; id: string; tasks: number; done: number; points: number; donePoints: number }>(
    `SELECT source, id, count(*)::int AS tasks, count(*) FILTER (WHERE done)::int AS done,
            COALESCE(sum(points), 0) AS points, COALESCE(sum(points) FILTER (WHERE done), 0) AS "donePoints"
       FROM (
         SELECT card.source, card.id, ${estimate} AS points,
                -- То же, что isSprintRecordDone.
                (st.key IS DISTINCT FROM 'cancelled' AND (bc.stage = 'done' OR st.active IS FALSE)) IS TRUE AS done
           FROM (
             SELECT 'sprint' AS source, sp.id, sr.record_id, l.column_id
               FROM dev_board_sprints sp
               JOIN dev_sprint_records sr ON sr.sprint_id = sp.id AND sr.account_id = $1
               JOIN record_locations l ON l.board_id = sp.board_id AND l.record_id = sr.record_id AND l.account_id = $1
              WHERE sp.account_id = $1 AND sp.id = ANY($2::bigint[])
             UNION ALL
             SELECT 'board', l.board_id, l.record_id, l.column_id FROM record_locations l
              WHERE l.account_id = $1 AND l.board_id = ANY($3::bigint[])
           ) card
           ${recordById('card.record_id', 'r')}
           LEFT JOIN statuses st ON st.id = r.status_id
           LEFT JOIN board_columns bc ON bc.id = card.column_id
          WHERE r.account_id = $1 AND r.deleted_at IS NULL ${readScope}
       ) t
      GROUP BY source, id`, params);
  const sums = new Map(rows.map((r) => [`${r.source}:${num(r.id)}`, r]));
  for (const h of heads) {
    const sum = sums.get(`${h.source}:${num(h.id)}`);
    const list = out.get(num(h.projectId)) ?? [];
    list.push({
      name: h.name, boardId: num(h.boardId), startsOn: h.startsOn, endsOn: h.endsOn,
      tasks: num(sum?.tasks), doneTasks: num(sum?.done), points: num(sum?.points), donePoints: num(sum?.donePoints),
    });
    out.set(num(h.projectId), list);
  }
  return out;
}

/** Поток: сколько карточек стоит в колонках «В работе» и какой у них предел. */
async function readFlow({ acc, viewer, scope }: Ctx, ids: readonly number[]): Promise<Map<number, OverviewFlow>> {
  const params: unknown[] = [acc, [...ids]];
  const readScope = recordReadScopeSql(viewer, params, scope);
  const { rows } = await pool.query<{ projectId: string; inWork: number; limit: number | null; usesSprints: boolean }>(
    `SELECT b.project_id AS "projectId", COALESCE(sum(col.cards), 0)::int AS "inWork",
            CASE WHEN bool_and(col.wip_limit IS NOT NULL) FILTER (WHERE col.id IS NOT NULL) THEN sum(col.wip_limit)::int END AS "limit",
            bool_or(b.kind = 'sprint' OR EXISTS (SELECT 1 FROM dev_board_sprints sp WHERE sp.board_id = b.id)) AS "usesSprints"
       FROM boards b
       LEFT JOIN LATERAL (
         SELECT c.id, c.wip_limit, (
           SELECT count(*) FROM record_locations l
             ${recordById('l.record_id', 'r')}
            WHERE l.column_id = c.id AND r.deleted_at IS NULL ${readScope}
         ) AS cards
           FROM board_columns c WHERE c.board_id = b.id AND c.stage = 'active' OFFSET 0
       ) col ON TRUE
      WHERE b.account_id = $1 AND b.project_id = ANY($2::bigint[]) AND b.kind <> 'milestones' AND b.archived_at IS NULL AND b.closed_at IS NULL
      GROUP BY b.project_id`, params);
  return new Map(rows.map((r) => [num(r.projectId), { inWork: num(r.inWork), limit: numOrNull(r.limit), usesSprints: r.usesSprints === true }]));
}

interface StandRow { projectId: string; kind: 'prod' | 'test'; stage: string; sha: string | null; ref: string | null; at: Date | null; repo: string | null }

/** Что стоит на проде и на тесте: последняя удачная выкладка в окружение этапа. Этапы — из схемы выкладки. */
async function readStands(acc: number, ids: readonly number[]): Promise<StandRow[]> {
  const { rows } = await pool.query<StandRow>(
    `SELECT s.project_id AS "projectId", st.kind, st.name AS stage, d.sha, d.ref, d.at, d.repo
       FROM project_deploy_schemes s
       JOIN project_deploy_stages st ON st.project_id = s.project_id AND st.kind IN ('prod', 'test')
       LEFT JOIN project_deploy_targets t ON t.stage_id = st.id
       LEFT JOIN LATERAL (
         SELECT g.sha, g.ref, COALESCE(g.status_changed_at, g.created_at) AS at, repo.project_path AS repo
           FROM project_repos pr
           JOIN git_repos repo ON repo.id = pr.repo_id
          CROSS JOIN LATERAL (
            SELECT * FROM git_deployments
             WHERE account_id = $1 AND repo_id = pr.repo_id AND lower(environment) = lower(t.environment) AND status = 'success'
             ORDER BY id DESC LIMIT 1
          ) g
          WHERE pr.project_id = s.project_id AND pr.account_id = $1 AND (t.repo_id IS NULL OR t.repo_id = pr.repo_id)
       ) d ON TRUE
      WHERE s.account_id = $1 AND s.enabled AND s.project_id = ANY($2::bigint[])
      ORDER BY d.at DESC NULLS LAST`, [acc, [...ids]]);
  return rows;
}

function standOf(rows: readonly StandRow[], projectId: number | null, kind: 'prod' | 'test'): OverviewStand | null {
  const row = rows.find((r) => num(r.projectId) === projectId && r.kind === kind && r.sha);
  return row ? {
    stage: row.stage, version: versionOfRef(row.ref ?? ''), sha: row.sha!.slice(0, 8), at: row.at ? new Date(row.at).toISOString() : null, repo: row.repo ?? '',
  } : null;
}

/** Сводка всех видимых проектов разработки. Только для сотрудников — проверяет маршрут. */
export async function readProjectsOverview(viewer: Viewer, now: Date = new Date()): Promise<ProjectsOverview> {
  return runWithActorPermissions(viewer.userId, async () => {
    const ctx: Ctx = { acc: await accountId(), viewer, scope: await readScopeOf(viewer) };
    const base = await readBase(ctx);
    const ids = base.map((r) => num(r.id));
    if (!ids.length) return { products: [], projects: [] };

    const [tasks, queues, sprints, flow, stands, productOf, parents, health] = await Promise.all([
      readTasks(ctx, ids), readQueues(ctx, ids), readSprints(ctx, ids), readFlow(ctx, ids), readStands(ctx.acc, ids),
      visibleProductsOf(viewer, ids), visibleProjectsAmong(viewer, base.map((r) => numOrNull(r.parentId))), getProjectsHealthSummary(viewer),
    ]);
    const roots = base.filter((r) => r.isProductRoot === true);
    const releases = await readReleases(viewer, { productIds: roots.map((r) => num(r.id)) }, { openOnly: true });
    // Релизы уже в порядке срока: первый у продукта и есть ближайший.
    const nearest = new Map<number, ProductRelease>();
    for (const rel of releases) if (!nearest.has(rel.productId)) nearest.set(rel.productId, rel);

    const healthOf = new Map(health.items.map((h) => [h.projectId, h]));
    const projects = base.map((r): OverviewProject => {
      const id = num(r.id);
      const parentId = numOrNull(r.parentId);
      const product = productOf.get(id) ?? null;
      const rel = product ? nearest.get(product.id) : undefined;
      const share = rel?.projects.find((p) => p.projectId === id);
      const h = healthOf.get(id);
      const active = sprints.get(id) ?? [];
      return {
        id, title: r.title, status: r.status, finished: r.finished, kind: r.kind, codeMode: r.codeMode, taskKey: r.taskKey,
        logoUrl: projectLogoUrl(id, r.logoHash), parentId: parentId !== null && parents.has(parentId) ? parentId : null,
        isProductRoot: r.isProductRoot === true, product, repo: r.repo, repos: num(r.repos),
        hasOwner: r.hasOwner, people: num(r.people), agents: num(r.agents), mine: r.mine,
        tasks: tasks.get(id) ?? { total: 0, open: 0, overdue: 0, unsorted: 0 },
        intake: queues.get(id)?.intake ?? 0, backlog: queues.get(id)?.backlog ?? 0,
        sprint: active[0] ?? null, activeSprints: active.length, flow: flow.get(id) ?? null,
        release: rel ? {
          boardId: rel.boardId, name: rel.name, version: rel.version,
          total: share?.total ?? 0, closed: share?.closed ?? 0, percent: share?.percent ?? 0,
        } : null,
        health: h ? { health: h.health, summary: h.summary, updatedAt: h.updatedAt, updateOverdue: h.updateOverdue, dueShiftsCount: h.dueShiftsCount } : null,
      };
    });

    const membersOf = (productId: number): number[] => projects.filter((p) => p.product?.id === productId).map((p) => p.id);
    // Тот же расчёт, что в «Релизах»: даты на двух экранах не расходятся.
    const forecasts = await forecastReleases(viewer, [...nearest.values()], now);

    const products = roots.map((r): OverviewProduct => {
      const id = num(r.id);
      const members = membersOf(id);
      const rel = nearest.get(id);
      const withScheme = new Set(stands.map((s) => num(s.projectId)));
      const schemeProjectId = [id, ...members].find((m) => withScheme.has(m)) ?? null;
      const stages = (['prod', 'test'] as const).filter(
        (kind) => schemeProjectId !== null && stands.some((s) => num(s.projectId) === schemeProjectId && s.kind === kind),
      );
      return {
        id, title: r.title, logoUrl: projectLogoUrl(id, r.logoHash), hasOwner: r.hasOwner, projects: members.length, schemeProjectId, stages,
        prod: standOf(stands, schemeProjectId, 'prod'), test: standOf(stands, schemeProjectId, 'test'),
        release: rel ? {
          id: rel.id, boardId: rel.boardId, name: rel.name, version: rel.version, endsOn: rel.endsOn, total: rel.total, closed: rel.closed, percent: rel.percent,
        } : null,
        openReleases: releases.filter((x) => x.productId === id).length,
        forecast: (rel && forecasts.get(rel.id)) ?? null,
      };
    });
    return { products, projects };
  });
}
