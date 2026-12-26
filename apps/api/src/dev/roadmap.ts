import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { can, visibleDataSql } from '../permissions.js';
import { NOT_DUPLICATE_SQL, PLANFIX_STATUS_NAMED, RECORD_OPEN_SQL } from '../record-open.js';
import { TASK_PROJECT_SQL } from '../project-progress.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { readReleases } from './product-releases.js';
import { readScopeOf } from './project-access.js';
import { assertRoadmapStaff, roadmapGoals } from './roadmap-goals.js';
import type { ProjectHealth } from './project-updates.js';

interface ProjectRow {
  id: number;
  title: string;
  startAt: Date | null;
  dueAt: Date | null;
  legacyStart: string | null;
  legacyEnd: string | null;
  done: boolean;
  cancelled: boolean;
  observer: boolean;
  health: ProjectHealth | null;
  summary: string | null;
  publishedAt: Date | null;
}
interface MilestoneRow {
  projectId: number;
  id: number;
  title: string;
  dueAt: Date | null;
  done: boolean;
  total: number;
  completed: number;
}
interface LinkRow { fromId: number; toId: number; kind: 'blocks' | 'depends' }

function iso(value: Date | string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function roadmapLinks(rows: readonly LinkRow[], visible: ReadonlySet<number>) {
  const edges = new Map<string, { before: number; after: number }>();
  for (const row of rows) {
    const before = Number(row.kind === 'blocks' ? row.fromId : row.toId);
    const after = Number(row.kind === 'blocks' ? row.toId : row.fromId);
    if (before !== after && visible.has(before) && visible.has(after)) {
      edges.set(`${before}:${after}`, { before, after });
    }
  }
  return [...edges.values()];
}

export function milestonePercent(item: Pick<MilestoneRow, 'total' | 'completed' | 'done'>): number {
  return item.total ? Math.floor(100 * item.completed / item.total) : item.done ? 100 : 0;
}

/** Проект, веха и каждое слагаемое прогресса проходят проверку видимости отдельно. */
export async function readRoadmap(viewer: Viewer) {
  assertRoadmapStaff(viewer);
  return runWithActorPermissions(viewer.userId, () => readRoadmapInContext(viewer));
}

async function readRoadmapInContext(viewer: Viewer) {
  const acc = await accountId();
  const visibility = await readScopeOf(viewer);
  const params: unknown[] = [acc, viewer.userId];
  const scope = recordReadScopeSql(viewer, params, visibility);
  const [projectRows, canEdit] = await Promise.all([
    pool.query<ProjectRow>(
      `WITH board AS MATERIALIZED (
         SELECT project_id, bool_or(closed_at IS NULL) AS open FROM boards
          WHERE account_id=$1 AND project_id IS NOT NULL AND archived_at IS NULL GROUP BY project_id
       ),
       goal_project AS MATERIALIZED (
         SELECT DISTINCT gp.project_id
           FROM dev_goal_projects gp
           JOIN records r ON r.id=gp.goal_id AND r.account_id=$1 AND r.deleted_at IS NULL
          WHERE gp.account_id=$1 ${scope}
       ),
       task_status AS (
         SELECT ${TASK_PROJECT_SQL} AS project_id, bool_and(NOT ${RECORD_OPEN_SQL}) AS done
           FROM records r JOIN object_types ot ON ot.id=r.object_type_id AND ot.key='task'
           LEFT JOIN statuses s ON s.id=r.status_id
          WHERE r.account_id=$1 AND r.deleted_at IS NULL ${scope}
          GROUP BY 1
       )
       SELECT r.id, r.title, r.start_at AS "startAt", r.due_at AS "dueAt",
              ${visibleDataSql(viewer.role, 'r.object_type_id', 'start', "r.data->>'start'")} AS "legacyStart",
              ${visibleDataSql(viewer.role, 'r.object_type_id', 'end', "r.data->>'end'")} AS "legacyEnd",
              CASE WHEN s.id IS NOT NULL OR ${PLANFIX_STATUS_NAMED} THEN NOT ${RECORD_OPEN_SQL}
                   ELSE COALESCE(tasks.done,false) END AS done,
              COALESCE(s.key='cancelled',false) AS cancelled,
              EXISTS (SELECT 1 FROM record_assignees a WHERE a.record_id=r.id AND a.user_id=$2 AND a.role='auditor') AS observer,
              last_update.health, last_update.summary, last_update.created_at AS "publishedAt"
         FROM records r JOIN object_types ot ON ot.id=r.object_type_id AND ot.key='project'
         LEFT JOIN statuses s ON s.id=r.status_id
         LEFT JOIN project_code pc ON pc.project_id=r.id AND pc.account_id=$1
         LEFT JOIN board ON board.project_id=r.id
         LEFT JOIN task_status tasks ON tasks.project_id=r.id
         LEFT JOIN LATERAL (
           SELECT u.health,u.summary,u.created_at FROM dev_project_updates u
            WHERE u.project_id=r.id AND u.account_id=$1 ORDER BY u.created_at DESC,u.id DESC LIMIT 1
         ) last_update ON true
        WHERE r.account_id=$1 AND r.deleted_at IS NULL AND ${NOT_DUPLICATE_SQL}
          -- Те же проекты разработки, что на экране «Проекты», плюс привязанные к видимым квартальным целям (GitLab #424).
          AND (COALESCE(board.open, pc.project_id IS NOT NULL)
               OR r.id IN (SELECT project_id FROM goal_project))
          ${scope}
        ORDER BY r.due_at ASC NULLS LAST,r.title,r.id`, params,
    ),
    can('project', viewer.role, 'edit'),
  ]);

  const projects = projectRows.rows.map(({ observer, legacyStart, legacyEnd, ...p }) => ({
    ...p, id: Number(p.id),
    startAt: iso(p.startAt) ?? iso(legacyStart),
    dueAt: iso(p.dueAt) ?? iso(legacyEnd),
    publishedAt: iso(p.publishedAt),
    canEdit: canEdit && !observer,
  }));
  const projectMap = new Map(projects.map((p) => [p.id, p]));
  const taskParams: unknown[] = [acc, [...projectMap.keys()]];
  const taskScope = recordReadScopeSql(viewer, taskParams, visibility);
  const [milestoneRows, releases, goals] = await Promise.all([
    pool.query<MilestoneRow>(
      `WITH cards AS (
         SELECT b.project_id, b.id AS board_id, r.id, r.title, r.parent_id, r.due_at, NOT ${RECORD_OPEN_SQL} AS done
           FROM boards b
           JOIN record_locations l ON l.board_id=b.id AND l.account_id=$1
           JOIN records r ON r.id=l.record_id AND r.account_id=$1
           JOIN object_types ot ON ot.id=r.object_type_id AND ot.key='task'
           LEFT JOIN statuses s ON s.id=r.status_id
          WHERE b.account_id=$1 AND b.project_id=ANY($2::bigint[]) AND b.archived_at IS NULL AND b.kind='milestones'
            AND r.deleted_at IS NULL AND ${NOT_DUPLICATE_SQL} ${taskScope}
       ), roots AS (
         SELECT DISTINCT c.project_id, c.id, c.title, c.due_at, c.done FROM cards c
          WHERE NOT EXISTS (SELECT 1 FROM cards p WHERE p.board_id=c.board_id AND p.id=c.parent_id)
       ), children AS (
         SELECT r.parent_id, count(*)::int AS total,
                (count(*) FILTER (WHERE NOT ${RECORD_OPEN_SQL}))::int AS completed
           FROM records r JOIN object_types ot ON ot.id=r.object_type_id AND ot.key='task'
           LEFT JOIN statuses s ON s.id=r.status_id
          WHERE r.account_id=$1 AND r.deleted_at IS NULL AND r.parent_id IN (SELECT id FROM roots)
            AND ${NOT_DUPLICATE_SQL} ${taskScope}
          GROUP BY r.parent_id
       )
       SELECT m.project_id AS "projectId", m.id, m.title, m.due_at AS "dueAt", m.done,
              COALESCE(ch.total,0) AS total, COALESCE(ch.completed,0) AS completed
         FROM roots m LEFT JOIN children ch ON ch.parent_id=m.id
        ORDER BY m.due_at ASC NULLS LAST, m.id`, taskParams,
    ),
    // Релизы продуктов — с долями по проектам, посчитанными правами смотрящего (GitLab #386).
    readReleases(viewer, 'all'),
    roadmapGoals(viewer, acc, visibility, projectMap),
  ]);
  const milestones = milestoneRows.rows.map((m) => ({
    ...m, id: Number(m.id), projectId: Number(m.projectId), dueAt: iso(m.dueAt), percent: milestonePercent(m),
  }));
  const visible = new Set([...projectMap.keys(), ...milestones.map((m) => m.id)]);
  const links = await pool.query<LinkRow>(
    `SELECT from_id AS "fromId", to_id AS "toId", kind FROM record_links
      WHERE kind IN ('blocks','depends') AND from_id=ANY($1::bigint[]) AND to_id=ANY($1::bigint[])`,
    [[...visible]],
  );
  return { projects, milestones, releases, links: roadmapLinks(links.rows, visible), ...goals };
}
