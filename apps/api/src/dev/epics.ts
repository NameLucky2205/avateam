// Эпики внутри релиза разработки: крупная работа со связью задач из разных проектов,
// запуском по правилам готовности и переносом незавершённой части в следующий релиз (GitLab #414).
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { can } from '../permissions.js';
import { TASK_PROJECT_SQL } from '../project-progress.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { assertMayChangeTask, recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { RELEASE_OPEN_SQL } from './backlog-sql.js';
import { httpError } from './intake-common.js';
import { applyTaskReleaseInTx, markCarried } from './product-release-actions.js';
import { releaseHeads, type ReleaseHead } from './product-releases.js';
import { productsOfProjects } from './products.js';
import { assertProjectAccess, readScopeForRecords } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { visibleProjectTitles } from './visible-projects.js';
import { t as tr } from '@avateam/shared';

export const DEV_EPIC_STATUSES = ['draft', 'active', 'done', 'archived'] as const;
export type DevEpicStatus = (typeof DEV_EPIC_STATUSES)[number];

export const MAX_EPIC_TITLE_LEN = 300;
export const MAX_EPIC_OUTCOME_LEN = 4000;
export const MAX_EPIC_TASKS_BATCH = 200;

export interface DevEpicTask {
  id: number;
  key: string;
  title: string;
  projectId: number | null;
  projectName: string | null;
  statusKey: string | null;
  statusName: string | null;
  closed: boolean;
  sprintName: string | null;
  assigneeName: string | null;
}

export interface DevEpicProjectShare {
  projectId: number | null;
  projectName: string | null;
  total: number;
  done: number;
}

export interface DevEpicItem {
  id: number;
  releaseId: number | null;
  releaseName: string | null;
  releaseVersion: string | null;
  projectId: number | null;
  title: string;
  outcomeDescription: string;
  ownerId: number | null;
  ownerName: string | null;
  status: DevEpicStatus;
  createdBy: number | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
  doneCount: number;
  totalCount: number;
  percent: number;
  projects: DevEpicProjectShare[];
  tasks: DevEpicTask[];
}

export interface CreateDevEpicInput {
  releaseId?: number | null;
  projectId?: number | null;
  title: string;
  outcomeDescription?: string;
  ownerId?: number | null;
  status?: DevEpicStatus;
  recordIds?: number[];
}

export interface UpdateDevEpicInput {
  releaseId?: number | null;
  projectId?: number | null;
  title?: string;
  outcomeDescription?: string;
  ownerId?: number | null;
  status?: DevEpicStatus;
}

export interface CarryOverEpicResult {
  epic: DevEpicItem;
  fromReleaseId: number | null;
  targetReleaseId: number;
  movedTaskIds: number[];
  keptClosedTaskIds: number[];
}

