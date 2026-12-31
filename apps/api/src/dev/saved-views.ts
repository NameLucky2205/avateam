// Сохранённые виды отбора задач «Разработки» (GitLab #415): личные и общие для проекта,
// с фильтрами, группировкой, сортировкой, общей ссылкой и архивом.
//
// Инвариант доступа: сохранённый вид никогда не расширяет права на задачи. Общий вид
// проекта виден только сотрудникам с доступом к проекту, личный — только владельцу,
// а выборка задач по виду всегда идёт через recordReadScopeSql правами смотрящего.

import {
  normalizeTaskComponent,
  normalizeTaskDiscipline,
  normalizeTaskEnvironment,
  normalizeTaskSeverity,
  TASK_DISCIPLINES,
} from '@avateam/shared';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { TASK_PROJECT_SQL } from '../project-progress.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { escapeLike } from '../sql-like.js';
import { displayNameSql } from '../user-name.js';
import { httpError } from './intake-common.js';
import { assertProjectAccess, canAccessProject, readScopeOf } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { visibleProjectTitles } from './visible-projects.js';

export const DEV_SAVED_VIEW_VISIBILITIES = ['private', 'project'] as const;
export type DevSavedViewVisibility = (typeof DEV_SAVED_VIEW_VISIBILITIES)[number];

export const MAX_VIEW_NAME_LEN = 200;
export const MAX_VIEW_META_LEN = 64;
const MAX_ARRAY_ITEMS = 50;
const MAX_VIEW_TASKS_LIMIT = 200;

export interface DevSavedViewFilters {
  assigneeId?: number | null;
  assigneeIds?: number[];
  blocker?: 'all' | 'blocked' | 'blocking';
  git?: string;
  overdue?: boolean;
  priority?: number | null;
  severity?: string | null;
  component?: string | null;
  environment?: string | null;
  discipline?: string | null;
  tag?: string;
  pick?: string;
  search?: string;
  backlogFilter?: string;
  hasWaitingTickets?: boolean;
  statusKeys?: string[];
  onlyOpen?: boolean;
}

export interface DevSavedView {
  id: number;
  projectId: number | null;
  projectName: string | null;
  ownerId: number;
  ownerName: string | null;
  name: string;
  visibility: DevSavedViewVisibility;
  filters: DevSavedViewFilters;
  groupBy: string | null;
  sortBy: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  canEdit: boolean;
  canShare: boolean;
}

export interface DevSavedViewTask {
  id: number;
  key: string;
  title: string;
  projectId: number | null;
  projectName: string | null;
  statusKey: string | null;
  statusName: string | null;
  closed: boolean;
  severity: string | null;
  component: string | null;
  assigneeNames: string[];
  dueAt: string | null;
  updatedAt: string;
}

export interface CreateDevSavedViewInput {
  projectId?: number | null;
  name: string;
  visibility?: DevSavedViewVisibility;
  filters?: Record<string, unknown>;
  groupBy?: string | null;
  sortBy?: string | null;
}

export interface UpdateDevSavedViewInput {
  projectId?: number | null;
  name?: string;
  visibility?: DevSavedViewVisibility;
  filters?: Record<string, unknown>;
  groupBy?: string | null;
  sortBy?: string | null;
}

interface RawSavedViewRow {
  id: string;
  projectId: string | null;
  ownerId: string;
  ownerName: string | null;
  name: string;
  visibility: DevSavedViewVisibility;
  filters: unknown;
  groupBy: string | null;
  sortBy: string | null;
  archivedAt: Date | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

function assertStaff(viewer: Viewer): void {
  if (viewer.isStaff === false) throw httpError(403, 'Доступно сотрудникам');
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}

function cleanShortString(v: unknown, max = 120): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  return s ? s.slice(0, max) : undefined;
}

function cleanMeta(v: string | null | undefined): string | null {
  if (v == null) return null;
  const s = v.trim();
  return s ? s.slice(0, MAX_VIEW_META_LEN) : null;
}

