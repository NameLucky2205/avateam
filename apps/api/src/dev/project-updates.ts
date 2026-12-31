// Апдейты статуса проекта («в графике / под риском / отстаёт»), лента истории
// проекта и снимки плана «план тогда / план сейчас» (GitLab #160, #345).

import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { assertMayChangeTask, recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { assertProjectAccess, notHiddenSql, readScopeForRecords, readScopeOf } from './project-access.js';
import {
  PROJECT_HISTORY_KINDS,
  recordProjectHistoryEvent,
  type ProjectHistoryKind,
} from './project-history-log.js';
import {
  captureLiveProjectPlan,
  insertSnapshotInTx,
  loadSnapshotState,
  normalizeCapturedMetrics,
  normalizeSnapshotMilestones,
  toIsoOrNull,
  type ProjectCapturedMetrics,
  type ProjectSnapshotItem,
} from './project-plan-capture.js';
import {
  WEEKLY_UPDATE_CADENCE_DAYS,
  diffProjectPlans,
  filterPlanTasksByAllowedIds,
  formatProjectHistorySummary,
  isUpdateOverdue,
  type ProjectHealth,
  type ProjectPlanState,
  type ProjectPlansDiff,
  type SnapshotMilestoneItem,
  type SnapshotTaskItem,
} from './project-snapshots-diff.js';

export {
  PROJECT_HISTORY_KINDS,
  WEEKLY_UPDATE_CADENCE_DAYS,
  diffProjectPlans,
  formatProjectHistorySummary,
  isUpdateOverdue,
  type ProjectCapturedMetrics,
  type ProjectHealth,
  type ProjectHistoryKind,
  type ProjectPlanState,
  type ProjectPlansDiff,
  type ProjectSnapshotItem,
  type SnapshotMilestoneItem,
  type SnapshotTaskItem,
};

export interface ProjectUpdateItem {
  id: number;
  projectId: number;
  authorId: number | null;
  authorName: string | null;
  health: ProjectHealth;
  summary: string;
  metrics: ProjectCapturedMetrics;
  createdAt: string;
}

export interface ProjectUpdatesListResult {
  projectId: number;
  latestHealth: ProjectHealth | null;
  lastUpdatedAt: string | null;
  updateOverdue: boolean;
  cadenceDays: number;
  items: ProjectUpdateItem[];
}

export interface ProjectHealthSummaryItem {
  projectId: number;
  health: ProjectHealth | null;
  summary: string | null;
  updatedAt: string | null;
  authorId: number | null;
  authorName: string | null;
  updateOverdue: boolean;
  dueShiftsCount: number;
}

export interface ProjectHistoryItem {
  id: number;
  projectId: number;
  actorId: number | null;
  actorName: string | null;
  kind: ProjectHistoryKind;
  summary: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface ProjectSnapshotDiffEndpointMeta {
  id: number | null;
  isLive: boolean;
  label: string;
  capturedAt: string;
  plannedStartAt: string | null;
  plannedDueAt: string | null;
  ownerId: number | null;
  ownerName: string | null;
  taskCount: number;
  doneCount: number;
  milestonesCount: number;
}

export interface ProjectSnapshotDiffResult {
  projectId: number;
  from: ProjectSnapshotDiffEndpointMeta;
  to: ProjectSnapshotDiffEndpointMeta;
  diff: ProjectPlansDiff;
}

/** Опубликовать апдейт статуса проекта (#160) с авто-захватом метрик и записью в историю. */
export async function createProjectUpdate(
  projectId: number,
  input: {
    health: ProjectHealth;
    summary: string;
    createSnapshot?: boolean;
    snapshotLabel?: string;
  },
  viewer: Viewer,
): Promise<{ update: ProjectUpdateItem; snapshot: ProjectSnapshotItem | null }> {
  await assertProjectAccess(projectId, viewer);
  await assertMayChangeTask(projectId, viewer.userId);
  const acc = await accountId();
  const cleanSummary = input.summary.trim();
  if (!cleanSummary) {
    throw Object.assign(new Error('Опишите текущее состояние проекта в апдейте'), { status: 400 });
  }

  return tx(async (c) => {
    const { plan, metrics } = await captureLiveProjectPlan(c, acc, projectId);
    const inserted = (await c.query<{ id: number; createdAt: Date }>(
      `INSERT INTO dev_project_updates (account_id, project_id, author_id, health, summary, metrics)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       RETURNING id, created_at AS "createdAt"`,
      [acc, projectId, viewer.userId, input.health, cleanSummary, JSON.stringify(metrics)],
    )).rows[0]!;

    const updateId = Number(inserted.id);
    await recordProjectHistoryEvent(c, {
      accountId: acc,
      projectId,
      actorId: viewer.userId,
      kind: 'update',
      payload: {
        updateId,
        health: input.health,
        summary: cleanSummary,
        metrics,
      },
    });

    // Если снимков у проекта ещё не было — фиксируем базовый план автоматически,
    // чтобы позже всегда было с чем сравнить «план тогда / план сейчас».
    const existingSnapshots = (await c.query(
      'SELECT 1 FROM dev_project_snapshots WHERE account_id = $1 AND project_id = $2 LIMIT 1',
      [acc, projectId],
    )).rowCount ?? 0;
    const shouldSnapshot = input.createSnapshot === true || existingSnapshots === 0;
    const snapshot = shouldSnapshot
      ? await insertSnapshotInTx(
          c,
          acc,
          projectId,
          viewer.userId,
          input.snapshotLabel?.trim() || (existingSnapshots === 0 ? 'Базовый план' : 'Апдейт статуса'),
          plan,
          existingSnapshots === 0 && input.createSnapshot !== true,
        )
      : null;

    const authorRow = (await c.query<{ name: string }>(
      `SELECT ${displayNameSql('u')} AS name FROM users u WHERE u.id = $1 AND u.account_id = $2`,
      [viewer.userId, acc],
    )).rows[0];

    return {
      update: {
        id: updateId,
        projectId,
        authorId: viewer.userId,
        authorName: authorRow?.name ?? null,
        health: input.health,
        summary: cleanSummary,
        metrics,
        createdAt: new Date(inserted.createdAt).toISOString(),
      },
      snapshot,
    };
  });
}

/** Список апдейтов здоровья проекта + признак просроченного еженедельного ритма (#160). */
export async function listProjectUpdates(
  projectId: number,
  viewer: Viewer,
  opts: { limit?: number } = {},
): Promise<ProjectUpdatesListResult> {
  await assertProjectAccess(projectId, viewer);
  const acc = await accountId();
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 200);

  const rows = (await pool.query<{
    id: number;
    projectId: number;
    authorId: number | null;
    authorName: string | null;
    health: ProjectHealth;
    summary: string;
    metrics: unknown;
    createdAt: Date;
  }>(
    `SELECT u.id, u.project_id AS "projectId",
            u.author_id AS "authorId",
            CASE WHEN au.id IS NOT NULL THEN ${displayNameSql('au')} ELSE NULL END AS "authorName",
            u.health, u.summary, u.metrics,
            u.created_at AS "createdAt"
       FROM dev_project_updates u
       LEFT JOIN users au ON au.id = u.author_id AND au.account_id = u.account_id
      WHERE u.account_id = $1 AND u.project_id = $2
      ORDER BY u.created_at DESC, u.id DESC
      LIMIT $3`,
    [acc, projectId, limit],
  )).rows;

  const items: ProjectUpdateItem[] = rows.map((r) => ({
    id: Number(r.id),
    projectId: Number(r.projectId),
    authorId: r.authorId == null ? null : Number(r.authorId),
    authorName: r.authorName ?? null,
    health: r.health,
    summary: String(r.summary),
    metrics: normalizeCapturedMetrics(r.metrics),
    createdAt: new Date(r.createdAt).toISOString(),
  }));

  const latest = items[0] ?? null;
  return {
    projectId,
    latestHealth: latest?.health ?? null,
    lastUpdatedAt: latest?.createdAt ?? null,
    updateOverdue: isUpdateOverdue(latest?.createdAt ?? null),
    cadenceDays: WEEKLY_UPDATE_CADENCE_DAYS,
    items,
  };
}

/** Пакетная сводка здоровья и числа переносов сроков по всем видимым проектам (#160, #345). */
export async function getProjectsHealthSummary(
  viewer: Viewer,
): Promise<{ items: ProjectHealthSummaryItem[] }> {
  const acc = await accountId();
  const params: unknown[] = [acc];
  const scope = await readScopeOf(viewer);
  const notHidden = notHiddenSql('p.id', scope.hiddenIds ?? [], params);
  const readScope = recordReadScopeSql(viewer, params, scope);

  const rows = (await pool.query<{
    projectId: number;
    health: ProjectHealth | null;
    summary: string | null;
    updatedAt: Date | null;
    authorId: number | null;
    authorName: string | null;
    dueShiftsCount: number;
  }>(
    `WITH visible_projects AS (
       SELECT p.id
         FROM records p
         JOIN object_types ot ON ot.id = p.object_type_id
        WHERE p.account_id = $1
          AND ot.key = 'project'
          AND p.deleted_at IS NULL
          AND ${notHidden}
          AND EXISTS (SELECT 1 FROM records r WHERE r.id = p.id ${readScope})
     ),
     latest_updates AS (
       SELECT DISTINCT ON (u.project_id)
              u.project_id,
              u.health,
              u.summary,
              u.created_at,
              u.author_id,
              CASE WHEN au.id IS NOT NULL THEN ${displayNameSql('au')} ELSE NULL END AS author_name
         FROM dev_project_updates u
         JOIN visible_projects vp ON vp.id = u.project_id
         LEFT JOIN users au ON au.id = u.author_id AND au.account_id = u.account_id
        WHERE u.account_id = $1
        ORDER BY u.project_id, u.created_at DESC, u.id DESC
     ),
     shift_counts AS (
       SELECT h.project_id,
              COUNT(*)::int AS due_shifts_count
         FROM dev_project_history h
         JOIN visible_projects vp ON vp.id = h.project_id
        WHERE h.account_id = $1
          AND h.kind IN ('due_shift', 'milestone_shift')
        GROUP BY h.project_id
     )
     SELECT vp.id AS "projectId",
            lu.health,
            lu.summary,
            lu.created_at AS "updatedAt",
            lu.author_id AS "authorId",
            lu.author_name AS "authorName",
            COALESCE(sc.due_shifts_count, 0)::int AS "dueShiftsCount"
       FROM visible_projects vp
       LEFT JOIN latest_updates lu ON lu.project_id = vp.id
       LEFT JOIN shift_counts sc ON sc.project_id = vp.id
      ORDER BY vp.id ASC`,
    params,
  )).rows;

  const now = new Date();
  return {
    items: rows.map((r) => {
      const updatedAt = toIsoOrNull(r.updatedAt);
      return {
        projectId: Number(r.projectId),
        health: r.health ?? null,
        summary: r.summary ?? null,
        updatedAt,
        authorId: r.authorId == null ? null : Number(r.authorId),
        authorName: r.authorName ?? null,
        updateOverdue: isUpdateOverdue(updatedAt, now),
        dueShiftsCount: Number(r.dueShiftsCount ?? 0),
      };
    }),
  };
}

/** Лента проектной истории с фильтром по типу события (#345). */
export async function listProjectHistory(
  projectId: number,
  viewer: Viewer,
  opts: { kind?: ProjectHistoryKind; kinds?: readonly ProjectHistoryKind[]; limit?: number } = {},
): Promise<{ projectId: number; items: ProjectHistoryItem[] }> {
  await assertProjectAccess(projectId, viewer);
  const acc = await accountId();
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 100), 1), 300);

  const filterKinds = opts.kinds && opts.kinds.length > 0
    ? [...opts.kinds]
    : opts.kind ? [opts.kind] : null;

  const params: unknown[] = [acc, projectId];
  let kindClause = '';
  if (filterKinds && filterKinds.length > 0) {
    params.push(filterKinds);
    kindClause = `AND h.kind = ANY($${params.length}::text[])`;
  }
  // После переноса в закрытый проект старое событие всё ещё содержит название задачи.
  const readScope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
  params.push(limit);

  const rows = (await pool.query<{
    id: number;
    projectId: number;
    actorId: number | null;
    actorName: string | null;
    kind: ProjectHistoryKind;
    payload: Record<string, unknown> | null;
    createdAt: Date;
  }>(
    `SELECT h.id, h.project_id AS "projectId",
            h.actor_id AS "actorId",
            CASE WHEN u.id IS NOT NULL THEN ${displayNameSql('u')} ELSE NULL END AS "actorName",
            h.kind, h.payload, h.created_at AS "createdAt"
       FROM dev_project_history h
       LEFT JOIN users u ON u.id = h.actor_id AND u.account_id = h.account_id
      WHERE h.account_id = $1 AND h.project_id = $2 ${kindClause}
        AND (h.kind <> 'scope_change' OR EXISTS (
          SELECT 1 FROM records r
           WHERE r.account_id = h.account_id AND r.id = (h.payload->>'recordId')::bigint
             AND r.deleted_at IS NULL ${readScope}
        ))
      ORDER BY h.created_at DESC, h.id DESC
      LIMIT $${params.length}`,
    params,
  )).rows;

  return {
    projectId,
    items: rows.map((r) => {
      const payload = (r.payload && typeof r.payload === 'object' ? r.payload : {}) as Record<string, unknown>;
      return {
        id: Number(r.id),
        projectId: Number(r.projectId),
        actorId: r.actorId == null ? null : Number(r.actorId),
        actorName: r.actorName ?? null,
        kind: r.kind,
        summary: formatProjectHistorySummary(r.kind, payload),
        payload,
        createdAt: new Date(r.createdAt).toISOString(),
      };
    }),
  };
}