interface RawEpicRow {
  id: string;
  releaseId: string | null;
  releaseProductId?: string | null;
  projectId: string | null;
  title: string;
  outcomeDescription: string;
  ownerId: string | null;
  ownerName: string | null;
  status: DevEpicStatus;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

function assertStaff(viewer: Viewer): void {
  if (viewer.isStaff === false) throw httpError(403, 'Раздел эпиков доступен только сотрудникам');
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

export function epicCompletionPercent(done: number, total: number): number {
  return total > 0 ? Math.floor((100 * done) / total) : 0;
}

/** Проверка правила запуска эпика: обязательны привязанный релиз и непустой ожидаемый результат. */
export function assertEpicLaunchable(releaseId: number | null | undefined, outcomeDescription: string): void {
  const missing: string[] = [];
  if (releaseId == null) missing.push('релиз');
  if (!outcomeDescription.trim()) missing.push('ожидаемый результат');
  if (missing.length) {
    throw httpError(400, tr('Чтобы запустить эпик, заполните: {v0}', { v0: missing.join(' и ') }));
  }
}

async function assertStaffUserExists(acc: number, userId: number, db: Db = pool): Promise<void> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM users WHERE account_id = $1 AND id = $2 AND status = 'active' AND is_staff IS NOT FALSE LIMIT 1`,
    [acc, userId],
  );
  if (!rows.length) throw httpError(400, 'Ответственный не найден среди активных сотрудников');
}

async function requireVisibleRelease(viewer: Viewer, releaseId: number, opts: { mustBeOpen?: boolean } = {}): Promise<ReleaseHead> {
  const head = (await releaseHeads(viewer, { releaseIds: [releaseId] }))[0];
  if (!head) throw httpError(404, 'Релиз не найден');
  if (opts.mustBeOpen && head.closedAt !== null) {
    throw httpError(409, 'Релиз уже закрыт');
  }
  return head;
}

const SELECT_EPIC_SQL = `
  SELECT e.id,
         e.release_id AS "releaseId",
         eb.project_id AS "releaseProductId",
         e.project_id AS "projectId",
         e.title,
         e.outcome_description AS "outcomeDescription",
         e.owner_id AS "ownerId",
         ${displayNameSql('ou')} AS "ownerName",
         e.status,
         e.created_by AS "createdBy",
         ${displayNameSql('cu')} AS "createdByName",
         e.created_at AS "createdAt",
         e.updated_at AS "updatedAt"
    FROM dev_epics e
    LEFT JOIN dev_releases erel ON erel.id = e.release_id AND erel.account_id = e.account_id
    LEFT JOIN boards eb ON eb.id = erel.board_id AND eb.account_id = erel.account_id
    LEFT JOIN users ou ON ou.id = e.owner_id AND ou.account_id = e.account_id
    LEFT JOIN users cu ON cu.id = e.created_by AND cu.account_id = e.account_id
`;

async function readRawEpic(acc: number, epicId: number, db: Db = pool): Promise<RawEpicRow | null> {
  const { rows } = await db.query<RawEpicRow>(
    `${SELECT_EPIC_SQL} WHERE e.account_id = $1 AND e.id = $2`,
    [acc, epicId],
  );
  return rows[0] ?? null;
}

async function assertEpicVisible(viewer: Viewer, row: RawEpicRow): Promise<ReleaseHead | null> {
  if (row.releaseId != null) {
    const head = (await releaseHeads(viewer, { releaseIds: [Number(row.releaseId)] }))[0];
    if (head) return head;
  }
  if (row.projectId != null) {
    const titles = await visibleProjectTitles(viewer, [Number(row.projectId)]);
    if (titles.has(Number(row.projectId))) return null;
  }
  if (row.releaseId == null && row.projectId == null) {
    return null;
  }
  throw httpError(404, 'Эпик не найден');
}

/**
 * Проверить право записи на затронутые проекты/продукты: наблюдатель (auditor) и
 * пользователь без прав редактирования проекта получают 403 (как в сбоях и поставках).
 */
async function assertProjectsWritable(
  projectIds: ReadonlyArray<number | null | undefined>,
  viewer: Viewer,
): Promise<void> {
  const unique = [...new Set(projectIds.filter((id): id is number => id != null))];
  for (const projectId of unique) {
    await assertProjectAccess(projectId, viewer);
    await assertMayChangeTask(projectId, viewer.userId);
  }
}

async function assertEpicWritable(
  viewer: Viewer,
  row: RawEpicRow,
  extraProjectIds: ReadonlyArray<number | null | undefined> = [],
): Promise<ReleaseHead | null> {
  const existingReleaseHead = await assertEpicVisible(viewer, row);
  const existingProjectId = row.projectId != null ? Number(row.projectId) : null;
  const existingReleaseProductId = row.releaseProductId != null
    ? Number(row.releaseProductId)
    : (existingReleaseHead?.productId ?? null);
  await assertProjectsWritable([existingProjectId, existingReleaseProductId, ...extraProjectIds], viewer);
  return existingReleaseHead;
}

async function enrichEpics(acc: number, viewer: Viewer, rows: readonly RawEpicRow[]): Promise<DevEpicItem[]> {
  if (!rows.length) return [];

  const epicIds = rows.map((r) => Number(r.id));
  const releaseIds = [...new Set(rows.flatMap((r) => (r.releaseId ? [Number(r.releaseId)] : [])))];

  const [heads, linksRes] = await Promise.all([
    releaseIds.length ? releaseHeads(viewer, { releaseIds }) : Promise.resolve([]),
    pool.query<{ epicId: string; recordId: string }>(
      `SELECT epic_id AS "epicId", record_id AS "recordId"
         FROM dev_epic_tasks
        WHERE account_id = $1 AND epic_id = ANY($2::bigint[])
        ORDER BY added_at ASC, record_id ASC`,
      [acc, epicIds],
    ),
  ]);

  const releaseById = new Map(heads.map((h) => [h.id, h]));
  const allRecordIds = [...new Set(linksRes.rows.map((l) => Number(l.recordId)))];

  const taskById = new Map<number, DevEpicTask>();
  if (allRecordIds.length) {
    const params: unknown[] = [acc, allRecordIds];
    const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, allRecordIds));
    const [taskRes, keys] = await Promise.all([
      pool.query<{
        id: string;
        title: string;
        projectId: string | null;
        statusKey: string | null;
        statusName: string | null;
        closed: boolean;
        sprintName: string | null;
        sprintProjectId: string | null;
        assigneeName: string | null;
      }>(
        `SELECT r.id,
                r.title,
                ${TASK_PROJECT_SQL} AS "projectId",
                s.key AS "statusKey",
                s.name AS "statusName",
                NOT ${RECORD_OPEN_SQL} AS closed,
                sprint.name AS "sprintName",
                sprint.project_id AS "sprintProjectId",
                who.name AS "assigneeName"
           FROM records r
           JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
           LEFT JOIN statuses s ON s.id = r.status_id
           LEFT JOIN LATERAL (
             SELECT ${displayNameSql('u')} AS name
               FROM record_assignees a
               JOIN users u ON u.id = a.user_id
              WHERE a.record_id = r.id AND a.role = 'assignee'
              ORDER BY a.user_id LIMIT 1
           ) who ON TRUE
           LEFT JOIN LATERAL (
             SELECT sp.name, b.project_id
               FROM dev_sprint_records sr
               JOIN dev_board_sprints sp ON sp.id = sr.sprint_id
               JOIN boards b ON b.id = sp.board_id AND b.archived_at IS NULL
              WHERE sr.record_id = r.id
              ORDER BY (sp.state = 'active') DESC, sp.id DESC LIMIT 1
           ) sprint ON TRUE
          WHERE r.account_id = $1
            AND r.id = ANY($2::bigint[])
            AND r.deleted_at IS NULL
            AND ${NOT_DUPLICATE_SQL}
            ${scope}`,
        params,
      ),
      projectKeysOfRecords(allRecordIds, acc),
    ]);

    const projIds = taskRes.rows.flatMap((t) => [
      t.projectId ? Number(t.projectId) : null,
      t.sprintProjectId ? Number(t.sprintProjectId) : null,
    ]);
    const titles = await visibleProjectTitles(viewer, projIds);
    const keyOf = taskKeyFormatter(keys);

    for (const t of taskRes.rows) {
      const id = Number(t.id);
      const pid = t.projectId != null && titles.has(Number(t.projectId)) ? Number(t.projectId) : null;
      const sprintPid = t.sprintProjectId != null ? Number(t.sprintProjectId) : null;
      taskById.set(id, {
        id,
        key: keyOf(id),
        title: t.title,
        projectId: pid,
        projectName: pid != null ? titles.get(pid) ?? null : null,
        statusKey: t.statusKey,
        statusName: t.statusName,
        closed: t.closed,
        sprintName: sprintPid == null || titles.has(sprintPid) ? t.sprintName : null,
        assigneeName: t.assigneeName ?? null,
      });
    }
  }

  const tasksByEpic = new Map<number, DevEpicTask[]>();
  for (const link of linksRes.rows) {
    const eid = Number(link.epicId);
    const task = taskById.get(Number(link.recordId));
    if (!task) continue;
    const list = tasksByEpic.get(eid) ?? [];
    list.push(task);
    tasksByEpic.set(eid, list);
  }

  return rows.map((r) => {
    const id = Number(r.id);
    const relId = r.releaseId != null ? Number(r.releaseId) : null;
    const rel = relId != null ? releaseById.get(relId) ?? null : null;
    const tasks = tasksByEpic.get(id) ?? [];
    const doneCount = tasks.filter((t) => t.closed).length;
    const totalCount = tasks.length;

    const projectShares = new Map<number | null, DevEpicProjectShare>();
    for (const t of tasks) {
      const share = projectShares.get(t.projectId) ?? {
        projectId: t.projectId,
        projectName: t.projectName,
        total: 0,
        done: 0,
      };
      share.total += 1;
      if (t.closed) share.done += 1;
      projectShares.set(t.projectId, share);
    }

    return {
      id,
      releaseId: rel ? rel.id : relId,
      releaseName: rel?.name ?? null,
      releaseVersion: rel?.version ?? null,
      projectId: r.projectId != null ? Number(r.projectId) : null,
      title: r.title,
      outcomeDescription: r.outcomeDescription,
      ownerId: r.ownerId != null ? Number(r.ownerId) : null,
      ownerName: r.ownerName ?? null,
      status: r.status,
      createdBy: r.createdBy != null ? Number(r.createdBy) : null,
      createdByName: r.createdByName ?? null,
      createdAt: toIso(r.createdAt),
      updatedAt: toIso(r.updatedAt),
      doneCount,
      totalCount,
      percent: epicCompletionPercent(doneCount, totalCount),
      projects: [...projectShares.values()].sort((a, b) =>
        Number(a.projectId === null) - Number(b.projectId === null)
        || (a.projectName ?? '').localeCompare(b.projectName ?? '', 'ru'),
      ),
      tasks,
    };
  });
}

async function assertTasksVisibleForLink(acc: number, viewer: Viewer, recordIds: readonly number[], db: Db = pool): Promise<number[]> {
  const unique = [...new Set(recordIds)];
  if (!unique.length) return [];
  if (unique.length > MAX_EPIC_TASKS_BATCH) {
    throw httpError(400, tr('За раз можно привязать не более {v0} задач', { v0: MAX_EPIC_TASKS_BATCH }));
  }
  const params: unknown[] = [acc, unique];
  const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, unique));
  const { rows } = await db.query<{ id: string }>(
    `SELECT r.id
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
      WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${scope}`,
    params,
  );
  if (rows.length !== unique.length) {
    throw httpError(404, 'Одна или несколько задач не найдены или недоступны');
  }
  return unique;
}

/** Список эпиков по релизу и/или проекту. */
export async function listDevEpics(
  viewer: Viewer,
  opts: { releaseId?: number; projectId?: number; status?: DevEpicStatus } = {},
): Promise<{ items: DevEpicItem[]; canManage: boolean }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    let canManage = (await can('task', viewer.role, 'edit')) && (await can('task', viewer.role, 'create'));
    const manageProjectIds: number[] = [];

    const where: string[] = ['e.account_id = $1'];
    const params: unknown[] = [acc];

    if (opts.releaseId != null) {
      const relHead = await requireVisibleRelease(viewer, opts.releaseId);
      manageProjectIds.push(relHead.productId);
      params.push(opts.releaseId);
      where.push(`e.release_id = $${params.length}`);
    }

    if (opts.projectId != null) {
      await assertProjectAccess(opts.projectId, viewer);
      manageProjectIds.push(opts.projectId);
      const prodMap = await productsOfProjects([opts.projectId]);
      const productId = prodMap.get(opts.projectId) ?? opts.projectId;
      const visibleReleases = await releaseHeads(viewer, { productIds: [productId] });
      const relIds = visibleReleases.map((h) => h.id);
      params.push(opts.projectId);
      const pIdx = params.length;
      if (relIds.length) {
        params.push(relIds);
        const rIdx = params.length;
        where.push(`(e.project_id = $${pIdx} OR e.release_id = ANY($${rIdx}::bigint[]) OR EXISTS (
          SELECT 1 FROM dev_epic_tasks et
          JOIN records r ON r.id = et.record_id AND r.account_id = et.account_id AND r.deleted_at IS NULL
          WHERE et.account_id = e.account_id AND et.epic_id = e.id AND ${TASK_PROJECT_SQL} = $${pIdx}
        ))`);
      } else {
        where.push(`(e.project_id = $${pIdx} OR EXISTS (
          SELECT 1 FROM dev_epic_tasks et
          JOIN records r ON r.id = et.record_id AND r.account_id = et.account_id AND r.deleted_at IS NULL
          WHERE et.account_id = e.account_id AND et.epic_id = e.id AND ${TASK_PROJECT_SQL} = $${pIdx}
        ))`);
      }
    }

    if (opts.releaseId == null && opts.projectId == null) {
      // Без фильтра отдаём только эпики видимых человеку релизов или проектов.
      const allRelIds = (await releaseHeads(viewer, 'all')).map((h) => h.id);
      params.push(allRelIds);
      const rIdx = params.length;
      where.push(`(e.release_id = ANY($${rIdx}::bigint[]) OR e.release_id IS NULL)`);
    }

    if (opts.status) {
      params.push(opts.status);
      where.push(`e.status = $${params.length}`);
    }

    const { rows } = await pool.query<RawEpicRow>(
      `${SELECT_EPIC_SQL}
        WHERE ${where.join(' AND ')}
        ORDER BY CASE e.status WHEN 'active' THEN 0 WHEN 'draft' THEN 1 WHEN 'done' THEN 2 ELSE 3 END,
                 e.updated_at DESC, e.id DESC
        LIMIT 200`,
      params,
    );

    // Дополнительно отфильтруем эпики без релиза по видимости их проекта.
    const projectIdsToCheck = rows.flatMap((r) => (r.releaseId == null && r.projectId != null ? [Number(r.projectId)] : []));
    const visibleProjects = projectIdsToCheck.length
      ? await visibleProjectTitles(viewer, projectIdsToCheck)
      : new Map<number, string>();
    const visibleRows = rows.filter((r) =>
      r.releaseId != null || r.projectId == null || visibleProjects.has(Number(r.projectId)),
    );

    if (canManage && manageProjectIds.length) {
      for (const pid of new Set(manageProjectIds)) {
        const ok = await assertMayChangeTask(pid, viewer.userId).then(() => true, () => false);
        if (!ok) {
          canManage = false;
          break;
        }
      }
    }

    const items = await enrichEpics(acc, viewer, visibleRows);
    return { items, canManage };
  });
}

/** Прочитать один эпик со связанными задачами, прогрессом и проектами. */
export async function getDevEpic(epicId: number, viewer: Viewer): Promise<DevEpicItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const row = await readRawEpic(acc, epicId);
    if (!row) throw httpError(404, 'Эпик не найден');
    await assertEpicVisible(viewer, row);
    return (await enrichEpics(acc, viewer, [row]))[0]!;
  });
}

/** Создать эпик. Если сразу создаётся со статусом active, проверяются правила запуска. */
export async function createDevEpic(input: CreateDevEpicInput, viewer: Viewer): Promise<DevEpicItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'create'))) {
      throw httpError(403, 'Недостаточно прав для создания эпика');
    }
    const acc = await accountId();
    const title = input.title.trim();
    if (!title) throw httpError(400, 'Укажите название эпика');
    const outcomeDescription = (input.outcomeDescription ?? '').trim().slice(0, MAX_EPIC_OUTCOME_LEN);
    const status: DevEpicStatus = input.status ?? 'draft';

    const releaseId = input.releaseId ?? null;
    let projectId = input.projectId ?? null;
    let releaseHead: ReleaseHead | null = null;
    if (releaseId != null) {
      releaseHead = await requireVisibleRelease(viewer, releaseId, { mustBeOpen: true });
      if (projectId == null) projectId = releaseHead.productId;
    }
    await assertProjectsWritable([projectId, releaseHead?.productId], viewer);
    if (input.ownerId != null) {
      await assertStaffUserExists(acc, input.ownerId);
    }
    if (status === 'active') {
      assertEpicLaunchable(releaseId, outcomeDescription);
    }

    const recordIds = input.recordIds?.length
      ? await assertTasksVisibleForLink(acc, viewer, input.recordIds)
      : [];

    const createdId = await tx(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO dev_epics (
           account_id, release_id, project_id, title, outcome_description, owner_id, status, created_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id`,
        [
          acc,
          releaseId,
          projectId,
          title.slice(0, MAX_EPIC_TITLE_LEN),
          outcomeDescription,
          input.ownerId ?? null,
          status,
          viewer.userId,
        ],
      );
      const id = Number(rows[0]!.id);
      if (recordIds.length) {
        await c.query(
          `INSERT INTO dev_epic_tasks (account_id, epic_id, record_id)
           SELECT $1, $2, x FROM unnest($3::bigint[]) x
           ON CONFLICT (epic_id, record_id) DO NOTHING`,
          [acc, id, recordIds],
        );
      }
      return id;
    });

    const row = await readRawEpic(acc, createdId);
    if (!row) throw httpError(500, 'Эпик не найден после создания');
    return (await enrichEpics(acc, viewer, [row]))[0]!;
  });
}

