// «Обзор проекта» (GitLab #390): где сейчас работа и что требует внимания.
//
// Своих чисел у экрана нет: «Разбор», «Бэклог», спринт и релиз считают те же
// функции, что и их экраны, — иначе полоса пути назовёт одно, а экран за ней другое.
// Этапы теста и прода экран берёт из «Кода и выкладки» (code-path.ts) отдельным
// запросом: GitLab-часть не держит остальное. Число запросов не зависит от числа задач.
import { isBacklogReady } from '@avateam/shared';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { overdueBefore } from '../overdue.js';
import { RECORD_OPEN_SQL } from '../record-open.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { countQueue, readBacklog, type BacklogMilestone, type BacklogResult, type BacklogSprint, type BacklogVelocity } from './backlog.js';
import { isSprintRecordDone } from './board-sprints-types.js';
import { authorKindOf, type IntakeAuthorKind } from './intake-authors.js';
import { countOpenIntake, OPEN_INTAKE_PREDICATE_SQL } from './intake.js';
import { withWorkDetails } from './my-work.js';
import { openSteps, pickAttention, type AttentionTask, type OverviewTask, type SprintStep } from './overview-attention.js';
import { assertProjectAccess, readScopeOf, type ReadScope } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { projectMembers } from './project-roles.js';
import { listProjectUpdates, type ProjectHealth } from './project-updates.js';
import { readReleases, type ProductRelease } from './product-releases.js';
import { readSprintFacts } from './sprint-facts.js';
import { wikiVisibleSql } from './wiki-access.js';

/** Задача лежит в разборе дольше — о ней пора напомнить. */
const INTAKE_STALE_HOURS = 24;
const FEED_DAYS = 14;
const FEED_LIMIT = 40;
const TASK_LIMIT = 500;
const DECISION_LIMIT = 4;

export interface OverviewPerson { id: number | null; name: string; kind: IntakeAuthorKind }

export interface OverviewSprint extends Pick<BacklogSprint, 'id' | 'source' | 'boardId' | 'name' | 'startsOn' | 'endsOn' | 'tasks' | 'doneTasks' | 'points' | 'donePoints'> {
  goal: string;
  /** Открытые очки и открытые задачи без оценки — из них складывается прогноз. */
  openPoints: number;
  unestimated: number;
  cancelled: number;
  steps: SprintStep[];
}

export type OverviewEvent =
  | { kind: 'review' | 'returned' | 'closed'; at: string; by: OverviewPerson | null; task: { id: number; key: string; title: string } }
  | { kind: 'intake'; at: string; by: OverviewPerson | null; count: number }
  | { kind: 'update'; at: string; by: OverviewPerson | null; health: ProjectHealth; summary: string };

export interface OverviewDecision { id: number; title: string; at: string; by: string | null }

export interface ProjectOverview {
  projectId: number;
  team: {
    lead: { name: string; role: 'team_lead' | 'owner' } | null;
    /** Все тимлиды, а без них — все ответственные проекта (GitLab #426). */
    leads: Array<{ name: string; role: 'team_lead' | 'owner' }>;
    people: number;
    agents: number;
  };
  /** null — смотрит внешний участник: внутреннее планирование ему не показываем. */
  intake: { total: number; stale: number; staleBy: Array<{ name: string; kind: IntakeAuthorKind; count: number }>; duty: string | null } | null;
  backlog: { total: number; /** null — очередь длиннее, чем читает «Бэклог». */ ready: number | null } | null;
  sprints: OverviewSprint[];
  /** Спринта нет — начатая работа по шагам; null — спринт идёт. */
  flow: SprintStep[] | null;
  velocity: BacklogVelocity | null;
  /** Все задачи с бедой: число в заголовке и список обязаны сходиться. */
  attention: AttentionTask[];
  release: ProductRelease | null;
  /** Ближайшая веха — когда у проекта нет открытого релиза. */
  milestone: BacklogMilestone | null;
  events: OverviewEvent[];
  decisions: OverviewDecision[];
}

interface Ctx { acc: number; projectId: number; viewer: Viewer; scope: ReadScope }
interface TaskRow {
  id: number; title: string; statusKey: string | null; statusName: string | null; statusActive: boolean;
  columnStage: string | null; dueAt: Date | null; boardId: number; sprint: string | null;
}

const iso = (v: Date | string): string => new Date(v).toISOString();
const keyOfSprint = (s: Pick<BacklogSprint, 'source' | 'id'>): string => `${s.source}:${s.id}`;