/** Создать именованный снимок плана проекта (#345). */
export async function createProjectSnapshot(
  projectId: number,
  input: { label: string },
  viewer: Viewer,
): Promise<ProjectSnapshotItem> {
  await assertProjectAccess(projectId, viewer);
  await assertMayChangeTask(projectId, viewer.userId);
  const acc = await accountId();
  const cleanLabel = input.label.trim();
  if (!cleanLabel) {
    throw Object.assign(new Error('Укажите название снимка плана'), { status: 400 });
  }

  return tx(async (c) => {
    const { plan } = await captureLiveProjectPlan(c, acc, projectId);
    return insertSnapshotInTx(c, acc, projectId, viewer.userId, cleanLabel, plan, false);
  });
}

/** Список сохранённых снимков плана проекта (#345). */
export async function listProjectSnapshots(
  projectId: number,
  viewer: Viewer,
  opts: { limit?: number } = {},
): Promise<{ projectId: number; items: ProjectSnapshotItem[] }> {
  await assertProjectAccess(projectId, viewer);
  const acc = await accountId();
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 200);

  const rows = (await pool.query<{
    id: number;
    projectId: number;
    authorId: number | null;
    authorName: string | null;
    label: string;
    plannedStartAt: Date | null;
    plannedDueAt: Date | null;
    ownerId: number | null;
    ownerName: string | null;
    milestones: unknown;
    taskCount: number;
    doneCount: number;
    createdAt: Date;
  }>(
    `SELECT s.id, s.project_id AS "projectId",
            s.author_id AS "authorId",
            CASE WHEN u.id IS NOT NULL THEN ${displayNameSql('u')} ELSE NULL END AS "authorName",
            s.label,
            s.planned_start_at AS "plannedStartAt",
            s.planned_due_at AS "plannedDueAt",
            s.owner_id AS "ownerId",
            s.owner_name AS "ownerName",
            s.milestones,
            s.task_count AS "taskCount",
            s.done_count AS "doneCount",
            s.created_at AS "createdAt"
       FROM dev_project_snapshots s
       LEFT JOIN users u ON u.id = s.author_id AND u.account_id = s.account_id
      WHERE s.account_id = $1 AND s.project_id = $2
      ORDER BY s.created_at DESC, s.id DESC
      LIMIT $3`,
    [acc, projectId, limit],
  )).rows;

  return {
    projectId,
    items: rows.map((r) => {
      const milestones = normalizeSnapshotMilestones(r.milestones);
      return {
        id: Number(r.id),
        projectId: Number(r.projectId),
        authorId: r.authorId == null ? null : Number(r.authorId),
        authorName: r.authorName ?? null,
        label: String(r.label),
        plannedStartAt: toIsoOrNull(r.plannedStartAt),
        plannedDueAt: toIsoOrNull(r.plannedDueAt),
        ownerId: r.ownerId == null ? null : Number(r.ownerId),
        ownerName: r.ownerName ?? null,
        milestones,
        milestonesCount: milestones.length,
        taskCount: Number(r.taskCount ?? 0),
        doneCount: Number(r.doneCount ?? 0),
        createdAt: new Date(r.createdAt).toISOString(),
      };
    }),
  };
}