/** Обновить эпик. При переводе в active (или сохранении active) проверяются правила запуска. */
export async function updateDevEpic(epicId: number, input: UpdateDevEpicInput, viewer: Viewer): Promise<DevEpicItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав для изменения эпика');
    }
    const acc = await accountId();
    const existing = await readRawEpic(acc, epicId);
    if (!existing) throw httpError(404, 'Эпик не найден');
    await assertEpicWritable(viewer, existing);

    const nextTitle = input.title !== undefined ? input.title.trim() : existing.title;
    if (!nextTitle) throw httpError(400, 'Название эпика не может быть пустым');

    const nextOutcome = input.outcomeDescription !== undefined
      ? input.outcomeDescription.trim().slice(0, MAX_EPIC_OUTCOME_LEN)
      : existing.outcomeDescription;
    const nextReleaseId = input.releaseId !== undefined
      ? input.releaseId
      : (existing.releaseId != null ? Number(existing.releaseId) : null);
    const nextProjectId = input.projectId !== undefined
      ? input.projectId
      : (existing.projectId != null ? Number(existing.projectId) : null);
    const nextOwnerId = input.ownerId !== undefined
      ? input.ownerId
      : (existing.ownerId != null ? Number(existing.ownerId) : null);
    const nextStatus = input.status ?? existing.status;

    const targetReleaseHead = input.releaseId != null
      ? await requireVisibleRelease(viewer, input.releaseId, { mustBeOpen: true })
      : null;
    await assertProjectsWritable([input.projectId, targetReleaseHead?.productId], viewer);
    if (input.ownerId != null) {
      await assertStaffUserExists(acc, input.ownerId);
    }
    if (nextStatus === 'active') {
      assertEpicLaunchable(nextReleaseId, nextOutcome);
    }

    await pool.query(
      `UPDATE dev_epics
          SET release_id = $3,
              project_id = $4,
              title = $5,
              outcome_description = $6,
              owner_id = $7,
              status = $8,
              updated_at = now()
        WHERE account_id = $1 AND id = $2`,
      [acc, epicId, nextReleaseId, nextProjectId, nextTitle.slice(0, MAX_EPIC_TITLE_LEN), nextOutcome, nextOwnerId, nextStatus],
    );

    const updated = await readRawEpic(acc, epicId);
    if (!updated) throw httpError(404, 'Эпик не найден');
    return (await enrichEpics(acc, viewer, [updated]))[0]!;
  });
}