async function readTeam(projectId: number): Promise<ProjectOverview['team']> {
  const members = (await projectMembers(projectId)).filter((m) => !m.blocked && m.membership.some((role) => role !== 'auditor'));
  const teamLeads = members.filter((m) => m.roles.includes('team_lead'));
  const owners = members.filter((m) => m.membership.includes('assignee'));
  const role: 'team_lead' | 'owner' = teamLeads.length ? 'team_lead' : 'owner';
  const leads = (teamLeads.length ? teamLeads : owners).map((m) => ({ name: m.name, role }));
  const agents = members.filter((m) => m.isAgent).length;
  return {
    lead: leads[0] ?? null,
    leads,
    people: members.length - agents, agents,
  };
}

/** Очередь разбора: кто и когда прислал. Общее число — функция самого «Разбора». */
async function readIntake(ctx: Ctx): Promise<{ intake: NonNullable<ProjectOverview['intake']>; events: OverviewEvent[] }> {
  const params: unknown[] = [ctx.acc, ctx.projectId];
  const readScope = recordReadScopeSql(ctx.viewer, params, ctx.scope);
  const [total, { rows }, duty] = await Promise.all([
    countOpenIntake(ctx.acc, ctx.projectId, ctx.viewer, ctx.scope),
    pool.query<{
      authorId: string | null; name: string | null; authorUserKind: string | null; authorLogin: string | null;
      stale: boolean; day: string | null; count: number; last: Date;
    }>(
      `SELECT u.id AS "authorId", ${displayNameSql('u')} AS name, u.kind AS "authorUserKind", u.login AS "authorLogin",
              r.created_at < now() - interval '${INTAKE_STALE_HOURS} hours' AS stale,
              CASE WHEN r.created_at > now() - interval '${FEED_DAYS} days' THEN r.created_at::date::text END AS day,
              count(*)::int AS count, max(r.created_at) AS last
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
         LEFT JOIN statuses s ON s.id = r.status_id
         LEFT JOIN dev_intake_state dis ON dis.record_id = r.id AND dis.account_id = r.account_id
         LEFT JOIN users u ON u.id = r.author_id AND u.account_id = r.account_id
        WHERE r.account_id = $1 AND r.project_id = $2 AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
          AND ${RECORD_OPEN_SQL} AND ${OPEN_INTAKE_PREDICATE_SQL} ${readScope}
        GROUP BY u.id, 5, 6`, params),
    dutyName(ctx),
  ]);
  const authors = new Map<string, { name: string; kind: IntakeAuthorKind; count: number }>();
  let stale = 0;
  for (const row of rows) {
    if (!row.stale) continue;
    stale += row.count;
    const kind = authorKindOf(row);
    const key = kind === 'integration' ? kind : String(row.authorId);
    const author = authors.get(key) ?? { name: row.name ?? '', kind, count: 0 };
    author.count += row.count;
    authors.set(key, author);
  }
  return {
    intake: { total, stale, staleBy: [...authors.values()].sort((a, b) => b.count - a.count).slice(0, 3), duty },
    events: rows.filter((r) => r.day !== null).map((r) => ({
      kind: 'intake', at: iso(r.last), count: r.count,
      by: r.authorId == null ? null : { id: Number(r.authorId), name: r.name ?? '', kind: authorKindOf(r) },
    })),
  };
}

/** Чья очередь разбирать: список проекта, а если он пуст — общий. */
async function dutyName(ctx: Ctx): Promise<string | null> {
  const { rows } = await pool.query<{ name: string }>(
    `SELECT ${displayNameSql('u')} AS name
       FROM dev_intake_duty d
      CROSS JOIN LATERAL unnest(d.user_ids) WITH ORDINALITY AS q(user_id, n)
       JOIN users u ON u.id = q.user_id AND u.account_id = d.account_id AND u.status = 'active'
      WHERE d.account_id = $1 AND d.project_id IN ($2, 0)
      ORDER BY d.project_id DESC,
               (q.n - 1 - d.cursor_index % cardinality(d.user_ids) + cardinality(d.user_ids)) % cardinality(d.user_ids)
      LIMIT 1`, [ctx.acc, ctx.projectId]);
  return rows[0]?.name ?? null;
}

const taskRowSql = (sprint: string): string => `r.id, r.title, s.key AS "statusKey", s.name AS "statusName", ${RECORD_OPEN_SQL} AS "statusActive",
  c.stage AS "columnStage", r.due_at AS "dueAt", l.board_id AS "boardId", ${sprint} AS sprint`;
const TASK_JOINS = `JOIN records r ON r.id = l.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
  JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
  LEFT JOIN board_columns c ON c.id = l.column_id
  LEFT JOIN statuses s ON s.id = r.status_id`;

