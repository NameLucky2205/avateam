// Сбор живого состояния плана проекта, чтение и запись снимков плана
// в dev_project_snapshots (GitLab #160, #345).

import { pool, type Db } from '../db.js';
import { overdueBefore } from '../overdue.js';
import { RECORD_OPEN_SQL } from '../record-open.js';
import { displayNameSql } from '../user-name.js';
import { recordProjectHistoryEvent } from './project-history-log.js';
import type {
  ProjectPlanState,
  SnapshotMilestoneItem,
  SnapshotTaskItem,
} from './project-snapshots-diff.js';

const SNAPSHOT_TASKS_LIMIT = 2000;

export interface ProjectCapturedMetrics {
  totalTasks: number;
  openTasks: number;
  doneTasks: number;
  overdueTasks: number;
  milestonesTotal: number;
  milestonesClosed: number;
  activeBoards: number;
  plannedStartAt: string | null;
  plannedDueAt: string | null;
}

export interface ProjectSnapshotItem {
  id: number;
  projectId: number;
  authorId: number | null;
  authorName: string | null;
  label: string;
  plannedStartAt: string | null;
  plannedDueAt: string | null;
  ownerId: number | null;
  ownerName: string | null;
  milestones: SnapshotMilestoneItem[];
  milestonesCount: number;
  taskCount: number;
  doneCount: number;
  createdAt: string;
}

export function toIsoOrNull(value: unknown): string | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

function toDayString(value: unknown): string | null {
  if (!value) return null;
  const raw = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const d = value instanceof Date ? value : new Date(raw);
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : null;
}

export function normalizeCapturedMetrics(raw: unknown): ProjectCapturedMetrics {
  const m = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    totalTasks: Number(m.totalTasks ?? 0),
    openTasks: Number(m.openTasks ?? 0),
    doneTasks: Number(m.doneTasks ?? 0),
    overdueTasks: Number(m.overdueTasks ?? 0),
    milestonesTotal: Number(m.milestonesTotal ?? 0),
    milestonesClosed: Number(m.milestonesClosed ?? 0),
    activeBoards: Number(m.activeBoards ?? 0),
    plannedStartAt: m.plannedStartAt ? String(m.plannedStartAt) : null,
    plannedDueAt: m.plannedDueAt ? String(m.plannedDueAt) : null,
  };
}

export function normalizeSnapshotMilestones(raw: unknown): SnapshotMilestoneItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const r = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    return {
      boardId: Number(r.boardId ?? 0),
      name: String(r.name ?? ''),
      kind: String(r.kind ?? 'standard'),
      startsOn: r.startsOn ? String(r.startsOn) : null,
      endsOn: r.endsOn ? String(r.endsOn) : null,
      closedAt: r.closedAt ? String(r.closedAt) : null,
      totalTasks: Number(r.totalTasks ?? 0),
      doneTasks: Number(r.doneTasks ?? 0),
    };
  });
}

export function normalizeSnapshotTasks(raw: unknown): SnapshotTaskItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    if (typeof item === 'number' || typeof item === 'string') {
      const id = Number(item);
      return { id, title: `#${id}`, dueAt: null, statusKey: null, done: false };
    }
    const r = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    return {
      id: Number(r.id ?? 0),
      title: String(r.title ?? ''),
      dueAt: r.dueAt ? String(r.dueAt) : null,
      statusKey: r.statusKey ? String(r.statusKey) : null,
      done: r.done === true,
    };
  });
}

