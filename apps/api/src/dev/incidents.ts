// Учёт производственных сбоев: запись, выкладка, причина, урок и время до починки (GitLab #448).
import {
  incidentDurationMinutes,
  type CreateDevIncidentInput,
  type DevIncidentSeverity,
  type DevIncidentStatus,
  type DevIncidentSummary,
  type DevIncidentTaskKind,
  type UpdateDevIncidentInput,
  t as tr,
} from '@avateam/shared';
import { pool, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { assertCanEditFields, can } from '../permissions.js';
import { saveRecordPage } from '../record-page/model.js';
import { assertMayChangeTask, createRecord, recordReadScopeSql, type Viewer } from '../records.js';
import { finishRecordCreation, type CreationRecord } from '../records/creation-hook.js';
import { displayNameSql } from '../user-name.js';
import { assertProjectAccess, readScopeForRecords, readScopeOf } from './project-access.js';
import { projectKeysOfRecords, projectTaskKey } from './project-key.js';

export interface DevIncidentDeployment {
  id: number;
  repoId: number;
  repoName: string;
  environment: string;
  ref: string;
  sha: string;
  status: string;
  deployedAt: string;
}

export interface DevIncidentLinkedTask {
  id: number;
  key: string;
  title: string;
  statusName: string | null;
  statusActive: boolean | null;
}

export interface DevIncidentItem {
  id: number;
  projectId: number;
  projectName: string;
  title: string;
  severity: DevIncidentSeverity;
  status: DevIncidentStatus;
  startedAt: string;
  resolvedAt: string | null;
  durationMinutes: number | null;
  impact: string;
  affected: string;
  rootCause: string;
  lesson: string;
  deploymentId: number | null;
  deployRef: string;
  deployment: DevIncidentDeployment | null;
  fixRecordId: number | null;
  fixTask: DevIncidentLinkedTask | null;
  postmortemRecordId: number | null;
  postmortemTask: DevIncidentLinkedTask | null;
  authorId: number | null;
  authorName: string | null;
  canDelete: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DevIncidentsListResult {
  items: DevIncidentItem[];
  summary: DevIncidentSummary;
  canManage: boolean;
}

interface RawIncidentRow {
  id: number | string;
  projectId: number | string;
  projectName: string | null;
  title: string;
  severity: DevIncidentSeverity;
  status: DevIncidentStatus;
  startedAt: Date | string;
  resolvedAt: Date | string | null;
  impact: string;
  affected: string;
  rootCause: string;
  lesson: string;
  deploymentId: number | string | null;
  deployRef: string;
  fixRecordId: number | string | null;
  postmortemRecordId: number | string | null;
  authorId: number | string | null;
  authorName: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

function assertStaff(viewer: Viewer): void {
  if (viewer.isStaff === false) {
    throw Object.assign(new Error('Раздел сбоев доступен только сотрудникам'), { status: 403 });
  }
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildIncidentTaskHtml(lines: readonly string[]): string {
  return lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('');
}

function assertChronology(startedAt: string, resolvedAt: string | null): void {
  if (!resolvedAt) return;
  if (Date.parse(resolvedAt) < Date.parse(startedAt)) {
    throw Object.assign(new Error('Время починки не может быть раньше начала сбоя'), { status: 400 });
  }
}

function resolveStatusTimestamps(
  status: DevIncidentStatus,
  startedAt: string,
  explicitResolvedAt: string | null | undefined,
  existingResolvedAt: string | null,
): string | null {
  if (status === 'open') return null;
  const candidate = explicitResolvedAt !== undefined
    ? (explicitResolvedAt ? toIso(explicitResolvedAt) : null)
    : existingResolvedAt;
  if (status === 'resolved' && !candidate) {
    const nowMs = Date.now();
    const startMs = Date.parse(startedAt);
    return new Date(Math.max(nowMs, startMs)).toISOString();
  }
  return candidate;
}

/** Fail-closed: выкладка должна принадлежать репозиторию, привязанному именно к этому проекту. */
async function assertDeploymentExists(acc: number, deploymentId: number, projectId: number): Promise<void> {
  const { rows } = await pool.query<{ id: number | string }>(
    `SELECT d.id
       FROM git_deployments d
       JOIN project_repos pr
         ON pr.account_id = d.account_id
        AND pr.repo_id = d.repo_id
        AND pr.project_id = $3
      WHERE d.account_id = $1 AND d.id = $2
      LIMIT 1`,
    [acc, deploymentId, projectId],
  );
  if (!rows.length) {
    throw Object.assign(new Error('Указанная выкладка не найдена среди репозиториев проекта'), { status: 400 });
  }
}

async function assertTaskVisible(acc: number, viewer: Viewer, recordId: number, label: string): Promise<void> {
  const params: unknown[] = [acc, recordId];
  const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, [recordId]));
  const { rows } = await pool.query<{ id: number | string }>(
    `SELECT r.id
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
      WHERE r.account_id = $1 AND r.id = $2 AND r.deleted_at IS NULL ${scope}`,
    params,
  );
  if (!rows.length) {
    throw Object.assign(new Error(tr('{v0} не найдена или недоступна', { v0: label })), { status: 404 });
  }
}

async function enrichIncidents(
  acc: number,
  viewer: Viewer,
  rows: RawIncidentRow[],
  canManageBase: boolean,
): Promise<DevIncidentItem[]> {
  if (!rows.length) return [];

  const depIds = [...new Set(rows.map((r) => (r.deploymentId != null ? Number(r.deploymentId) : null)).filter((n): n is number => n != null))];
  const taskIds = [...new Set(rows.flatMap((r) => [
    r.fixRecordId != null ? Number(r.fixRecordId) : null,
    r.postmortemRecordId != null ? Number(r.postmortemRecordId) : null,
  ]).filter((n): n is number => n != null))];

  const depById = new Map<number, DevIncidentDeployment>();
  if (depIds.length) {
    const depRows = (await pool.query<{
      id: number | string;
      repoId: number | string;
      repoName: string;
      environment: string;
      ref: string;
      sha: string;
      status: string;
      deployedAt: Date | string;
    }>(
      `SELECT d.id,
              d.repo_id AS "repoId",
              COALESCE(NULLIF(btrim(g.title), ''), g.project_path) AS "repoName",
              d.environment,
              d.ref,
              d.sha,
              d.status,
              COALESCE(d.status_changed_at, d.created_at) AS "deployedAt"
         FROM git_deployments d
         JOIN git_repos g ON g.id = d.repo_id AND g.account_id = d.account_id
        WHERE d.account_id = $1 AND d.id = ANY($2::bigint[])`,
      [acc, depIds],
    )).rows;
    for (const d of depRows) {
      depById.set(Number(d.id), {
        id: Number(d.id),
        repoId: Number(d.repoId),
        repoName: d.repoName,
        environment: d.environment,
        ref: d.ref,
        sha: d.sha,
        status: d.status,
        deployedAt: toIso(d.deployedAt),
      });
    }
  }

  const taskById = new Map<number, DevIncidentLinkedTask>();
  if (taskIds.length) {
    const params: unknown[] = [acc, taskIds];
    const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, taskIds));
    const [taskRows, projectKeys] = await Promise.all([
      pool.query<{
        id: number | string;
        title: string | null;
        statusName: string | null;
        statusActive: boolean | null;
      }>(
        `SELECT r.id, r.title, s.name AS "statusName", s.active AS "statusActive"
           FROM records r
           LEFT JOIN statuses s ON s.id = r.status_id
          WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${scope}`,
        params,
      ),
      projectKeysOfRecords(taskIds, acc),
    ]);
    for (const t of taskRows.rows) {
      const id = Number(t.id);
      taskById.set(id, {
        id,
        key: projectTaskKey(id, projectKeys.get(id) ?? null),
        title: t.title?.trim() || `#${id}`,
        statusName: t.statusName ?? null,
        statusActive: t.statusActive ?? null,
      });
    }
  }

  const isAdmin = viewer.role === 'owner' || viewer.role === 'admin';
  return rows.map((row) => {
    const startedAt = toIso(row.startedAt);
    const resolvedAt = row.resolvedAt ? toIso(row.resolvedAt) : null;
    const deploymentId = row.deploymentId != null ? Number(row.deploymentId) : null;
    const rawFixId = row.fixRecordId != null ? Number(row.fixRecordId) : null;
    const rawPmId = row.postmortemRecordId != null ? Number(row.postmortemRecordId) : null;
    const fixTask = rawFixId != null ? (taskById.get(rawFixId) ?? null) : null;
    const postmortemTask = rawPmId != null ? (taskById.get(rawPmId) ?? null) : null;
    const authorId = row.authorId != null ? Number(row.authorId) : null;

    return {
      id: Number(row.id),
      projectId: Number(row.projectId),
      projectName: row.projectName?.trim() || `#${row.projectId}`,
      title: row.title,
      severity: row.severity,
      status: row.status,
      startedAt,
      resolvedAt,
      durationMinutes: row.status === 'resolved' ? incidentDurationMinutes(startedAt, resolvedAt) : null,
      impact: row.impact,
      affected: row.affected,
      rootCause: row.rootCause,
      lesson: row.lesson,
      deploymentId,
      deployRef: row.deployRef,
      deployment: deploymentId != null ? (depById.get(deploymentId) ?? null) : null,
      // Не раскрываем id скрытых от пользователя задач.
      fixRecordId: fixTask ? fixTask.id : null,
      fixTask,
      postmortemRecordId: postmortemTask ? postmortemTask.id : null,
      postmortemTask,
      authorId,
      authorName: row.authorName ?? null,
      canDelete: canManageBase && (isAdmin || authorId === viewer.userId),
      createdAt: toIso(row.createdAt),
      updatedAt: toIso(row.updatedAt),
    };
  });
}