/**
 * Запустить эпик (перевести в status='active').
 * Жёсткое правило: без привязанного релиза И непустого описания ожидаемого результата → HTTP 400.
 * Открытые задачи эпика включаются в релиз по тем же правилам прав и конфликтов, что и setTaskRelease.
 */
export async function launchDevEpic(epicId: number, viewer: Viewer): Promise<DevEpicItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав для запуска эпика');
    }
    const acc = await accountId();
    const existing = await readRawEpic(acc, epicId);
    if (!existing) throw httpError(404, 'Эпик не найден');
    await assertEpicWritable(viewer, existing);

    const releaseId = existing.releaseId != null ? Number(existing.releaseId) : null;
    assertEpicLaunchable(releaseId, existing.outcomeDescription);
    const target = await requireVisibleRelease(viewer, releaseId!, { mustBeOpen: true });

    await tx(async (c) => {
      const openBoard = await c.query(
        `SELECT 1 FROM boards b WHERE b.id = $1 AND b.account_id = $2 AND ${RELEASE_OPEN_SQL} FOR SHARE`,
        [target.boardId, acc],
      );
      if (!openBoard.rowCount) throw httpError(409, 'Релиз уже закрыт');

      const locked = (await c.query<{ id: string }>(
        `SELECT id FROM dev_epics WHERE account_id = $1 AND id = $2 FOR UPDATE`,
        [acc, epicId],
      )).rows[0];
      if (!locked) throw httpError(404, 'Эпик не найден');

      // При запуске добавляем связанные открытые задачи в состав релиза по правилам setTaskRelease.
      const { rows: openTasks } = await c.query<{ recordId: string }>(
        `SELECT et.record_id AS "recordId"
           FROM dev_epic_tasks et
           JOIN records r ON r.id = et.record_id AND r.account_id = et.account_id AND r.deleted_at IS NULL
           LEFT JOIN statuses s ON s.id = r.status_id
          WHERE et.account_id = $1 AND et.epic_id = $2 AND ${RECORD_OPEN_SQL}
          ORDER BY et.record_id`,
        [acc, epicId],
      );
      const openIds = openTasks.map((t) => Number(t.recordId));
      if (openIds.length) {
        await applyTaskReleaseInTx(c, acc, openIds, target, viewer, { boardLocked: true });
      }
      await c.query(
        `UPDATE dev_epics SET status = 'active', updated_at = now() WHERE account_id = $1 AND id = $2`,
        [acc, epicId],
      );
    });

    const updated = await readRawEpic(acc, epicId);
    if (!updated) throw httpError(404, 'Эпик не найден');
    return (await enrichEpics(acc, viewer, [updated]))[0]!;
  });
}

