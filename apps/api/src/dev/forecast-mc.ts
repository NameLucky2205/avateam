// Прогноз загрузки и сроков по методу Монте-Карло (R5) на основе фактически
// закрытых задач за последние 12 недель + моделирование «Что если» (GitLab #343, #344).

import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { visibleDataSql } from '../permissions.js';
import { NOT_DUPLICATE_SQL } from '../record-open.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { assertBoardAccess, type BoardKind } from './boards.js';
import {
  canManageAllCapacities,
  computeEffectiveCapacity,
  computeLoadPct,
  DEFAULT_CAPACITY_MODE,
  DEFAULT_DUTY_HOURS,
  DEFAULT_WEEKLY_HOURS,
  DEFAULT_WEEKLY_TASKS,
  round2,
  type ActorKind,
  type CapacityMode,
} from './capacity.js';
import {
  buildWeekScale,
  computeObservedHistoryWeeks,
  DEFAULT_MC_SEED,
  diffCalendarDays,
  FORECAST_HISTORY_WEEKS,
  MIN_FORECAST_HISTORY_WEEKS,
  runMonteCarloForecast,
  type AssigneeWorkloadForecast,
  type ReleaseForecastResponse,
  type ReleaseTargetInfo,
  type WhatIfAssigneeImpact,
  type WhatIfResponse,
  type WorkloadForecastResponse,
  type WorkloadForecastSummary,
  type WorkloadOpenTask,
} from './forecast-math.js';
import { assertProjectAccess, notHiddenSql, readScopeOf, type ReadScope } from './project-access.js';
import { lowerRuSql } from './release-sync.js';
import { isMeetingSql, reportSliceSql, type ReportFilter } from './report-slice.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';

export * from './capacity.js';
export * from './forecast-math.js';

const MAX_OPEN_TASKS_PREVIEW = 50;

function assertStaffViewer(viewer: Viewer): void {
  if (!viewer.isStaff) {
    throw Object.assign(new Error('Доступно только сотрудникам'), { status: 403 });
  }
}

function taskBelongsToProjectSql(projectParamIdx: number): string {
  return `COALESCE(r.project_id, (
    SELECT b.project_id FROM record_locations l
      JOIN boards b ON b.id = l.board_id
     WHERE l.record_id = r.id AND b.project_id IS NOT NULL
     ORDER BY l.is_primary DESC, l.board_id
     LIMIT 1
  )) = $${projectParamIdx}`;
}