/** Нормализация и очистка JSONB-фильтров сохранённого вида. */
export function normalizeDevSavedViewFilters(raw: unknown): DevSavedViewFilters {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: DevSavedViewFilters = {};

  if (Array.isArray(obj.assigneeIds)) {
    const ids = [...new Set(obj.assigneeIds.filter(isPositiveInt))].slice(0, MAX_ARRAY_ITEMS);
    if (ids.length) {
      out.assigneeIds = ids;
      out.assigneeId = ids[0]!;
    }
  } else if (isPositiveInt(obj.assigneeId)) {
    out.assigneeId = obj.assigneeId;
    out.assigneeIds = [obj.assigneeId];
  }

  if (obj.blocker === 'blocked' || obj.blocker === 'blocking') {
    out.blocker = obj.blocker;
  }

  const git = cleanShortString(obj.git, 40);
  if (git && git !== 'all') out.git = git;

  if (obj.overdue === true) out.overdue = true;

  if (typeof obj.priority === 'number' && Number.isInteger(obj.priority) && obj.priority >= 1 && obj.priority <= 5) {
    out.priority = obj.priority;
  }

  const severity = normalizeTaskSeverity(obj.severity);
  if (severity) out.severity = severity;

  const component = normalizeTaskComponent(obj.component);
  if (component) out.component = component;

  const environment = normalizeTaskEnvironment(obj.environment);
  if (environment) out.environment = environment;

  const rawDiscipline = typeof obj.discipline === 'string' ? obj.discipline.trim().toLowerCase() : null;
  const discipline = rawDiscipline === 'none' ? 'none' : normalizeTaskDiscipline(obj.discipline);
  if (discipline) out.discipline = discipline;

  const tag = cleanShortString(obj.tag, 100);
  if (tag) out.tag = tag;

  const pick = cleanShortString(obj.pick, 40);
  if (pick && pick !== 'all') out.pick = pick;

  const search = cleanShortString(obj.search, 200);
  if (search) out.search = search;

  const backlogFilter = cleanShortString(obj.backlogFilter, 40);
  if (backlogFilter && backlogFilter !== 'all') out.backlogFilter = backlogFilter;

  if (obj.hasWaitingTickets === true) out.hasWaitingTickets = true;

  if (Array.isArray(obj.statusKeys)) {
    const keys = [...new Set(
      obj.statusKeys
        .filter((k): k is string => typeof k === 'string')
        .map((k) => k.trim().slice(0, 64))
        .filter(Boolean),
    )].slice(0, MAX_ARRAY_ITEMS);
    if (keys.length) out.statusKeys = keys;
  }

  if (obj.onlyOpen === true) out.onlyOpen = true;

  return out;
}

function canEditView(row: { ownerId: number; visibility: DevSavedViewVisibility }, viewer: Viewer): boolean {
  if (row.ownerId === viewer.userId) return true;
  return row.visibility === 'project' && (viewer.role === 'owner' || viewer.role === 'admin');
}

function formatSavedView(
  row: RawSavedViewRow,
  viewer: Viewer,
  projectTitles: ReadonlyMap<number, string>,
): DevSavedView {
  const projectId = row.projectId == null ? null : Number(row.projectId);
  const ownerId = Number(row.ownerId);
  const editable = canEditView({ ownerId, visibility: row.visibility }, viewer);
  return {
    id: Number(row.id),
    projectId,
    projectName: projectId != null ? projectTitles.get(projectId) ?? null : null,
    ownerId,
    ownerName: row.ownerName ?? null,
    name: row.name,
    visibility: row.visibility,
    filters: normalizeDevSavedViewFilters(row.filters),
    groupBy: row.groupBy ?? null,
    sortBy: row.sortBy ?? null,
    archivedAt: row.archivedAt ? new Date(row.archivedAt).toISOString() : null,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
    canEdit: editable,
    canShare: editable && projectId !== null,
  };
}

const VIEW_SELECT = `
  SELECT v.id, v.project_id AS "projectId", v.owner_id AS "ownerId",
         ${displayNameSql('u')} AS "ownerName",
         v.name, v.visibility, v.filters, v.group_by AS "groupBy", v.sort_by AS "sortBy",
         v.archived_at AS "archivedAt", v.created_at AS "createdAt", v.updated_at AS "updatedAt"
    FROM dev_saved_views v
    LEFT JOIN users u ON u.id = v.owner_id AND u.account_id = v.account_id`;