/** Привязать задачи к эпику. Задачи остаются в своих проектах и спринтах. */
export async function linkEpicTasks(epicId: number, recordIds: readonly number[], viewer: Viewer): Promise<DevEpicItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав для привязки задач к эпику');
    }
    const acc = await accountId();
    const existing = await readRawEpic(acc, epicId);
    if (!existing) throw httpError(404, 'Эпик не найден');
    await assertEpicWritable(viewer, existing);

    const validIds = await assertTasksVisibleForLink(acc, viewer, recordIds);
    if (validIds.length) {
      await tx(async (c) => {
        await c.query(
          `INSERT INTO dev_epic_tasks (account_id, epic_id, record_id)
           SELECT $1, $2, x FROM unnest($3::bigint[]) x
           ON CONFLICT (epic_id, record_id) DO NOTHING`,
          [acc, epicId, validIds],
        );
        await c.query('UPDATE dev_epics SET updated_at = now() WHERE account_id = $1 AND id = $2', [acc, epicId]);
      });
    }
    const updated = await readRawEpic(acc, epicId);
    if (!updated) throw httpError(404, 'Эпик не найден');
    return (await enrichEpics(acc, viewer, [updated]))[0]!;
  });
}

/** Отвязать задачу от эпика (сама задача и её спринт/проект не меняются). */
export async function unlinkEpicTask(epicId: number, recordId: number, viewer: Viewer): Promise<DevEpicItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав для отвязки задачи от эпика');
    }
    const acc = await accountId();
    const existing = await readRawEpic(acc, epicId);
    if (!existing) throw httpError(404, 'Эпик не найден');
    await assertEpicWritable(viewer, existing);

    await pool.query(
      'DELETE FROM dev_epic_tasks WHERE account_id = $1 AND epic_id = $2 AND record_id = $3',
      [acc, epicId, recordId],
    );
    await pool.query('UPDATE dev_epics SET updated_at = now() WHERE account_id = $1 AND id = $2', [acc, epicId]);

    const updated = await readRawEpic(acc, epicId);
    if (!updated) throw httpError(404, 'Эпик не найден');
    return (await enrichEpics(acc, viewer, [updated]))[0]!;
  });
}