async function resolveProjectOwner(
  db: Db,
  acc: number,
  projectRow: {
    id: number;
    authorId: number | null;
    aclOwnerId: number | null;
    data: Record<string, unknown> | null;
  },
): Promise<{ ownerId: number | null; ownerName: string | null }> {
  const assigneeRow = (await db.query<{ id: number; name: string }>(
    `SELECT u.id, ${displayNameSql('u')} AS name
       FROM record_assignees ra
       JOIN users u ON u.id = ra.user_id AND u.account_id = $2
      WHERE ra.record_id = $1 AND ra.role = 'assignee' AND u.status <> 'blocked'
      ORDER BY ra.assigned_seq ASC
      LIMIT 1`,
    [projectRow.id, acc],
  )).rows[0];
  if (assigneeRow) {
    return { ownerId: Number(assigneeRow.id), ownerName: assigneeRow.name };
  }

  const data = projectRow.data ?? {};
  const rawDataOwner = data.owner_id ?? data.responsible_id;
  const parsedDataOwner = rawDataOwner != null && Number.isInteger(Number(rawDataOwner)) && Number(rawDataOwner) > 0
    ? Number(rawDataOwner)
    : null;
  const fallbackId = parsedDataOwner ?? projectRow.authorId ?? projectRow.aclOwnerId ?? null;
  if (fallbackId == null) return { ownerId: null, ownerName: null };

  const userRow = (await db.query<{ id: number; name: string }>(
    `SELECT u.id, ${displayNameSql('u')} AS name FROM users u WHERE u.id = $1 AND u.account_id = $2`,
    [fallbackId, acc],
  )).rows[0];
  return userRow ? { ownerId: Number(userRow.id), ownerName: userRow.name } : { ownerId: null, ownerName: null };
}