/** Список доступных видов: свои личные + проектные по доступным проектам. */
export async function listDevSavedViews(
  viewer: Viewer,
  opts: { projectId?: number | null; includeArchived?: boolean } = {},
): Promise<{ items: DevSavedView[] }> {
  assertStaff(viewer);
  const acc = await accountId();
  if (opts.projectId != null) {
    await assertProjectAccess(opts.projectId, viewer);
  }

  const params: unknown[] = [acc, viewer.userId];
  const clauses: string[] = [
    'v.account_id = $1',
    `(v.owner_id = $2 OR v.visibility = 'project')`,
  ];
  if (!opts.includeArchived) {
    clauses.push('v.archived_at IS NULL');
  }
  if (opts.projectId != null) {
    const p = `$${params.push(opts.projectId)}`;
    clauses.push(`(v.project_id = ${p} OR (v.project_id IS NULL AND v.owner_id = $2))`);
  }

  const { rows } = await pool.query<RawSavedViewRow>(
    `${VIEW_SELECT}
      WHERE ${clauses.join(' AND ')}
      ORDER BY (v.archived_at IS NOT NULL) ASC, (v.visibility = 'project') ASC, lower(v.name), v.id DESC`,
    params,
  );

  const projectIds = rows.flatMap((r) => (r.projectId != null ? [Number(r.projectId)] : []));
  const visibleTitles = await visibleProjectTitles(viewer, projectIds);

  const visibleRows = rows.filter((r) => {
    const ownerId = Number(r.ownerId);
    const projectId = r.projectId == null ? null : Number(r.projectId);
    if (r.visibility === 'private' && ownerId !== viewer.userId) return false;
    if (projectId != null && !visibleTitles.has(projectId)) return false;
    return true;
  });

  return {
    items: visibleRows.map((row) => formatSavedView(row, viewer, visibleTitles)),
  };
}

async function loadAccessibleViewRow(
  id: number,
  viewer: Viewer,
): Promise<{ row: RawSavedViewRow; projectTitles: Map<number, string> }> {
  assertStaff(viewer);
  const acc = await accountId();
  const row = (await pool.query<RawSavedViewRow>(
    `${VIEW_SELECT}
      WHERE v.account_id = $1 AND v.id = $2`,
    [acc, id],
  )).rows[0];
  if (!row) throw httpError(404, 'Сохранённый вид не найден');

  const ownerId = Number(row.ownerId);
  const projectId = row.projectId == null ? null : Number(row.projectId);
  if (row.visibility === 'private' && ownerId !== viewer.userId) {
    throw httpError(404, 'Сохранённый вид не найден');
  }
  if (projectId != null && !(await canAccessProject(projectId, viewer))) {
    throw httpError(404, 'Сохранённый вид не найден');
  }
  const projectTitles = projectId != null
    ? await visibleProjectTitles(viewer, [projectId])
    : new Map<number, string>();
  return { row, projectTitles };
}

/** Получить сохранённый вид по id (общая ссылка). */
export async function getDevSavedView(id: number, viewer: Viewer): Promise<DevSavedView> {
  const { row, projectTitles } = await loadAccessibleViewRow(id, viewer);
  return formatSavedView(row, viewer, projectTitles);
}

/**
 * Прочитать задачи по сохранённому виду строго правами смотрящего (RBAC).
 * Общая ссылка на вид никогда не раскрывает задачи из закрытых или недоступных проектов.
 */