/** Добавить эпик целиком в релиз (привязывает сам эпик и его открытые задачи по правилам setTaskRelease). */
export async function addEpicToRelease(epicId: number, releaseId: number, viewer: Viewer): Promise<DevEpicItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав для добавления эпика в релиз');
    }
    const acc = await accountId();
    const existing = await readRawEpic(acc, epicId);
    if (!existing) throw httpError(404, 'Эпик не найден');
    await assertEpicWritable(viewer, existing);
    const target = await requireVisibleRelease(viewer, releaseId, { mustBeOpen: true });
    await assertProjectsWritable([target.productId], viewer);

    await tx(async (c) => {
      const openBoard = await c.query(
        `SELECT 1 FROM boards b WHERE b.id = $1 AND b.account_id = $2 AND ${RELEASE_OPEN_SQL} FOR SHARE`,
        [target.boardId, acc],
      );
      if (!openBoard.rowCount) throw httpError(409, 'Релиз уже закрыт');

      const locked = (await c.query<{ id: string }>(
        `SELECT id FROM dev_epics WHERE account_id = $1 AND id = $2 FOR UPDATE`,
        [acc, epicId],
      )).rows[0];
      if (!locked) throw httpError(404, 'Эпик не найден');

      const { rows: openTasks } = await c.query<{ recordId: string }>(
        `SELECT et.record_id AS "recordId"
           FROM dev_epic_tasks et
           JOIN records r ON r.id = et.record_id AND r.account_id = et.account_id AND r.deleted_at IS NULL
           LEFT JOIN statuses s ON s.id = r.status_id
          WHERE et.account_id = $1 AND et.epic_id = $2 AND ${RECORD_OPEN_SQL}
          ORDER BY et.record_id`,
        [acc, epicId],
      );
      const openIds = openTasks.map((t) => Number(t.recordId));
      if (openIds.length) {
        await applyTaskReleaseInTx(c, acc, openIds, target, viewer, { boardLocked: true });
      }
      await c.query(
        `UPDATE dev_epics SET release_id = $3, updated_at = now() WHERE account_id = $1 AND id = $2`,
        [acc, epicId, releaseId],
      );
    });

    const updated = await readRawEpic(acc, epicId);
    if (!updated) throw httpError(404, 'Эпик не найден');
    return (await enrichEpics(acc, viewer, [updated]))[0]!;
  });
}