/** Собрать живое состояние плана проекта (сроки, владелец, вехи/доски, задачи) для снимка или сравнения. */
export async function captureLiveProjectPlan(
  db: Db,
  acc: number,
  projectId: number,
): Promise<{ plan: ProjectPlanState; metrics: ProjectCapturedMetrics }> {
  const head = (await db.query<{
    id: number;
    title: string;
    startAt: Date | null;
    dueAt: Date | null;
    authorId: number | null;
    aclOwnerId: number | null;
    data: Record<string, unknown> | null;
  }>(
    `SELECT r.id, r.title,
            r.start_at AS "startAt", r.due_at AS "dueAt",
            r.author_id AS "authorId",
            pa.owner_id AS "aclOwnerId",
            r.data
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN project_access pa ON pa.project_id = r.id AND pa.account_id = r.account_id
      WHERE r.id = $1 AND r.account_id = $2 AND ot.key = 'project' AND r.deleted_at IS NULL`,
    [projectId, acc],
  )).rows[0];
  if (!head) throw Object.assign(new Error('Проект не найден'), { status: 404 });

  const plannedStartAt = toIsoOrNull(head.startAt) ?? (head.data?.start ? toIsoOrNull(head.data.start) : null);
  const plannedDueAt = toIsoOrNull(head.dueAt) ?? (head.data?.end ? toIsoOrNull(head.data.end) : null);
  const owner = await resolveProjectOwner(db, acc, {
    id: Number(head.id),
    authorId: head.authorId == null ? null : Number(head.authorId),
    aclOwnerId: head.aclOwnerId == null ? null : Number(head.aclOwnerId),
    data: head.data,
  });

  const overdueCutoff = (await overdueBefore()).toISOString();
  const projectTasksWhere = `r.account_id = $1 AND ot.key = 'task' AND r.deleted_at IS NULL
    AND (
      r.project_id = $2
      OR (
        r.project_id IS NULL
        AND EXISTS (
          SELECT 1 FROM record_locations l
            JOIN boards b ON b.id = l.board_id
           WHERE l.record_id = r.id AND b.project_id = $2 AND b.archived_at IS NULL
        )
      )
    )`;

  const [boardsRes, tasksRes, countsRes] = await Promise.all([
    db.query<{
      boardId: number; name: string; kind: string; startsOn: string | null;
      endsOn: string | null; closedAt: Date | null; totalTasks: number; doneTasks: number;
    }>(
      `SELECT b.id AS "boardId", b.name, b.kind,
              to_char(b.starts_on, 'YYYY-MM-DD') AS "startsOn",
              to_char(b.ends_on, 'YYYY-MM-DD') AS "endsOn",
              b.closed_at AS "closedAt",
              COUNT(r.id)::int AS "totalTasks",
              COUNT(r.id) FILTER (WHERE NOT (${RECORD_OPEN_SQL}))::int AS "doneTasks"
         FROM boards b
         LEFT JOIN record_locations l ON l.board_id = b.id
         LEFT JOIN records r ON r.id = l.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE b.account_id = $1 AND b.project_id = $2 AND b.archived_at IS NULL
        GROUP BY b.id ORDER BY b.position, b.id`,
      [acc, projectId],
    ),
    db.query<{ id: number; title: string; dueAt: Date | null; statusKey: string | null; isOpen: boolean }>(
      `SELECT r.id, r.title, r.due_at AS "dueAt", s.key AS "statusKey", (${RECORD_OPEN_SQL}) AS "isOpen"
         FROM records r JOIN object_types ot ON ot.id = r.object_type_id LEFT JOIN statuses s ON s.id = r.status_id
        WHERE ${projectTasksWhere} ORDER BY r.id ASC LIMIT $3`,
      [acc, projectId, SNAPSHOT_TASKS_LIMIT],
    ),
    db.query<{ totalTasks: number; openTasks: number; doneTasks: number; overdueTasks: number }>(
      `WITH proj_tasks AS (
         SELECT r.id, r.due_at, (${RECORD_OPEN_SQL}) AS is_open,
                (r.data ? '_planfix' OR r.data ? '_weeekId') AS imported,
                NOT EXISTS (SELECT 1 FROM record_assignees na WHERE na.record_id = r.id AND na.role = 'assignee') AS unassigned
           FROM records r JOIN object_types ot ON ot.id = r.object_type_id LEFT JOIN statuses s ON s.id = r.status_id
          WHERE ${projectTasksWhere}
       )
       SELECT COUNT(*)::int AS "totalTasks",
              COUNT(*) FILTER (WHERE is_open)::int AS "openTasks",
              COUNT(*) FILTER (WHERE NOT is_open)::int AS "doneTasks",
              COUNT(*) FILTER (WHERE is_open AND due_at < $3 AND NOT (imported AND unassigned))::int AS "overdueTasks"
         FROM proj_tasks`,
      [acc, projectId, overdueCutoff],
    ),
  ]);

  const milestones: SnapshotMilestoneItem[] = boardsRes.rows.map((b) => ({
    boardId: Number(b.boardId),
    name: String(b.name),
    kind: String(b.kind),
    startsOn: toDayString(b.startsOn),
    endsOn: toDayString(b.endsOn),
    closedAt: toIsoOrNull(b.closedAt),
    totalTasks: Number(b.totalTasks ?? 0),
    doneTasks: Number(b.doneTasks ?? 0),
  }));

  const tasks: SnapshotTaskItem[] = tasksRes.rows.map((t) => ({
    id: Number(t.id),
    title: String(t.title ?? ''),
    dueAt: toIsoOrNull(t.dueAt),
    statusKey: t.statusKey ? String(t.statusKey) : null,
    done: t.isOpen !== true,
  }));

  const c = countsRes.rows[0] ?? { totalTasks: 0, openTasks: 0, doneTasks: 0, overdueTasks: 0 };
  const milestoneBoards = milestones.filter(
    (b) => b.kind === 'milestones' || b.kind === 'sprint' || b.startsOn != null || b.endsOn != null,
  );
  const effectiveMilestones = milestoneBoards.length > 0 ? milestoneBoards : milestones;

  const metrics: ProjectCapturedMetrics = {
    totalTasks: Number(c.totalTasks ?? 0),
    openTasks: Number(c.openTasks ?? 0),
    doneTasks: Number(c.doneTasks ?? 0),
    overdueTasks: Number(c.overdueTasks ?? 0),
    milestonesTotal: effectiveMilestones.length,
    milestonesClosed: effectiveMilestones.filter((b) => b.closedAt != null).length,
    activeBoards: milestones.filter((b) => b.closedAt == null).length,
    plannedStartAt,
    plannedDueAt,
  };

  return {
    metrics,
    plan: {
      id: null,
      isLive: true,
      label: 'План сейчас',
      capturedAt: new Date().toISOString(),
      plannedStartAt,
      plannedDueAt,
      ownerId: owner.ownerId,
      ownerName: owner.ownerName,
      milestones,
      tasks,
      taskCount: metrics.totalTasks,
      doneCount: metrics.doneTasks,
    },
  };
}