const SELECT_INCIDENT_COLUMNS = `
  i.id,
  i.project_id AS "projectId",
  r.title AS "projectName",
  i.title,
  i.severity,
  i.status,
  i.started_at AS "startedAt",
  i.resolved_at AS "resolvedAt",
  i.impact,
  i.affected,
  i.root_cause AS "rootCause",
  i.lesson,
  i.deployment_id AS "deploymentId",
  i.deploy_ref AS "deployRef",
  i.fix_record_id AS "fixRecordId",
  i.postmortem_record_id AS "postmortemRecordId",
  i.author_id AS "authorId",
  ${displayNameSql('u')} AS "authorName",
  i.created_at AS "createdAt",
  i.updated_at AS "updatedAt"
`;

/** Лёгкий список всех видимых проектов (включая новые без задач) для формы создания сбоя. */
export async function listIncidentProjects(viewer: Viewer): Promise<Array<{ id: number; name: string }>> {
  assertStaff(viewer);
  const acc = await accountId();
  const params: unknown[] = [acc];
  const scope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
  const { rows } = await pool.query<{ id: number | string; name: string | null }>(
    `SELECT r.id, r.title AS name
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'project'
      WHERE r.account_id = $1 AND r.deleted_at IS NULL ${scope}
      ORDER BY r.title ASC NULLS LAST, r.id ASC
      LIMIT 500`,
    params,
  );
  return rows.map((r) => ({ id: Number(r.id), name: r.name?.trim() || `#${r.id}` }));
}