/** Задачи идущих спринтов — тот же состав, что считает readSprints «Бэклога». */
async function sprintTasks(ctx: Ctx, sprints: readonly BacklogSprint[]): Promise<TaskRow[]> {
  const params: unknown[] = [
    ctx.acc, sprints.filter((s) => s.source === 'sprint').map((s) => s.id), sprints.filter((s) => s.source === 'board').map((s) => s.id),
  ];
  const readScope = recordReadScopeSql(ctx.viewer, params, ctx.scope);
  return (await pool.query<TaskRow>(
    `SELECT * FROM (
       SELECT ${taskRowSql("'sprint:' || sp.id")}
         FROM dev_board_sprints sp JOIN dev_sprint_records sr ON sr.sprint_id = sp.id
         JOIN record_locations l ON l.record_id = sr.record_id AND l.board_id = sp.board_id ${TASK_JOINS}
        WHERE sp.account_id = $1 AND sp.id = ANY($2::bigint[]) ${readScope}
       UNION ALL
       SELECT ${taskRowSql("'board:' || l.board_id")}
         FROM record_locations l ${TASK_JOINS}
        WHERE l.board_id = ANY($3::bigint[]) ${readScope}
     ) t ORDER BY t."statusActive" DESC, t.id LIMIT ${TASK_LIMIT}`, params)).rows;
}

/** Спринта нет («Поток») — смотрим то, что уже начато на рабочих досках проекта. */
async function flowTasks(ctx: Ctx): Promise<TaskRow[]> {
  const params: unknown[] = [ctx.acc, ctx.projectId];
  const readScope = recordReadScopeSql(ctx.viewer, params, ctx.scope);
  return (await pool.query<TaskRow>(
    `SELECT DISTINCT ON (r.id) ${taskRowSql('NULL::text')}
       FROM boards b JOIN record_locations l ON l.board_id = b.id ${TASK_JOINS}
      WHERE b.account_id = $1 AND b.project_id = $2 AND b.kind <> 'milestones' AND b.archived_at IS NULL AND b.closed_at IS NULL
        AND c.stage IN ('active', 'waiting', 'review') AND ${RECORD_OPEN_SQL} ${readScope}
      ORDER BY r.id, l.is_primary DESC LIMIT ${TASK_LIMIT}`, params)).rows;
}

async function readWork(ctx: Ctx, active: readonly BacklogSprint[]): Promise<Pick<ProjectOverview, 'sprints' | 'flow' | 'attention'>> {
  const rows = (active.length ? await sprintTasks(ctx, active) : await flowTasks(ctx))
    .map((r) => ({ ...r, id: Number(r.id), boardId: Number(r.boardId) }));
  const isOpen = (r: TaskRow): boolean => r.statusActive && r.statusKey !== 'cancelled' && !isSprintRecordDone(r);
  const open = [...new Map(rows.filter(isOpen).map((r) => [r.id, r])).values()];
  const boards = [...new Set(active.map((s) => s.boardId))];
  const [details, facts, goals, late] = await Promise.all([
    withWorkDetails(ctx.viewer, open),
    // Возвраты считает экран «Спринт»; досок с идущим спринтом у проекта единицы.
    Promise.all(boards.map((id) => readSprintFacts(id, ctx.viewer))),
    readGoals(ctx, active),
    overdueBefore(),
  ]);
  const returns = new Map(facts.flatMap((f) => f.returns).map((r) => [r.recordId, r.count]));
  const tasks: OverviewTask[] = details.map((t) => ({
    id: t.id, title: t.title, statusName: t.statusName, boardId: t.boardId, dueAt: t.dueAt ? iso(t.dueAt) : null,
    path: t.path, since: t.since, returned: t.returned, blockedBy: t.blockedBy, assignees: t.assignees,
    estimate: t.estimate, estimateScale: t.estimateScale, returns: Math.max(returns.get(t.id) ?? 0, t.returned ? 1 : 0),
  }));
  const picked = pickAttention(tasks, late);
  const key = taskKeyFormatter(await projectKeysOfRecords(picked.map((t) => t.id), ctx.acc));
  const byId = new Map(tasks.map((t) => [t.id, t]));
  // У сделанных задач подробностей не читаем; их очки уже сложил «Бэклог».
  return {
    flow: active.length ? null : openSteps(tasks),
    sprints: active.map((s) => {
      const mine = rows.filter((r) => r.sprint === keyOfSprint(s));
      const live = mine.filter((r) => byId.has(r.id)).map((r) => byId.get(r.id)!);
      const steps = openSteps(live);
      if (s.doneTasks > 0) steps.unshift({ key: 'done', name: 'Готово', tasks: s.doneTasks, points: s.donePoints });
      return {
        id: s.id, source: s.source, boardId: s.boardId, name: s.name, startsOn: s.startsOn, endsOn: s.endsOn,
        tasks: s.tasks, doneTasks: s.doneTasks, points: s.points, donePoints: s.donePoints,
        goal: goals.get(keyOfSprint(s)) ?? '', steps,
        openPoints: live.reduce((sum, t) => sum + (t.estimate ?? 0), 0),
        unestimated: live.filter((t) => t.estimate == null).length,
        cancelled: mine.filter((r) => r.statusKey === 'cancelled').length,
      };
    }),
    attention: picked.map((t) => ({ ...t, key: key(t.id) })),
  };
}