export async function insertSnapshotInTx(
  c: Db,
  acc: number,
  projectId: number,
  authorId: number | null,
  label: string,
  plan: ProjectPlanState,
  autoBaseline = false,
): Promise<ProjectSnapshotItem> {
  const cleanLabel = label.trim() || 'Снимок плана';
  const row = (await c.query<{ id: number; createdAt: Date }>(
    `INSERT INTO dev_project_snapshots (
       account_id, project_id, author_id, label,
       planned_start_at, planned_due_at, owner_id, owner_name,
       milestones, task_ids, task_count, done_count
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12)
     RETURNING id, created_at AS "createdAt"`,
    [
      acc, projectId, authorId, cleanLabel,
      plan.plannedStartAt, plan.plannedDueAt, plan.ownerId, plan.ownerName,
      JSON.stringify(plan.milestones), JSON.stringify(plan.tasks),
      plan.taskCount, plan.doneCount,
    ],
  )).rows[0]!;

  const snapshotId = Number(row.id);
  await recordProjectHistoryEvent(c, {
    accountId: acc,
    projectId,
    actorId: authorId,
    kind: 'snapshot',
    payload: {
      snapshotId,
      label: cleanLabel,
      autoBaseline,
      plannedDueAt: plan.plannedDueAt,
      taskCount: plan.taskCount,
      doneCount: plan.doneCount,
      milestonesCount: plan.milestones.length,
    },
  });

  const authorRow = authorId != null
    ? (await c.query<{ name: string }>(
        `SELECT ${displayNameSql('u')} AS name FROM users u WHERE u.id = $1 AND u.account_id = $2`,
        [authorId, acc],
      )).rows[0]
    : undefined;

  return {
    id: snapshotId,
    projectId,
    authorId,
    authorName: authorRow?.name ?? null,
    label: cleanLabel,
    plannedStartAt: plan.plannedStartAt,
    plannedDueAt: plan.plannedDueAt,
    ownerId: plan.ownerId,
    ownerName: plan.ownerName,
    milestones: plan.milestones,
    milestonesCount: plan.milestones.length,
    taskCount: plan.taskCount,
    doneCount: plan.doneCount,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

export async function loadSnapshotState(
  acc: number,
  projectId: number,
  snapshotId: number,
): Promise<ProjectPlanState> {
  const row = (await pool.query<{
    id: number; label: string; plannedStartAt: Date | null; plannedDueAt: Date | null;
    ownerId: number | null; ownerName: string | null; milestones: unknown;
    taskIds: unknown; taskCount: number; doneCount: number; createdAt: Date;
  }>(
    `SELECT id, label,
            planned_start_at AS "plannedStartAt", planned_due_at AS "plannedDueAt",
            owner_id AS "ownerId", owner_name AS "ownerName",
            milestones, task_ids AS "taskIds",
            task_count AS "taskCount", done_count AS "doneCount",
            created_at AS "createdAt"
       FROM dev_project_snapshots
      WHERE account_id = $1 AND project_id = $2 AND id = $3`,
    [acc, projectId, snapshotId],
  )).rows[0];
  if (!row) throw Object.assign(new Error('Снимок плана не найден'), { status: 404 });

  return {
    id: Number(row.id),
    isLive: false,
    label: String(row.label),
    capturedAt: new Date(row.createdAt).toISOString(),
    plannedStartAt: toIsoOrNull(row.plannedStartAt),
    plannedDueAt: toIsoOrNull(row.plannedDueAt),
    ownerId: row.ownerId == null ? null : Number(row.ownerId),
    ownerName: row.ownerName ?? null,
    milestones: normalizeSnapshotMilestones(row.milestones),
    tasks: normalizeSnapshotTasks(row.taskIds),
    taskCount: Number(row.taskCount ?? 0),
    doneCount: Number(row.doneCount ?? 0),
  };
}