async function computeCanManage(viewer: Viewer, projectId?: number | null): Promise<boolean> {
  const [canCreate, canEdit] = await Promise.all([
    can('task', viewer.role, 'create'),
    can('task', viewer.role, 'edit'),
  ]);
  if (!canCreate || !canEdit) return false;
  if (projectId == null) return true;
  return assertMayChangeTask(projectId, viewer.userId).then(() => true, () => false);
}

/** Список сбоев и полная сводка MTTR (до LIMIT) по видимым пользователю проектам. */
export async function listDevIncidents(
  viewer: Viewer,
  opts: { projectId?: number | null; status?: DevIncidentStatus; days?: number; limit?: number } = {},
): Promise<DevIncidentsListResult> {
  assertStaff(viewer);
  const acc = await accountId();
  if (opts.projectId != null) {
    await assertProjectAccess(opts.projectId, viewer);
  }

  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 100), 1), 300);
  const baseParams: unknown[] = [acc];
  const where: string[] = ['i.account_id = $1'];

  if (opts.projectId != null) {
    baseParams.push(opts.projectId);
    where.push(`i.project_id = $${baseParams.length}`);
  }
  if (opts.status) {
    baseParams.push(opts.status);
    where.push(`i.status = $${baseParams.length}`);
  }
  if (opts.days != null && Number.isFinite(opts.days) && opts.days > 0) {
    const safeDays = Math.min(3650, Math.max(1, Math.trunc(opts.days)));
    baseParams.push(safeDays);
    where.push(`i.started_at >= now() - make_interval(days => $${baseParams.length})`);
  }

  const readScope = await readScopeOf(viewer);
  const projectScope = recordReadScopeSql(viewer, baseParams, readScope);
  const whereSql = `${where.join(' AND ')} ${projectScope}`;

  const listParams = [...baseParams, limit];
  const [listRes, summaryRes, canManage] = await Promise.all([
    pool.query<RawIncidentRow>(
      `SELECT ${SELECT_INCIDENT_COLUMNS}
         FROM dev_incidents i
         JOIN records r ON r.id = i.project_id AND r.account_id = i.account_id AND r.deleted_at IS NULL
         LEFT JOIN users u ON u.id = i.author_id AND u.account_id = i.account_id
        WHERE ${whereSql}
        ORDER BY i.started_at DESC, i.id DESC
        LIMIT $${listParams.length}`,
      listParams,
    ),
    pool.query<{
      total: number | string;
      open: number | string;
      mitigated: number | string;
      resolved: number | string;
      avgMttrMinutes: number | string | null;
      medianMttrMinutes: number | string | null;
    }>(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE i.status = 'open')::int AS open,
              COUNT(*) FILTER (WHERE i.status = 'mitigated')::int AS mitigated,
              COUNT(*) FILTER (WHERE i.status = 'resolved')::int AS resolved,
              ROUND(AVG(EXTRACT(EPOCH FROM (i.resolved_at - i.started_at)) / 60.0)
                FILTER (WHERE i.status = 'resolved' AND i.resolved_at IS NOT NULL AND i.resolved_at >= i.started_at))::int AS "avgMttrMinutes",
              ROUND((PERCENTILE_CONT(0.5) WITHIN GROUP (
                ORDER BY EXTRACT(EPOCH FROM (i.resolved_at - i.started_at)) / 60.0
              ) FILTER (WHERE i.status = 'resolved' AND i.resolved_at IS NOT NULL AND i.resolved_at >= i.started_at))::numeric)::int AS "medianMttrMinutes"
         FROM dev_incidents i
         JOIN records r ON r.id = i.project_id AND r.account_id = i.account_id AND r.deleted_at IS NULL
        WHERE ${whereSql}`,
      baseParams,
    ),
    computeCanManage(viewer, opts.projectId ?? null),
  ]);

  const items = await enrichIncidents(acc, viewer, listRes.rows, canManage);
  const s = summaryRes.rows[0];
  const summary: DevIncidentSummary = {
    total: Number(s?.total ?? 0),
    open: Number(s?.open ?? 0),
    mitigated: Number(s?.mitigated ?? 0),
    resolved: Number(s?.resolved ?? 0),
    avgMttrMinutes: s?.avgMttrMinutes != null ? Number(s.avgMttrMinutes) : null,
    medianMttrMinutes: s?.medianMttrMinutes != null ? Number(s.medianMttrMinutes) : null,
  };

  return { items, summary, canManage };
}

/** Последние выкладки репозиториев проекта — чтобы привязать сбой к конкретному деплою. */
export async function listProjectDeploymentsForIncident(
  projectId: number,
  viewer: Viewer,
  limit = 25,
): Promise<DevIncidentDeployment[]> {
  assertStaff(viewer);
  await assertProjectAccess(projectId, viewer);
  const acc = await accountId();
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 100);

  const { rows } = await pool.query<{
    id: number | string;
    repoId: number | string;
    repoName: string;
    environment: string;
    ref: string;
    sha: string;
    status: string;
    deployedAt: Date | string;
  }>(
    `SELECT d.id,
            d.repo_id AS "repoId",
            COALESCE(NULLIF(btrim(g.title), ''), g.project_path) AS "repoName",
            d.environment,
            d.ref,
            d.sha,
            d.status,
            COALESCE(d.status_changed_at, d.created_at) AS "deployedAt"
       FROM project_repos pr
       JOIN git_repos g ON g.id = pr.repo_id AND g.account_id = pr.account_id
       JOIN git_deployments d ON d.repo_id = pr.repo_id AND d.account_id = pr.account_id
      WHERE pr.account_id = $1 AND pr.project_id = $2
      ORDER BY COALESCE(d.status_changed_at, d.created_at) DESC, d.id DESC
      LIMIT $3`,
    [acc, projectId, safeLimit],
  );

  return rows.map((d) => ({
    id: Number(d.id),
    repoId: Number(d.repoId),
    repoName: d.repoName,
    environment: d.environment,
    ref: d.ref,
    sha: d.sha,
    status: d.status,
    deployedAt: toIso(d.deployedAt),
  }));
}

async function readIncidentRow(acc: number, id: number): Promise<RawIncidentRow | null> {
  const { rows } = await pool.query<RawIncidentRow>(
    `SELECT ${SELECT_INCIDENT_COLUMNS}
       FROM dev_incidents i
       JOIN records r ON r.id = i.project_id AND r.account_id = i.account_id AND r.deleted_at IS NULL
       LEFT JOIN users u ON u.id = i.author_id AND u.account_id = i.account_id
      WHERE i.account_id = $1 AND i.id = $2`,
    [acc, id],
  );
  return rows[0] ?? null;
}

/** Завести запись о сбое на проде (#448). */
export async function createDevIncident(input: CreateDevIncidentInput, viewer: Viewer): Promise<DevIncidentItem> {
  assertStaff(viewer);
  if (!(await can('task', viewer.role, 'create'))) {
    throw Object.assign(new Error('Недостаточно прав для регистрации сбоя'), { status: 403 });
  }
  await assertProjectAccess(input.projectId, viewer);
  await assertMayChangeTask(input.projectId, viewer.userId);
  const acc = await accountId();

  const startedAt = input.startedAt ? toIso(input.startedAt) : new Date().toISOString();
  const resolvedAt = resolveStatusTimestamps(input.status, startedAt, input.resolvedAt, null);
  assertChronology(startedAt, resolvedAt);

  if (input.deploymentId != null) {
    await assertDeploymentExists(acc, input.deploymentId, input.projectId);
  }
  if (input.fixRecordId != null) {
    await assertTaskVisible(acc, viewer, input.fixRecordId, 'Задача исправления');
  }
  if (input.postmortemRecordId != null) {
    await assertTaskVisible(acc, viewer, input.postmortemRecordId, 'Задача разбора');
  }

  const inserted = (await pool.query<{ id: number | string }>(
    `INSERT INTO dev_incidents (
       account_id, project_id, title, severity, status, started_at, resolved_at,
       impact, affected, root_cause, lesson, deployment_id, deploy_ref,
       fix_record_id, postmortem_record_id, author_id
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
     RETURNING id`,
    [
      acc,
      input.projectId,
      input.title,
      input.severity,
      input.status,
      startedAt,
      resolvedAt,
      input.impact,
      input.affected,
      input.rootCause,
      input.lesson,
      input.deploymentId ?? null,
      input.deployRef,
      input.fixRecordId ?? null,
      input.postmortemRecordId ?? null,
      viewer.userId,
    ],
  )).rows[0]!;

  const row = await readIncidentRow(acc, Number(inserted.id));
  if (!row) throw Object.assign(new Error('Сбой не найден после сохранения'), { status: 500 });
  return (await enrichIncidents(acc, viewer, [row], true))[0]!;
}

/** Обновить запись о сбое: закрыть, дописать причину/урок, привязать выкладку или задачи. */
export async function updateDevIncident(
  id: number,
  patch: UpdateDevIncidentInput,
  viewer: Viewer,
): Promise<DevIncidentItem> {
  assertStaff(viewer);
  if (!(await can('task', viewer.role, 'edit'))) {
    throw Object.assign(new Error('Недостаточно прав для редактирования сбоя'), { status: 403 });
  }
  const acc = await accountId();
  const existing = await readIncidentRow(acc, id);
  if (!existing) throw Object.assign(new Error('Сбой не найден'), { status: 404 });

  const projectId = Number(existing.projectId);
  await assertProjectAccess(projectId, viewer);
  await assertMayChangeTask(projectId, viewer.userId);

  const nextStatus = patch.status ?? existing.status;
  const nextStartedAt = patch.startedAt !== undefined ? toIso(patch.startedAt) : toIso(existing.startedAt);
  const existingResolvedAt = existing.resolvedAt ? toIso(existing.resolvedAt) : null;
  const nextResolvedAt = resolveStatusTimestamps(nextStatus, nextStartedAt, patch.resolvedAt, existingResolvedAt);
  assertChronology(nextStartedAt, nextResolvedAt);

  if (patch.deploymentId != null) {
    await assertDeploymentExists(acc, patch.deploymentId, projectId);
  }
  if (patch.fixRecordId != null) {
    await assertTaskVisible(acc, viewer, patch.fixRecordId, 'Задача исправления');
  }
  if (patch.postmortemRecordId != null) {
    await assertTaskVisible(acc, viewer, patch.postmortemRecordId, 'Задача разбора');
  }

  const nextDeploymentId = patch.deploymentId !== undefined
    ? patch.deploymentId
    : (existing.deploymentId != null ? Number(existing.deploymentId) : null);
  const nextFixId = patch.fixRecordId !== undefined
    ? patch.fixRecordId
    : (existing.fixRecordId != null ? Number(existing.fixRecordId) : null);
  const nextPmId = patch.postmortemRecordId !== undefined
    ? patch.postmortemRecordId
    : (existing.postmortemRecordId != null ? Number(existing.postmortemRecordId) : null);

  await pool.query(
    `UPDATE dev_incidents
        SET title = $3,
            severity = $4,
            status = $5,
            started_at = $6,
            resolved_at = $7,
            impact = $8,
            affected = $9,
            root_cause = $10,
            lesson = $11,
            deployment_id = $12,
            deploy_ref = $13,
            fix_record_id = $14,
            postmortem_record_id = $15,
            updated_at = now()
      WHERE account_id = $1 AND id = $2`,
    [
      acc,
      id,
      patch.title ?? existing.title,
      patch.severity ?? existing.severity,
      nextStatus,
      nextStartedAt,
      nextResolvedAt,
      patch.impact ?? existing.impact,
      patch.affected ?? existing.affected,
      patch.rootCause ?? existing.rootCause,
      patch.lesson ?? existing.lesson,
      nextDeploymentId,
      patch.deployRef ?? existing.deployRef,
      nextFixId,
      nextPmId,
    ],
  );

  const updated = await readIncidentRow(acc, id);
  if (!updated) throw Object.assign(new Error('Сбой не найден'), { status: 404 });
  return (await enrichIncidents(acc, viewer, [updated], true))[0]!;
}

class IncidentNotFoundError extends Error {
  constructor() {
    super('INCIDENT_NOT_FOUND');
  }
}

class IncidentTaskAlreadyLinkedError extends Error {
  constructor() {
    super('INCIDENT_TASK_ALREADY_LINKED');
  }
}

async function isLiveTaskRecord(db: Db, acc: number, recordId: number): Promise<boolean> {
  const { rows } = await db.query<{ id: number | string }>(
    `SELECT id
       FROM records
      WHERE account_id = $1 AND id = $2 AND deleted_at IS NULL
      LIMIT 1`,
    [acc, recordId],
  );
  return rows.length > 0;
}

/** Создать связанную задачу исправления или разбора по сбою (#448) и атомарно привязать её. */
export async function spawnDevIncidentTask(
  incidentId: number,
  kind: DevIncidentTaskKind,
  customTitle: string | undefined,
  viewer: Viewer,
): Promise<{ incident: DevIncidentItem; taskId: number }> {
  assertStaff(viewer);
  if (!(await can('task', viewer.role, 'create'))) {
    throw Object.assign(new Error('Недостаточно прав для создания задачи'), { status: 403 });
  }
  const acc = await accountId();
  const existing = await readIncidentRow(acc, incidentId);
  if (!existing) throw Object.assign(new Error('Сбой не найден'), { status: 404 });

  const projectId = Number(existing.projectId);
  await assertProjectAccess(projectId, viewer);
  await assertMayChangeTask(projectId, viewer.userId);

  const duplicateMsg = kind === 'fix'
    ? 'Задача исправления уже привязана к этому сбою'
    : 'Задача разбора уже привязана к этому сбою';
  const alreadyLinked = kind === 'fix' ? existing.fixRecordId : existing.postmortemRecordId;
  if (alreadyLinked != null && (await isLiveTaskRecord(pool, acc, Number(alreadyLinked)))) {
    throw Object.assign(new Error(duplicateMsg), { status: 409 });
  }

  const prefix = kind === 'fix' ? 'Исправление сбоя' : 'Разбор сбоя';
  const title = (customTitle?.trim() || `${prefix}: ${existing.title}`).slice(0, 300);
  const summaryLines = [
    `Сбой #${incidentId} (${existing.severity}): ${existing.title}`,
    existing.affected ? `Кого задело: ${existing.affected}` : '',
    existing.impact ? `Что не работало: ${existing.impact}` : '',
    existing.deployRef ? `Выкладка: ${existing.deployRef}` : '',
    existing.rootCause ? `Причина: ${existing.rootCause}` : '',
    existing.lesson ? `Вывод: ${existing.lesson}` : '',
  ].filter(Boolean);

  const canSetSeverity = await assertCanEditFields('task', viewer.role, ['severity']).then(() => true, () => false);
  const col = kind === 'fix' ? 'fix_record_id' : 'postmortem_record_id';
  const recordInput: CreationRecord = {
    objectTypeKey: 'task',
    title,
    projectId,
    assigneeIds: [],
    data: {
      _dev: true,
      ...(canSetSeverity ? { severity: existing.severity } : {}),
    },
  };
  // Атомарная привязка внутри транзакции создания задачи: блокируем строку сбоя FOR UPDATE и
  // проверяем в новом снимке, жива ли привязанная запись (deleted_at IS NULL). Если прежняя
  // задача удалена мягко или отсутствует — слот свободен; при гонке транзакция откатывается.
  recordInput[finishRecordCreation] = async (client, recId) => {
    const locked = (await client.query<{ linkedId: number | string | null }>(
      `SELECT ${col} AS "linkedId"
         FROM dev_incidents
        WHERE account_id = $1 AND id = $2
        FOR UPDATE`,
      [acc, incidentId],
    )).rows[0];
    if (!locked) {
      throw new IncidentNotFoundError();
    }
    if (locked.linkedId != null && (await isLiveTaskRecord(client, acc, Number(locked.linkedId)))) {
      throw new IncidentTaskAlreadyLinkedError();
    }
    await client.query(
      `UPDATE dev_incidents
          SET ${col} = $3, updated_at = now()
        WHERE account_id = $1 AND id = $2`,
      [acc, incidentId, recId],
    );
  };

  let taskId: number;
  try {
    const created = await createRecord(recordInput, viewer.userId);
    taskId = Number(created.id);
  } catch (err) {
    if (err instanceof IncidentTaskAlreadyLinkedError) {
      throw Object.assign(new Error(duplicateMsg), { status: 409 });
    }
    if (err instanceof IncidentNotFoundError) {
      throw Object.assign(new Error('Сбой не найден'), { status: 404 });
    }
    throw err;
  }

  if (summaryLines.length) {
    await saveRecordPage(taskId, buildIncidentTaskHtml(summaryLines), viewer.userId);
  }

  const refreshed = await readIncidentRow(acc, incidentId);
  if (!refreshed) throw Object.assign(new Error('Сбой не найден'), { status: 404 });
  return {
    incident: (await enrichIncidents(acc, viewer, [refreshed], true))[0]!,
    taskId,
  };
}

/** Удалить ошибочно заведённый сбой (автор, владелец или администратор). */
export async function deleteDevIncident(id: number, viewer: Viewer): Promise<{ ok: true }> {
  assertStaff(viewer);
  const acc = await accountId();
  const existing = await readIncidentRow(acc, id);
  if (!existing) throw Object.assign(new Error('Сбой не найден'), { status: 404 });

  const projectId = Number(existing.projectId);
  await assertProjectAccess(projectId, viewer);
  await assertMayChangeTask(projectId, viewer.userId);

  const isPrivileged = viewer.role === 'owner' || viewer.role === 'admin' || Number(existing.authorId) === viewer.userId;
  if (!isPrivileged) {
    throw Object.assign(new Error('Удалить запись о сбое может автор или администратор'), { status: 403 });
  }

  await pool.query('DELETE FROM dev_incidents WHERE account_id = $1 AND id = $2', [acc, id]);
  return { ok: true };
}