async function readGoals(ctx: Ctx, sprints: readonly BacklogSprint[]): Promise<Map<string, string>> {
  if (!sprints.length) return new Map();
  const ids = (source: BacklogSprint['source']): number[] => sprints.filter((s) => s.source === source).map((s) => s.id);
  const { rows } = await pool.query<{ key: string; goal: string | null }>(
    `SELECT 'sprint:' || id AS key, goal FROM dev_board_sprints WHERE account_id = $1 AND id = ANY($2::bigint[])
     UNION ALL SELECT 'board:' || id, goal FROM boards WHERE account_id = $1 AND id = ANY($3::bigint[])`,
    [ctx.acc, ids('sprint'), ids('board')]);
  return new Map(rows.map((r) => [r.key, r.goal?.trim() ?? '']));
}

/** Сдали на проверку, вернули, закрыли. Остальные смены статуса — шум для обзора. */
async function statusEvents(ctx: Ctx): Promise<OverviewEvent[]> {
  const params: unknown[] = [ctx.acc, ctx.projectId];
  const readScope = recordReadScopeSql(ctx.viewer, params, ctx.scope);
  const { rows } = await pool.query<{
    kind: 'review' | 'returned' | 'closed'; at: Date; id: string; title: string;
    byId: string | null; byName: string | null; authorUserKind: string | null; authorLogin: string | null;
  }>(
    `SELECT * FROM (
       SELECT a.id AS action, a.created_at AS at, r.id, r.title,
              u.id AS "byId", ${displayNameSql('u')} AS "byName", u.kind AS "authorUserKind", u.login AS "authorLogin",
              CASE WHEN t.active IS NOT FALSE AND (f.active IS FALSE OR (f.key = 'review' AND t.position < f.position)) THEN 'returned'
                   WHEN t.key = 'review' THEN 'review'
                   WHEN t.active IS FALSE AND t.key <> 'cancelled' THEN 'closed' END AS kind
         FROM record_actions a
         JOIN records r ON r.id = a.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
         JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
         JOIN statuses t ON t.status_set_id = ot.status_set_id AND t.key = a.payload->>'toKey'
         LEFT JOIN statuses f ON f.status_set_id = ot.status_set_id AND f.key = a.payload->>'fromKey'
         LEFT JOIN users u ON u.id = a.author_id AND u.account_id = $1
        WHERE a.type = 'status_change' AND a.created_at > now() - interval '${FEED_DAYS} days'
          AND (r.project_id = $2 OR (r.project_id IS NULL AND EXISTS (
            SELECT 1 FROM record_locations l JOIN boards b ON b.id = l.board_id WHERE l.record_id = r.id AND b.project_id = $2)))
          ${readScope}
     ) e WHERE e.kind IS NOT NULL ORDER BY e.at DESC, e.action DESC LIMIT ${FEED_LIMIT}`, params);
  const key = taskKeyFormatter(await projectKeysOfRecords(rows.map((r) => Number(r.id)), ctx.acc));
  return rows.map((r) => ({
    kind: r.kind, at: iso(r.at), task: { id: Number(r.id), key: key(Number(r.id)), title: r.title },
    by: r.byId == null ? null : { id: Number(r.byId), name: r.byName ?? '', kind: authorKindOf(r) },
  }));
}

/**
 * Решения проекта из вики: страницы, привязанные к проекту, и всё под ними — если это
 * документ по шаблону «Решение» или решением названа сама страница либо её папка.
 */