export async function listDevSavedViewTasks(
  id: number,
  viewer: Viewer,
  opts: { limit?: number } = {},
): Promise<{ view: DevSavedView; items: DevSavedViewTask[]; total: number }> {
  const view = await getDevSavedView(id, viewer);
  const limit = Math.max(1, Math.min(MAX_VIEW_TASKS_LIMIT, Math.trunc(opts.limit ?? 100)));

  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const visibility = await readScopeOf(viewer);
    const params: unknown[] = [acc];
    const scope = recordReadScopeSql(viewer, params, visibility);
    const clauses: string[] = [
      'r.account_id = $1',
      "ot.key = 'task'",
      'r.deleted_at IS NULL',
      'r.delete_requested_at IS NULL',
      NOT_DUPLICATE_SQL,
    ];

    if (view.projectId != null) {
      clauses.push(`${TASK_PROJECT_SQL} = $${params.push(view.projectId)}`);
    }

    const f = view.filters;
    if (f.onlyOpen) {
      clauses.push(RECORD_OPEN_SQL);
    }
    if (f.statusKeys?.length) {
      clauses.push(`s.key = ANY($${params.push(f.statusKeys)}::text[])`);
    }
    if (f.assigneeIds?.length) {
      clauses.push(
        `EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = r.id AND ra.role = 'assignee' AND ra.user_id = ANY($${params.push(f.assigneeIds)}::bigint[]))`,
      );
    }
    if (f.severity) {
      clauses.push(`lower(COALESCE(r.data->>'severity', '')) = lower($${params.push(f.severity)})`);
    }
    if (f.component) {
      const p = `$${params.push(f.component)}`;
      clauses.push(
        `(lower(COALESCE(r.data->>'component', '')) = lower(${p}) OR lower(COALESCE(r.data->>'area', '')) = lower(${p}) OR lower(COALESCE(r.data->>'module', '')) = lower(${p}))`,
      );
    }
    if (f.environment) {
      clauses.push(`lower(COALESCE(r.data->>'environment', '')) = lower($${params.push(f.environment)})`);
    }
    if (f.discipline === 'none') {
      clauses.push(
        `NOT (lower(btrim(COALESCE(r.data->>'discipline', ''))) = ANY($${params.push([...TASK_DISCIPLINES])}::text[]))`,
      );
    } else if (f.discipline) {
      clauses.push(`lower(COALESCE(r.data->>'discipline', '')) = lower($${params.push(f.discipline)})`);
    }
    if (f.overdue) {
      clauses.push(`r.due_at IS NOT NULL AND r.due_at < now() AND ${RECORD_OPEN_SQL}`);
    }
    if (f.search) {
      const term = f.search.trim();
      const seq = /^(?:#|[A-Za-z][A-Za-z0-9]{1,5}-)?(\d{1,15})$/.exec(term)?.[1] ?? null;
      const likeParam = `$${params.push(`%${escapeLike(term)}%`)}`;
      if (seq) {
        const seqParam = `$${params.push(Number(seq))}`;
        clauses.push(`(r.id = ${seqParam} OR r.seq = ${seqParam} OR r.title ILIKE ${likeParam})`);
      } else {
        clauses.push(`r.title ILIKE ${likeParam}`);
      }
    }

    const orderSql = view.sortBy === 'due'
      ? 'r.due_at ASC NULLS LAST, r.id DESC'
      : view.sortBy === 'updated'
        ? 'r.updated_at DESC, r.id DESC'
        : view.sortBy === 'created'
          ? 'r.created_at DESC, r.id DESC'
          : 'r.id DESC';

    const limitParam = `$${params.push(limit)}`;
    const { rows } = await pool.query<{
      id: string;
      title: string;
      projectId: string | null;
      statusKey: string | null;
      statusName: string | null;
      closed: boolean;
      severity: string | null;
      component: string | null;
      assigneeNames: string[] | null;
      dueAt: Date | string | null;
      updatedAt: Date | string;
      total: string;
    }>(
      `SELECT r.id, r.title, ${TASK_PROJECT_SQL} AS "projectId",
              s.key AS "statusKey", s.name AS "statusName", NOT ${RECORD_OPEN_SQL} AS closed,
              NULLIF(btrim(COALESCE(r.data->>'severity', '')), '') AS severity,
              COALESCE(
                NULLIF(btrim(COALESCE(r.data->>'component', '')), ''),
                NULLIF(btrim(COALESCE(r.data->>'area', '')), ''),
                NULLIF(btrim(COALESCE(r.data->>'module', '')), '')
              ) AS component,
              ARRAY(
                SELECT ${displayNameSql('u')}
                  FROM record_assignees ra
                  JOIN users u ON u.id = ra.user_id
                 WHERE ra.record_id = r.id AND ra.role = 'assignee'
                 ORDER BY ra.assigned_seq, ra.user_id
              ) AS "assigneeNames",
              r.due_at AS "dueAt",
              r.updated_at AS "updatedAt",
              count(*) OVER () AS total
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE ${clauses.join(' AND ')} ${scope}
        ORDER BY ${orderSql}
        LIMIT ${limitParam}`,
      params,
    );

    const ids = rows.map((r) => Number(r.id));
    const [keys, titles] = await Promise.all([
      projectKeysOfRecords(ids, acc),
      visibleProjectTitles(viewer, rows.map((r) => (r.projectId == null ? null : Number(r.projectId)))),
    ]);
    const keyOf = taskKeyFormatter(keys);

    return {
      view,
      total: Number(rows[0]?.total ?? 0),
      items: rows.map((r) => {
        const rid = Number(r.id);
        const pid = r.projectId == null ? null : Number(r.projectId);
        return {
          id: rid,
          key: keyOf(rid),
          title: r.title,
          projectId: pid != null && titles.has(pid) ? pid : null,
          projectName: pid != null ? titles.get(pid) ?? null : null,
          statusKey: r.statusKey ?? null,
          statusName: r.statusName ?? null,
          closed: r.closed === true,
          severity: normalizeTaskSeverity(r.severity),
          component: normalizeTaskComponent(r.component),
          assigneeNames: (r.assigneeNames ?? []).filter(Boolean),
          dueAt: r.dueAt ? new Date(r.dueAt).toISOString() : null,
          updatedAt: new Date(r.updatedAt).toISOString(),
        };
      }),
    };
  });
}