function planMeta(p: ProjectPlanState): ProjectSnapshotDiffEndpointMeta {
  return {
    id: p.id,
    isLive: p.isLive,
    label: p.label,
    capturedAt: p.capturedAt,
    plannedStartAt: p.plannedStartAt,
    plannedDueAt: p.plannedDueAt,
    ownerId: p.ownerId,
    ownerName: p.ownerName,
    taskCount: p.taskCount,
    doneCount: p.doneCount,
    milestonesCount: p.milestones.length,
  };
}

/** Сравнить снимок fromId с другим снимком toId либо с живым «планом сейчас» (#345). */
export async function getProjectSnapshotDiff(
  projectId: number,
  opts: { fromId: number; toId?: number | 'now' },
  viewer: Viewer,
): Promise<ProjectSnapshotDiffResult> {
  await assertProjectAccess(projectId, viewer);
  const acc = await accountId();

  const fromPlan = await loadSnapshotState(acc, projectId, opts.fromId);
  const toPlan = opts.toId == null || opts.toId === 'now'
    ? (await captureLiveProjectPlan(pool, acc, projectId)).plan
    : await loadSnapshotState(acc, projectId, opts.toId);

  // Снимки общие для проекта. Перед сравнением применяем текущие права
  // к обеим сторонам, чтобы скрытая задача не попала и в список удалённых
  // и не утекала через счётчики. Мягко удалённые задачи (deleted_at IS NOT NULL)
  // проверяем по тем же правам, не отбрасывая их, чтобы доступные зрителю
  // удалённые задачи оставались в removedTasks (#523).
  const ids = [...new Set([...fromPlan.tasks, ...toPlan.tasks].map((t) => t.id))];
  let allowed = new Set<number>();
  if (ids.length > 0) {
    const params: unknown[] = [acc, ids];
    const readScope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, ids));
    const visible = await pool.query<{ id: number }>(
      `SELECT r.id FROM records r
        WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) ${readScope}`,
      params,
    );
    allowed = new Set(visible.rows.map((r) => Number(r.id)));
  }
  const filteredFrom = filterPlanTasksByAllowedIds(fromPlan, allowed);
  const filteredTo = filterPlanTasksByAllowedIds(toPlan, allowed);

  return {
    projectId,
    from: planMeta(filteredFrom),
    to: planMeta(filteredTo),
    diff: diffProjectPlans(filteredFrom, filteredTo),
  };
}