async function readDecisions(ctx: Ctx): Promise<OverviewDecision[]> {
  const { rows } = await pool.query<{ id: string; title: string; at: Date; by: string | null }>(
    `WITH RECURSIVE tree AS (
       SELECT p.id, p.parent_id, p.title, ARRAY[p.id] AS path FROM dev_wiki_pages p
        WHERE p.account_id = $1 AND p.space = 'wiki' AND (
          EXISTS (SELECT 1 FROM dev_wiki_links k
                   WHERE k.account_id = $1 AND k.from_page_id = p.id AND k.to_record_id = $2 AND k.kind = 'manual')
          OR (p.parent_id IS NULL AND lower(btrim(p.title)) = (SELECT lower(btrim(title)) FROM records WHERE id = $2 AND account_id = $1)))
       UNION ALL
       SELECT p.id, p.parent_id, p.title, tree.path || p.id
         FROM dev_wiki_pages p JOIN tree ON p.parent_id = tree.id
        WHERE p.account_id = $1 AND p.space = 'wiki' AND NOT p.id = ANY(tree.path)
     )
     SELECT DISTINCT p.id, p.title, p.updated_at AS at, ${displayNameSql('u')} AS by
       FROM tree JOIN dev_wiki_pages p ON p.id = tree.id AND p.account_id = $1
       LEFT JOIN dev_wiki_pages up ON up.id = p.parent_id AND up.account_id = $1
       LEFT JOIN users u ON u.id = COALESCE(p.updated_by, p.created_by) AND u.account_id = $1
      WHERE p.archived_at IS NULL AND p.kind = 'page'
        AND (p.title ~* '(^|[^а-яё])решени[еяй]' OR up.title ~* '(^|[^а-яё])решени[еяй]'
             OR strpos(p.blocks::text, 'Принятое решение</h2>') > 0)
        AND ${wikiVisibleSql('p.id', '$1', ctx.viewer)}
      ORDER BY p.updated_at DESC, p.id DESC LIMIT ${DECISION_LIMIT}`, [ctx.acc, ctx.projectId]);
  return rows.map((r) => ({ id: Number(r.id), title: r.title, at: iso(r.at), by: r.by }));
}

/** Число на полосе — то же, что на вкладке (nav-counts.ts). */
async function backlogNumbers(ctx: Ctx, backlog: BacklogResult): Promise<NonNullable<ProjectOverview['backlog']>> {
  if (backlog.total > backlog.items.length) {
    return { total: await countQueue(ctx.acc, ctx.projectId, ctx.viewer, ctx.scope), ready: null };
  }
  const queue = backlog.items.filter((item) => item.sprintId === null);
  return { total: queue.length, ready: queue.filter(isBacklogReady).length };
}

/** Ближайшая веха: со сроком и незакрытыми задачами. */
function nearestMilestone(milestones: readonly BacklogMilestone[]): BacklogMilestone | null {
  return milestones.filter((m) => m.dueAt !== null).sort((a, b) => a.dueAt!.localeCompare(b.dueAt!))[0] ?? null;
}

export async function readOverview(projectId: number, viewer: Viewer): Promise<ProjectOverview> {
  await assertProjectAccess(projectId, viewer);
  const team = await readTeam(projectId);
  if (!viewer.isStaff) {
    return {
      projectId, team, intake: null, backlog: null, sprints: [], flow: null, velocity: null, attention: [],
      release: null, milestone: null, events: [], decisions: [],
    };
  }
  const ctx: Ctx = { acc: await accountId(), projectId, viewer, scope: await readScopeOf(viewer) };
  const [backlog, { intake, events: arrivals }, changes, updates, decisions] = await Promise.all([
    readBacklog(projectId, viewer), readIntake(ctx), statusEvents(ctx), listProjectUpdates(projectId, viewer, { limit: 5 }), readDecisions(ctx),
  ]);
  const nearest = backlog.releases[0];
  const [numbers, work, releases] = await Promise.all([
    backlogNumbers(ctx, backlog),
    readWork(ctx, backlog.sprints.filter((s) => s.state === 'active')),
    nearest ? readReleases(viewer, { releaseIds: [nearest.id] }, { openOnly: true }) : [],
  ]);
  const said: OverviewEvent[] = updates.items.map((u) => ({
    kind: 'update', at: u.createdAt, health: u.health, summary: u.summary,
    by: u.authorId === null ? null : { id: u.authorId, name: u.authorName ?? '', kind: 'person' },
  }));
  return {
    projectId, team, intake, backlog: numbers, velocity: backlog.velocity, ...work,
    release: releases[0] ?? null, milestone: nearest ? null : nearestMilestone(backlog.milestones),
    events: [...changes, ...arrivals, ...said].sort((a, b) => b.at.localeCompare(a.at)).slice(0, FEED_LIMIT),
    decisions,
  };
}