function normalizeDbDate(raw: Date | string | null | undefined): string | null {
  if (!raw) return null;
  if (typeof raw === 'string') return raw.trim().slice(0, 10) || null;
  const y = raw.getFullYear();
  const m = String(raw.getMonth() + 1).padStart(2, '0');
  const d = String(raw.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Сводка загрузки, недельной ёмкости и прогноза Монте-Карло по всем сотрудникам и ИИ-агентам.
 */
export async function getWorkloadForecast(
  opts: { projectId?: number; boardId?: number; seed?: number; now?: Date; report?: ReportFilter } = {},
  viewer: Viewer,
): Promise<WorkloadForecastResponse> {
  assertStaffViewer(viewer);
  const now = opts.now ?? new Date();
  const projectId = opts.projectId && opts.projectId > 0 ? Math.trunc(opts.projectId) : undefined;
  const boardId = opts.boardId && opts.boardId > 0 ? Math.trunc(opts.boardId) : undefined;

  if (projectId !== undefined) await assertProjectAccess(projectId, viewer);
  if (boardId !== undefined) await assertBoardAccess(boardId, viewer);

  const acc = await accountId();
  const visibility: ReadScope = await readScopeOf(viewer);
  const weekScale = buildWeekScale(FORECAST_HISTORY_WEEKS, now);
  const fromWeekIso = weekScale[0]!;
  const canManageAll = canManageAllCapacities(viewer);

  const usersRes = await pool.query<{
    userId: number | string;
    login: string;
    name: string;
    kind: string;
    mode: CapacityMode | null;
    weeklyHours: string | number | null;
    weeklyTasks: string | number | null;
    vacationFrom: Date | string | null;
    vacationTo: Date | string | null;
    dutyHoursPerWeek: string | number | null;
  }>(
    `SELECT u.id AS "userId",
            u.login,
            ${displayNameSql('u')} AS name,
            u.kind,
            c.mode,
            c.weekly_hours AS "weeklyHours",
            c.weekly_tasks AS "weeklyTasks",
            c.vacation_from::text AS "vacationFrom",
            c.vacation_to::text AS "vacationTo",
            c.duty_hours_per_week AS "dutyHoursPerWeek"
       FROM users u
       LEFT JOIN dev_user_capacity c ON c.account_id = u.account_id AND c.user_id = u.id
      WHERE u.account_id = $1
        AND u.type = 'user'
        AND u.status = 'active'
        AND u.kind IN ('staff', 'agent')
      ORDER BY u.id ASC`,
    [acc],
  );

  // Открытые задачи по исполнителям (строго r.status_id IS NOT NULL, без удалённых и дублей).
  const openParams: unknown[] = [acc];
  const openReadScope = recordReadScopeSql(viewer, openParams, visibility);
  let openFilter = '';
  if (projectId !== undefined) {
    openFilter += ` AND ${taskBelongsToProjectSql(openParams.push(projectId))}`;
  }
  if (boardId !== undefined) {
    const bIdx = openParams.push(boardId);
    openFilter += ` AND EXISTS (
      SELECT 1 FROM record_locations rl
        JOIN board_columns bc ON bc.id = rl.column_id
       WHERE rl.record_id = r.id
         AND rl.board_id = $${bIdx}
         AND bc.stage NOT IN ('done', 'cancelled')
    )`;
  }

  // Срез отчёта (GitLab #361): значения — из справочника, не из запроса. «Все» ничего не добавляет.
  const sliceSql = opts.report ? reportSliceSql(opts.report) : '';
  if (sliceSql) openFilter += ` ${sliceSql}`;

  const estimateExpr = visibleDataSql(viewer.role, 'r.object_type_id', 'estimate', "r.data->>'estimate'");
  const priorityExpr = visibleDataSql(viewer.role, 'r.object_type_id', 'priority', "r.data->>'priority'");

  const openRes = await pool.query<{
    userId: number | string;
    id: number | string;
    seq: number | string | null;
    title: string;
    statusKey: string;
    statusName: string;
    inProgress: boolean;
    estimateRaw: string | null;
    priorityRaw: string | null;
    dueAt: Date | string | null;
    projectId: number | string | null;
  }>(
    `SELECT ra.user_id AS "userId",
            r.id,
            r.seq,
            r.title,
            s.key AS "statusKey",
            s.name AS "statusName",
            (s.key = 'in_progress' OR EXISTS (
              SELECT 1 FROM record_locations rl
                JOIN boards b ON b.id = rl.board_id AND b.closed_at IS NULL AND b.archived_at IS NULL
                JOIN board_columns bc ON bc.id = rl.column_id
               WHERE rl.record_id = r.id AND bc.stage = 'active'
            )) AS "inProgress",
            ${estimateExpr} AS "estimateRaw",
            ${priorityExpr} AS "priorityRaw",
            r.due_at AS "dueAt",
            r.project_id AS "projectId"
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       JOIN statuses s ON s.id = r.status_id
       JOIN record_assignees ra ON ra.record_id = r.id AND ra.role = 'assignee'
      WHERE r.account_id = $1
        AND ot.key = 'task'
        AND r.deleted_at IS NULL
        AND r.status_id IS NOT NULL
        AND s.active = true
        AND ${NOT_DUPLICATE_SQL}
        ${openFilter}
        ${openReadScope}
      ORDER BY r.due_at ASC NULLS LAST, r.id DESC`,
    openParams,
  );

  // Закрытые задачи по исполнителям: дата первой закрытой задачи + корзины за 12 недель.
  const closedParams: unknown[] = [acc, fromWeekIso];
  const closedReadScope = recordReadScopeSql(viewer, closedParams, visibility);
  let closedFilter = '';
  if (projectId !== undefined) {
    closedFilter += ` AND ${taskBelongsToProjectSql(closedParams.push(projectId))}`;
  }
  // Темп — это закрытая работа: встречи и звонки в него не входят, как и в скорость отчёта.
  closedFilter += ` AND NOT ${isMeetingSql()}`;
  if (sliceSql) closedFilter += ` ${sliceSql}`;

  const [closedSpanRes, closedWeeklyRes] = await Promise.all([
    pool.query<{ userId: number | string; firstClosedAt: Date | string | null }>(
      `SELECT ra.user_id AS "userId",
              MIN(r.status_since) AS "firstClosedAt"
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id
         JOIN statuses s ON s.id = r.status_id
         JOIN record_assignees ra ON ra.record_id = r.id AND ra.role = 'assignee'
        WHERE r.account_id = $1
          AND ot.key = 'task'
          AND r.deleted_at IS NULL
          AND r.status_id IS NOT NULL
          AND s.active = false
          AND s.key <> 'cancelled'
          AND ${NOT_DUPLICATE_SQL}
          ${closedFilter}
          ${closedReadScope}
          AND ($2::text IS NOT NULL)
        GROUP BY ra.user_id`,
      closedParams,
    ),
    pool.query<{ userId: number | string; weekIso: string; closedCount: number | string }>(
      `SELECT ra.user_id AS "userId",
              to_char(date_trunc('week', r.status_since AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS "weekIso",
              COUNT(DISTINCT r.id)::int AS "closedCount"
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id
         JOIN statuses s ON s.id = r.status_id
         JOIN record_assignees ra ON ra.record_id = r.id AND ra.role = 'assignee'
        WHERE r.account_id = $1
          AND ot.key = 'task'
          AND r.deleted_at IS NULL
          AND r.status_id IS NOT NULL
          AND s.active = false
          AND s.key <> 'cancelled'
          AND ${NOT_DUPLICATE_SQL}
          AND r.status_since >= ($2::date)::timestamptz
          ${closedFilter}
          ${closedReadScope}
        GROUP BY ra.user_id, 2`,
      closedParams,
    ),
  ]);

  const openByUser = new Map<number, {
    tasks: WorkloadOpenTask[];
    openCount: number;
    inProgressCount: number;
    estimatedHours: number;
    unestimatedCount: number;
  }>();

  const openKey = taskKeyFormatter(await projectKeysOfRecords(openRes.rows.map((row) => Number(row.id))));
  for (const row of openRes.rows) {
    const uid = Number(row.userId);
    const cur = openByUser.get(uid) ?? {
      tasks: [],
      openCount: 0,
      inProgressCount: 0,
      estimatedHours: 0,
      unestimatedCount: 0,
    };
    const estNum = row.estimateRaw != null && row.estimateRaw !== '' ? Number(row.estimateRaw) : NaN;
    const estimate = Number.isFinite(estNum) && estNum > 0 ? estNum : null;
    const prioNum = row.priorityRaw != null && row.priorityRaw !== '' ? Number(row.priorityRaw) : NaN;
    const priority = Number.isFinite(prioNum) && prioNum >= 1 && prioNum <= 3 ? prioNum : null;

    cur.openCount += 1;
    if (row.inProgress) cur.inProgressCount += 1;
    if (estimate != null) cur.estimatedHours += estimate;
    else cur.unestimatedCount += 1;

    if (cur.tasks.length < MAX_OPEN_TASKS_PREVIEW) {
      const recId = Number(row.id);
      cur.tasks.push({
        id: recId,
        key: openKey(recId),
        seq: row.seq == null ? null : Number(row.seq),
        title: row.title,
        statusKey: row.statusKey,
        statusName: row.statusName,
        inProgress: Boolean(row.inProgress),
        priority,
        estimate,
        dueAt: row.dueAt ? new Date(row.dueAt).toISOString() : null,
        projectId: row.projectId == null ? null : Number(row.projectId),
      });
    }
    openByUser.set(uid, cur);
  }

  const firstClosedByUser = new Map<number, Date | string | null>();
  for (const row of closedSpanRes.rows) firstClosedByUser.set(Number(row.userId), row.firstClosedAt);

  const weeklyMapByUser = new Map<number, Map<string, number>>();
  for (const row of closedWeeklyRes.rows) {
    const uid = Number(row.userId);
    const byWeek = weeklyMapByUser.get(uid) ?? new Map<string, number>();
    byWeek.set(row.weekIso, Number(row.closedCount ?? 0));
    weeklyMapByUser.set(uid, byWeek);
  }

  const humans: AssigneeWorkloadForecast[] = [];
  const agents: AssigneeWorkloadForecast[] = [];

  for (const u of usersRes.rows) {
    const userId = Number(u.userId);
    const actorKind: ActorKind = u.kind === 'agent' ? 'agent' : 'human';
    const capacity = computeEffectiveCapacity(
      {
        mode: u.mode ?? DEFAULT_CAPACITY_MODE,
        weeklyHours: u.weeklyHours == null ? DEFAULT_WEEKLY_HOURS : Number(u.weeklyHours),
        weeklyTasks: u.weeklyTasks == null ? DEFAULT_WEEKLY_TASKS : Number(u.weeklyTasks),
        vacationFrom: normalizeDbDate(u.vacationFrom),
        vacationTo: normalizeDbDate(u.vacationTo),
        dutyHoursPerWeek: u.dutyHoursPerWeek == null ? DEFAULT_DUTY_HOURS : Number(u.dutyHoursPerWeek),
      },
      now,
    );

    const openInfo = openByUser.get(userId);
    const openCount = openInfo?.openCount ?? 0;
    const inProgressCount = openInfo?.inProgressCount ?? 0;
    const byWeek = weeklyMapByUser.get(userId);
    const weeklySeries = weekScale.map((w) => byWeek?.get(w) ?? 0);
    const closedLast12Weeks = weeklySeries.reduce((sum, n) => sum + n, 0);
    const historyWeeks = computeObservedHistoryWeeks(firstClosedByUser.get(userId) ?? null, now);

    const load = computeLoadPct(openCount, openInfo?.estimatedHours ?? 0, openInfo?.unestimatedCount ?? 0, capacity);
    const mc = runMonteCarloForecast({
      remainingTasks: openCount,
      weeklyBuckets: weeklySeries,
      historyWeeks,
      now,
      seed: (opts.seed ?? DEFAULT_MC_SEED) + userId,
      vacationFrom: capacity.vacationFrom,
      vacationTo: capacity.vacationTo,
    });

    const item: AssigneeWorkloadForecast = {
      userId,
      login: u.login,
      name: u.name,
      actorKind,
      openCount,
      inProgressCount,
      weeklyThroughput: mc.weeklyThroughput,
      weeklySeries,
      closedLast12Weeks,
      historyWeeks,
      hasEnoughHistory: mc.hasEnoughHistory,
      capacity,
      workloadUnits: load.workloadUnits,
      capacityUnits: load.capacityUnits,
      loadPct: load.loadPct,
      overloaded: load.overloaded,
      p50Weeks: mc.p50Weeks,
      p85Weeks: mc.p85Weeks,
      p50Date: mc.p50Date,
      p85Date: mc.p85Date,
      openTasks: openInfo?.tasks ?? [],
      canEditCapacity: canManageAll || userId === viewer.userId,
    };

    if (actorKind === 'agent') agents.push(item);
    else humans.push(item);
  }

  humans.sort((a, b) => b.loadPct - a.loadPct || b.openCount - a.openCount || a.name.localeCompare(b.name, 'ru'));
  agents.sort((a, b) => b.openCount - a.openCount || b.weeklyThroughput - a.weeklyThroughput || a.name.localeCompare(b.name, 'ru'));

  const summary: WorkloadForecastSummary = {
    humanCount: humans.length,
    agentCount: agents.length,
    overloadedHumanCount: humans.filter((h) => h.overloaded).length,
    humanOpenTasks: humans.reduce((accSum, h) => accSum + h.openCount, 0),
    agentOpenTasks: agents.reduce((accSum, a) => accSum + a.openCount, 0),
    humanWeeklyThroughput: round2(humans.reduce((accSum, h) => accSum + h.weeklyThroughput, 0)),
    agentWeeklyThroughput: round2(agents.reduce((accSum, a) => accSum + a.weeklyThroughput, 0)),
  };

  return {
    generatedAt: now.toISOString(),
    weekScale,
    minHistoryWeeks: MIN_FORECAST_HISTORY_WEEKS,
    humans,
    agents,
    summary,
  };
}

/**
 * Прогноз релиза (или выбранной доски/проекта) по методу Монте-Карло:
 * гистограмма вероятностей по неделям, даты P50/P85 и шанс успеть к плановой дате ends_on.
 * В командной скорости учитываются только люди (u.kind = 'staff'), без ИИ-агентов.
 */
export async function getReleaseForecast(
  opts: {
    boardId?: number;
    release?: string;
    projectId?: number;
    targetDate?: string;
    seed?: number;
    now?: Date;
    /** Срез отчёта: и остаток релиза, и история закрытий считаются по одним и тем же задачам. */
    report?: ReportFilter;
  } = {},
  viewer: Viewer,
): Promise<ReleaseForecastResponse> {
  assertStaffViewer(viewer);
  const now = opts.now ?? new Date();
  const acc = await accountId();
  const visibility: ReadScope = await readScopeOf(viewer);
  const requestedProjectId = opts.projectId && opts.projectId > 0 ? Math.trunc(opts.projectId) : undefined;
  if (requestedProjectId !== undefined) await assertProjectAccess(requestedProjectId, viewer);

  const listParams: unknown[] = [acc];
  const boardHiddenSql = notHiddenSql('b.project_id', visibility.hiddenIds ?? [], listParams);
  const cardReadScope = recordReadScopeSql(viewer, listParams, visibility);
  const projectListFilter = requestedProjectId !== undefined
    ? `AND b.project_id = $${listParams.push(requestedProjectId)}`
    : '';

  const boardsRes = await pool.query<{
    boardId: number | string;
    name: string;
    kind: BoardKind;
    projectId: number | string | null;
    projectName: string | null;
    endsOn: Date | string | null;
    openCount: number | string;
  }>(
    `SELECT b.id AS "boardId",
            b.name,
            b.kind,
            b.project_id AS "projectId",
            p.title AS "projectName",
            b.ends_on::text AS "endsOn",
            COUNT(DISTINCT r.id) FILTER (WHERE s.active = true)::int AS "openCount"
       FROM boards b
       LEFT JOIN records p ON p.id = b.project_id AND p.account_id = b.account_id AND p.deleted_at IS NULL
       LEFT JOIN record_locations rl ON rl.board_id = b.id AND rl.account_id = b.account_id
       LEFT JOIN board_columns bc ON bc.id = rl.column_id AND bc.stage NOT IN ('done', 'cancelled')
       LEFT JOIN records r ON r.id = rl.record_id
         AND r.account_id = b.account_id
         AND r.deleted_at IS NULL
         AND r.status_id IS NOT NULL
         AND bc.id IS NOT NULL
         AND ${NOT_DUPLICATE_SQL}
         ${cardReadScope}
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE b.account_id = $1
        AND b.archived_at IS NULL
        AND b.closed_at IS NULL
        AND ${boardHiddenSql}
        AND (b.project_id IS NULL OR b.project_id IN (
          SELECT r.id FROM records r
           WHERE r.id IN (SELECT bp.project_id FROM boards bp WHERE bp.account_id = $1 AND bp.archived_at IS NULL)
             AND r.deleted_at IS NULL ${cardReadScope}
        ))
        ${projectListFilter}
      GROUP BY b.id, b.name, b.kind, b.project_id, p.title, b.ends_on, b.position
      ORDER BY (b.kind = 'milestones') DESC, (b.ends_on IS NOT NULL) DESC, b.position ASC, b.id ASC`,
    listParams,
  );

  const availableReleases: ReleaseTargetInfo[] = boardsRes.rows.map((row) => ({
    boardId: Number(row.boardId),
    name: row.name,
    kind: row.kind,
    projectId: row.projectId == null ? null : Number(row.projectId),
    projectName: row.projectName ?? null,
    endsOn: normalizeDbDate(row.endsOn),
    openCount: Number(row.openCount ?? 0),
  }));

  let resolvedBoardId: number | null = opts.boardId && opts.boardId > 0 ? Math.trunc(opts.boardId) : null;
  let resolvedReleaseName: string | null = opts.release?.trim() ? opts.release.trim() : null;
  let resolvedProjectId: number | null = requestedProjectId ?? null;
  let boardEndsOn: string | null = null;

  if (resolvedBoardId != null) {
    const boardRow = (await pool.query<{
      id: number | string;
      name: string;
      projectId: number | string | null;
      endsOn: Date | string | null;
    }>(
      `SELECT id, name, project_id AS "projectId", ends_on::text AS "endsOn"
         FROM boards WHERE id = $1 AND account_id = $2 AND archived_at IS NULL`,
      [resolvedBoardId, acc],
    )).rows[0];
    if (!boardRow || (requestedProjectId != null && Number(boardRow.projectId) !== requestedProjectId)) {
      throw Object.assign(new Error('Доска релиза не найдена'), { status: 404 });
    }
    resolvedReleaseName = resolvedReleaseName ?? boardRow.name;
    if (resolvedProjectId == null && boardRow.projectId != null) resolvedProjectId = Number(boardRow.projectId);
    boardEndsOn = normalizeDbDate(boardRow.endsOn);
  } else if (resolvedReleaseName) {
    const matched = availableReleases.find(
      (b) => b.name.trim().toLowerCase() === resolvedReleaseName!.toLowerCase(),
    );
    if (matched) {
      resolvedBoardId = matched.boardId;
      boardEndsOn = matched.endsOn;
      if (resolvedProjectId == null && matched.projectId != null) resolvedProjectId = matched.projectId;
    }
  } else if (resolvedProjectId == null && availableReleases.length > 0) {
    const first = availableReleases[0]!;
    resolvedBoardId = first.boardId;
    resolvedReleaseName = first.name;
    resolvedProjectId = first.projectId;
    boardEndsOn = first.endsOn;
  }

  // Выбор по названию и автоматический выбор требуют той же проверки, что и явный ID.
  if (resolvedBoardId != null) await assertBoardAccess(resolvedBoardId, viewer);
  const targetDate = opts.targetDate?.trim() || boardEndsOn || null;

  // Срез «все» запрос не меняет. Встречи срез не исключает: прогноз релиза их и раньше считал.
  const releaseSliceSql = opts.report ? reportSliceSql(opts.report) : '';

  let remainingTasks = 0;
  if (resolvedBoardId != null || resolvedReleaseName != null || resolvedProjectId != null) {
    const remParams: unknown[] = [acc];
    const remReadScope = recordReadScopeSql(viewer, remParams, visibility);
    const clauses: string[] = [];

    if (resolvedBoardId != null && resolvedReleaseName != null && resolvedProjectId != null) {
      const bIdx = remParams.push(resolvedBoardId);
      const rIdx = remParams.push(resolvedReleaseName);
      clauses.push(`(
        EXISTS (
          SELECT 1 FROM record_locations rl
            JOIN board_columns bc ON bc.id = rl.column_id
           WHERE rl.record_id = r.id
             AND rl.board_id = $${bIdx}
             AND bc.stage NOT IN ('done', 'cancelled')
        )
        OR ${lowerRuSql("COALESCE(NULLIF(btrim(r.data->>'fixedInRelease'), ''), NULLIF(btrim(r.data->>'release'), ''), '')")} = ${lowerRuSql(`$${rIdx}`)}
      )`);
    } else if (resolvedBoardId != null) {
      const bIdx = remParams.push(resolvedBoardId);
      clauses.push(`EXISTS (
        SELECT 1 FROM record_locations rl
          JOIN board_columns bc ON bc.id = rl.column_id
         WHERE rl.record_id = r.id
           AND rl.board_id = $${bIdx}
           AND bc.stage NOT IN ('done', 'cancelled')
      )`);
    } else if (resolvedReleaseName != null) {
      const rIdx = remParams.push(resolvedReleaseName);
      clauses.push(
        `${lowerRuSql("COALESCE(NULLIF(btrim(r.data->>'fixedInRelease'), ''), NULLIF(btrim(r.data->>'release'), ''), '')")} = ${lowerRuSql(`$${rIdx}`)}`,
      );
    }

    if (resolvedProjectId != null) {
      clauses.push(taskBelongsToProjectSql(remParams.push(resolvedProjectId)));
    }

    const whereTarget = `${clauses.length > 0 ? `AND ${clauses.join(' AND ')}` : ''} ${releaseSliceSql}`;
    const remRow = (await pool.query<{ n: number | string }>(
      `SELECT COUNT(DISTINCT r.id)::int AS n
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id
         JOIN statuses s ON s.id = r.status_id
        WHERE r.account_id = $1
          AND ot.key = 'task'
          AND r.deleted_at IS NULL
          AND r.status_id IS NOT NULL
          AND s.active = true
          AND ${NOT_DUPLICATE_SQL}
          AND NOT (
            EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = r.id AND ra.role = 'assignee')
            AND NOT EXISTS (
              SELECT 1 FROM record_assignees ra
                JOIN users u ON u.id = ra.user_id
               WHERE ra.record_id = r.id AND ra.role = 'assignee' AND u.kind = 'staff'
            )
          )
          ${whereTarget}
          ${remReadScope}`,
      remParams,
    )).rows[0];
    remainingTasks = Number(remRow?.n ?? 0);
  }

  const weekScale = buildWeekScale(FORECAST_HISTORY_WEEKS, now);
  const fromWeekIso = weekScale[0]!;
  const histParams: unknown[] = [acc, fromWeekIso];
  const histReadScope = recordReadScopeSql(viewer, histParams, visibility);
  const histProjectClause = `${resolvedProjectId != null
    ? `AND ${taskBelongsToProjectSql(histParams.push(resolvedProjectId))}`
    : ''} ${releaseSliceSql}`;

  const humanTaskClause = `(
    EXISTS (
      SELECT 1 FROM record_assignees ra
        JOIN users u ON u.id = ra.user_id
       WHERE ra.record_id = r.id AND ra.role = 'assignee' AND u.kind = 'staff'
    )
    OR (
      NOT EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = r.id AND ra.role = 'assignee')
      AND EXISTS (SELECT 1 FROM users u WHERE u.id = r.author_id AND u.kind = 'staff')
    )
  )`;

  const [spanRes, weeklyRes] = await Promise.all([
    pool.query<{ firstClosedAt: Date | string | null }>(
      `SELECT MIN(r.status_since) AS "firstClosedAt"
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id
         JOIN statuses s ON s.id = r.status_id
        WHERE r.account_id = $1
          AND ot.key = 'task'
          AND r.deleted_at IS NULL
          AND r.status_id IS NOT NULL
          AND s.active = false
          AND s.key <> 'cancelled'
          AND ${NOT_DUPLICATE_SQL}
          AND ${humanTaskClause}
          ${histProjectClause}
          ${histReadScope}
          AND ($2::text IS NOT NULL)`,
      histParams,
    ),
    pool.query<{ weekIso: string; closedCount: number | string }>(
      `SELECT to_char(date_trunc('week', r.status_since AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS "weekIso",
              COUNT(DISTINCT r.id)::int AS "closedCount"
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id
         JOIN statuses s ON s.id = r.status_id
        WHERE r.account_id = $1
          AND ot.key = 'task'
          AND r.deleted_at IS NULL
          AND r.status_id IS NOT NULL
          AND s.active = false
          AND s.key <> 'cancelled'
          AND ${NOT_DUPLICATE_SQL}
          AND r.status_since >= ($2::date)::timestamptz
          AND ${humanTaskClause}
          ${histProjectClause}
          ${histReadScope}
        GROUP BY 1`,
      histParams,
    ),
  ]);

  const historyWeeks = computeObservedHistoryWeeks(spanRes.rows[0]?.firstClosedAt ?? null, now);
  const byWeek = new Map<string, number>();
  for (const row of weeklyRes.rows) byWeek.set(row.weekIso, Number(row.closedCount ?? 0));
  const teamWeeklySeries = weekScale.map((w) => byWeek.get(w) ?? 0);

  const mc = runMonteCarloForecast({
    remainingTasks,
    weeklyBuckets: teamWeeklySeries,
    historyWeeks,
    now,
    seed: opts.seed ?? DEFAULT_MC_SEED,
    targetDate,
  });

  return {
    boardId: resolvedBoardId,
    releaseName: resolvedReleaseName,
    projectId: resolvedProjectId,
    targetDate,
    slice: opts.report?.slice ?? 'all',
    discipline: opts.report?.discipline ?? null,
    remainingTasks,
    hasEnoughHistory: mc.hasEnoughHistory,
    historyWeeks,
    teamWeeklyThroughput: mc.weeklyThroughput,
    teamWeeklySeries,
    p50Weeks: mc.p50Weeks,
    p85Weeks: mc.p85Weeks,
    p50Date: mc.p50Date,
    p85Date: mc.p85Date,
    chanceByTargetPct: mc.chanceByTargetPct,
    histogram: mc.histogram,
    availableReleases,
  };
}

/** Список карточек содержит только первые 50 задач, а workloadUnits учитывает все. */
export function computeWhatIfLoad(
  person: Pick<AssigneeWorkloadForecast, 'openCount' | 'workloadUnits' | 'capacity'>,
  additionalTasks: number,
): ReturnType<typeof computeLoadPct> {
  const hours = person.capacity.mode === 'hours' ? person.workloadUnits : 0;
  return computeLoadPct(person.openCount + additionalTasks, hours, additionalTasks, person.capacity);
}

/**
 * Моделирование «Что если добавить +N задач»: сдвиг дат P50/P85 для каждого человека
 * и рекомендация самого свободного сотрудника (не в отпуске, с минимальной загрузкой и ранним P85).
 */
export async function simulateWhatIf(
  opts: {
    additionalTasks?: number;
    targetUserId?: number;
    boardId?: number;
    projectId?: number;
    seed?: number;
    now?: Date;
    /** Срез отчёта: сценарий считается по той же загрузке, что видна на экране. */
    report?: ReportFilter;
  } = {},
  viewer: Viewer,
): Promise<WhatIfResponse> {
  const now = opts.now ?? new Date();
  const additionalTasks = Math.max(1, Math.min(200, Math.trunc(opts.additionalTasks ?? 1)));
  const targetUserId = opts.targetUserId && opts.targetUserId > 0 ? Math.trunc(opts.targetUserId) : null;

  const workload = await getWorkloadForecast(
    { projectId: opts.projectId, boardId: opts.boardId, seed: opts.seed, now, ...(opts.report ? { report: opts.report } : {}) },
    viewer,
  );

  const allImpacts: WhatIfAssigneeImpact[] = workload.humans.map((person) => {
    const newOpenCount = person.openCount + additionalTasks;
    const newLoad = computeWhatIfLoad(person, additionalTasks);

    const newMc = runMonteCarloForecast({
      remainingTasks: newOpenCount,
      weeklyBuckets: person.weeklySeries,
      historyWeeks: person.historyWeeks,
      now,
      seed: (opts.seed ?? DEFAULT_MC_SEED) + person.userId,
      vacationFrom: person.capacity.vacationFrom,
      vacationTo: person.capacity.vacationTo,
    });

    return {
      userId: person.userId,
      login: person.login,
      name: person.name,
      onVacation: person.capacity.onVacation,
      hasEnoughHistory: person.hasEnoughHistory,
      currentOpenCount: person.openCount,
      newOpenCount,
      currentLoadPct: person.loadPct,
      newLoadPct: newLoad.loadPct,
      overloadedAfter: newLoad.overloaded,
      baseP50Date: person.p50Date,
      newP50Date: newMc.p50Date,
      deltaP50Days: person.p50Date && newMc.p50Date ? diffCalendarDays(person.p50Date, newMc.p50Date) : null,
      baseP85Date: person.p85Date,
      newP85Date: newMc.p85Date,
      deltaP85Days: person.p85Date && newMc.p85Date ? diffCalendarDays(person.p85Date, newMc.p85Date) : null,
    };
  });

  const eligible = allImpacts
    .filter((imp) => {
      const person = workload.humans.find((h) => h.userId === imp.userId);
      return !imp.onVacation && (person?.capacity.effectiveWeeklyTasks ?? 0) > 0;
    })
    .sort((a, b) => {
      if (a.currentLoadPct !== b.currentLoadPct) return a.currentLoadPct - b.currentLoadPct;
      if (a.newP85Date && b.newP85Date && a.newP85Date !== b.newP85Date) return a.newP85Date.localeCompare(b.newP85Date);
      if (a.newP85Date && !b.newP85Date) return -1;
      if (!a.newP85Date && b.newP85Date) return 1;
      if (a.newLoadPct !== b.newLoadPct) return a.newLoadPct - b.newLoadPct;
      return a.userId - b.userId;
    });

  return {
    additionalTasks,
    targetUserId,
    recommendedAssignee: eligible[0] ?? null,
    impacts: targetUserId != null ? allImpacts.filter((i) => i.userId === targetUserId) : allImpacts,
  };
}