/** Создать сохранённый вид. */
export async function createDevSavedView(
  input: CreateDevSavedViewInput,
  viewer: Viewer,
): Promise<DevSavedView> {
  assertStaff(viewer);
  const name = input.name.trim();
  if (!name || name.length > MAX_VIEW_NAME_LEN) {
    throw httpError(400, 'Укажите название вида (до 200 символов)');
  }
  const visibility: DevSavedViewVisibility = input.visibility === 'project' ? 'project' : 'private';
  const projectId = input.projectId ?? null;
  if (visibility === 'project' && projectId == null) {
    throw httpError(400, 'Чтобы открыть вид проекту, укажите проект');
  }
  if (projectId != null) {
    await assertProjectAccess(projectId, viewer);
  }

  const acc = await accountId();
  const filters = normalizeDevSavedViewFilters(input.filters);
  const groupBy = cleanMeta(input.groupBy);
  const sortBy = cleanMeta(input.sortBy);

  const inserted = (await pool.query<{ id: string }>(
    `INSERT INTO dev_saved_views (account_id, project_id, owner_id, name, visibility, filters, group_by, sort_by)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
     RETURNING id`,
    [acc, projectId, viewer.userId, name, visibility, JSON.stringify(filters), groupBy, sortBy],
  )).rows[0]!;

  return getDevSavedView(Number(inserted.id), viewer);
}

/** Обновить / переименовать / изменить фильтры или видимость сохранённого вида. */
export async function updateDevSavedView(
  id: number,
  patch: UpdateDevSavedViewInput,
  viewer: Viewer,
): Promise<DevSavedView> {
  const { row } = await loadAccessibleViewRow(id, viewer);
  const ownerId = Number(row.ownerId);
  if (!canEditView({ ownerId, visibility: row.visibility }, viewer)) {
    throw httpError(403, 'Менять сохранённый вид может его автор или администратор');
  }

  const nextName = patch.name !== undefined ? patch.name.trim() : row.name;
  if (!nextName || nextName.length > MAX_VIEW_NAME_LEN) {
    throw httpError(400, 'Укажите название вида (до 200 символов)');
  }
  const curProjectId = row.projectId == null ? null : Number(row.projectId);
  const nextProjectId = patch.projectId !== undefined ? patch.projectId : curProjectId;
  const nextVisibility: DevSavedViewVisibility = patch.visibility ?? row.visibility;

  if (nextVisibility === 'project' && nextProjectId == null) {
    throw httpError(400, 'Чтобы открыть вид проекту, укажите проект');
  }
  if (nextProjectId != null && nextProjectId !== curProjectId) {
    await assertProjectAccess(nextProjectId, viewer);
  }

  const nextFilters = patch.filters !== undefined
    ? normalizeDevSavedViewFilters(patch.filters)
    : normalizeDevSavedViewFilters(row.filters);
  const nextGroupBy = patch.groupBy !== undefined ? cleanMeta(patch.groupBy) : row.groupBy;
  const nextSortBy = patch.sortBy !== undefined ? cleanMeta(patch.sortBy) : row.sortBy;

  const acc = await accountId();
  await pool.query(
    `UPDATE dev_saved_views
        SET project_id = $3,
            name = $4,
            visibility = $5,
            filters = $6::jsonb,
            group_by = $7,
            sort_by = $8,
            updated_at = now()
      WHERE account_id = $1 AND id = $2`,
    [acc, id, nextProjectId, nextName, nextVisibility, JSON.stringify(nextFilters), nextGroupBy, nextSortBy],
  );

  return getDevSavedView(id, viewer);
}

/** Убрать вид в архив. */
export async function archiveDevSavedView(id: number, viewer: Viewer): Promise<DevSavedView> {
  const { row } = await loadAccessibleViewRow(id, viewer);
  if (!canEditView({ ownerId: Number(row.ownerId), visibility: row.visibility }, viewer)) {
    throw httpError(403, 'Архивировать вид может его автор или администратор');
  }
  const acc = await accountId();
  await pool.query(
    `UPDATE dev_saved_views
        SET archived_at = COALESCE(archived_at, now()), updated_at = now()
      WHERE account_id = $1 AND id = $2`,
    [acc, id],
  );
  return getDevSavedView(id, viewer);
}

/** Вернуть вид из архива. */
export async function unarchiveDevSavedView(id: number, viewer: Viewer): Promise<DevSavedView> {
  const { row } = await loadAccessibleViewRow(id, viewer);
  if (!canEditView({ ownerId: Number(row.ownerId), visibility: row.visibility }, viewer)) {
    throw httpError(403, 'Восстановить вид может его автор или администратор');
  }
  const acc = await accountId();
  await pool.query(
    `UPDATE dev_saved_views
        SET archived_at = NULL, updated_at = now()
      WHERE account_id = $1 AND id = $2`,
    [acc, id],
  );
  return getDevSavedView(id, viewer);
}