/**
 * Перенести незавершённый эпик в следующий релиз:
 * сам эпик и ТОЛЬКО открытые задачи переезжают в targetReleaseId по правилам setTaskRelease,
 * а закрытые задачи остаются в прежнем релизе!
 */
export async function carryOverEpic(
  epicId: number,
  targetReleaseId: number,
  viewer: Viewer,
): Promise<CarryOverEpicResult> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав для переноса эпика');
    }
    const acc = await accountId();
    const existing = await readRawEpic(acc, epicId);
    if (!existing) throw httpError(404, 'Эпик не найден');
    await assertEpicWritable(viewer, existing);

    const fromReleaseId = existing.releaseId != null ? Number(existing.releaseId) : null;
    if (fromReleaseId === targetReleaseId) {
      throw httpError(400, 'Эпик уже находится в выбранном релизе');
    }
    const target = await requireVisibleRelease(viewer, targetReleaseId, { mustBeOpen: true });
    await assertProjectsWritable([target.productId], viewer);

    const { movedTaskIds, keptClosedTaskIds } = await tx(async (c) => {
      const openBoard = await c.query(
        `SELECT 1 FROM boards b WHERE b.id = $1 AND b.account_id = $2 AND ${RELEASE_OPEN_SQL} FOR SHARE`,
        [target.boardId, acc],
      );
      if (!openBoard.rowCount) throw httpError(409, 'Целевой релиз уже закрыт');

      const locked = (await c.query<{ id: string }>(
        `SELECT id FROM dev_epics WHERE account_id = $1 AND id = $2 FOR UPDATE`,
        [acc, epicId],
      )).rows[0];
      if (!locked) throw httpError(404, 'Эпик не найден');

      // Разделяем задачи эпика на открытые (переносятся) и закрытые (остаются в прежнем релизе).
      const { rows: taskStates } = await c.query<{ recordId: string; open: boolean }>(
        `SELECT et.record_id AS "recordId", (${RECORD_OPEN_SQL}) AS open
           FROM dev_epic_tasks et
           JOIN records r ON r.id = et.record_id AND r.account_id = et.account_id AND r.deleted_at IS NULL
           LEFT JOIN statuses s ON s.id = r.status_id
          WHERE et.account_id = $1 AND et.epic_id = $2
          ORDER BY et.record_id`,
        [acc, epicId],
      );

      const openIds = taskStates.filter((t) => t.open).map((t) => Number(t.recordId));
      const closedIds = taskStates.filter((t) => !t.open).map((t) => Number(t.recordId));

      let movedIds: number[] = [];
      if (openIds.length) {
        const applied = await applyTaskReleaseInTx(c, acc, openIds, target, viewer, {
          boardLocked: true,
          allowMoveFromReleaseId: fromReleaseId,
          skipTransferCount: fromReleaseId != null,
        });
        movedIds = applied.changedIds;
        if (fromReleaseId != null && movedIds.length) {
          await markCarried(c, fromReleaseId, targetReleaseId, movedIds, viewer.userId);
        }
      }

      await c.query(
        `UPDATE dev_epics SET release_id = $3, updated_at = now() WHERE account_id = $1 AND id = $2`,
        [acc, epicId, targetReleaseId],
      );

      return { movedTaskIds: movedIds, keptClosedTaskIds: closedIds };
    });

    const updated = await readRawEpic(acc, epicId);
    if (!updated) throw httpError(404, 'Эпик не найден');
    const epic = (await enrichEpics(acc, viewer, [updated]))[0]!;
    return { epic, fromReleaseId, targetReleaseId, movedTaskIds, keptClosedTaskIds };
  });
}

/** Удалить эпик (задачи при этом не удаляются, снимается только группировка). */
export async function deleteDevEpic(epicId: number, viewer: Viewer): Promise<{ ok: true }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав для удаления эпика');
    }
    const acc = await accountId();
    const existing = await readRawEpic(acc, epicId);
    if (!existing) throw httpError(404, 'Эпик не найден');
    await assertEpicWritable(viewer, existing);

    const isPrivileged = viewer.role === 'owner' || viewer.role === 'admin'
      || Number(existing.createdBy) === viewer.userId
      || Number(existing.ownerId) === viewer.userId;
    if (!isPrivileged) {
      throw httpError(403, 'Удалить эпик может автор, ответственный или администратор');
    }

    await pool.query('DELETE FROM dev_epics WHERE account_id = $1 AND id = $2', [acc, epicId]);
    return { ok: true };
  });
}
