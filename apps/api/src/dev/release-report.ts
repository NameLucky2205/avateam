// Отчёт по релизам разработки: «Что сломали» (foundInRelease) и «Что починили»
// (fixedInRelease) + сводка по итогам закрытия (GitLab #332).
//
// Все выборки записей строго соблюдают права видимости смотрящего
// (recordReadScopeSql + RLS по account_id).

import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { notHiddenSql, readScopeOf } from './project-access.js';
import { reportSliceSql, type ReportFilter } from './report-slice.js';
import {
  normalizeReleaseName,
  normalizeTaskResolution,
  type TaskResolution,
} from './task-resolution.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';

export interface ReleaseOption {
  name: string;
  milestoneId: number | null;
  dueAt: string | null;
  foundCount: number;
  fixedCount: number;
}

export interface ReleaseTaskItem {
  id: number;
  key: string;
  title: string;
  statusKey: string | null;
  statusName: string | null;
  statusActive: boolean | null;
  resolution: TaskResolution | null;
  priority: number | null;
  foundInRelease: string | null;
  fixedInRelease: string | null;
  projectId: number | null;
  projectName: string | null;
}

export interface ResolutionCounts {
  done: number;
  wont_do: number;
  duplicate: number;
  cannot_reproduce: number;
  unset: number;
}

export interface ReleaseReport {
  selectedRelease: string | null;
  releases: ReleaseOption[];
  broken: ReleaseTaskItem[];
  fixed: ReleaseTaskItem[];
  resolutions: ResolutionCounts;
}

const MAX_ITEMS_PER_BUCKET = 500;

/** Собрать сводку итогов закрытия по уникальным задачам из выборок broken и fixed. */
export function buildResolutionCounts(
  items: ReadonlyArray<{ id: number; resolution: TaskResolution | null }>,
): ResolutionCounts {
  const counts: ResolutionCounts = {
    done: 0,
    wont_do: 0,
    duplicate: 0,
    cannot_reproduce: 0,
    unset: 0,
  };
  const seen = new Set<number>();
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    if (item.resolution) counts[item.resolution] += 1;
    else counts.unset += 1;
  }
  return counts;
}

/** Объединить вехи (milestones) и значения foundInRelease/fixedInRelease в отсортированный список релизов. */
export function mergeReleaseOptions(
  milestones: ReadonlyArray<{ id: number; title: string; dueAt: string | null }>,
  tagCounts: ReadonlyArray<{ name: string; foundCount: number; fixedCount: number }>,
): ReleaseOption[] {
  const byName = new Map<string, ReleaseOption>();
  for (const m of milestones) {
    const name = normalizeReleaseName(m.title);
    if (!name) continue;
    if (!byName.has(name)) {
      byName.set(name, {
        name,
        milestoneId: m.id,
        dueAt: m.dueAt,
        foundCount: 0,
        fixedCount: 0,
      });
    }
  }
  for (const row of tagCounts) {
    const name = normalizeReleaseName(row.name);
    if (!name) continue;
    const prev = byName.get(name);
    if (prev) {
      byName.set(name, {
        ...prev,
        foundCount: prev.foundCount + row.foundCount,
        fixedCount: prev.fixedCount + row.fixedCount,
      });
    } else {
      byName.set(name, {
        name,
        milestoneId: null,
        dueAt: null,
        foundCount: row.foundCount,
        fixedCount: row.fixedCount,
      });
    }
  }
  return [...byName.values()].sort((a, b) => {
    const aActivity = a.foundCount + a.fixedCount;
    const bActivity = b.foundCount + b.fixedCount;
    if ((aActivity > 0) !== (bActivity > 0)) return aActivity > 0 ? -1 : 1;
    return b.name.localeCompare(a.name, 'ru', { numeric: true });
  });
}

interface TaskRow {
  id: number | string;
  title: string;
  statusKey: string | null;
  statusName: string | null;
  statusActive: boolean | null;
  resolution: string | null;
  priority: string | null;
  foundInRelease: string | null;
  fixedInRelease: string | null;
  projectId: number | string | null;
  projectName: string | null;
}

function toReleaseTaskItem(row: TaskRow): ReleaseTaskItem {
  const id = Number(row.id);
  const p = row.priority ? Number(row.priority) : NaN;
  return {
    id,
    key: `AVA-${id}`,
    title: row.title,
    statusKey: row.statusKey ?? null,
    statusName: row.statusName ?? null,
    statusActive: row.statusActive ?? null,
    resolution: normalizeTaskResolution(row.resolution),
    priority: Number.isFinite(p) && p >= 1 && p <= 3 ? p : null,
    foundInRelease: normalizeReleaseName(row.foundInRelease),
    fixedInRelease: normalizeReleaseName(row.fixedInRelease),
    projectId: row.projectId == null ? null : Number(row.projectId),
    projectName: row.projectName ?? null,
  };
}

/** Отчёт по релизам разработки: список релизов, «Что сломали», «Что починили» и итоги. */
export async function getReleaseReport(
  opts: { release?: string; projectId?: number; report?: ReportFilter },
  viewer: Viewer,
): Promise<ReleaseReport> {
  const acc = await accountId();
  const selectedRelease = normalizeReleaseName(opts.release);
  const projectId = opts.projectId && opts.projectId > 0 ? Math.trunc(opts.projectId) : undefined;
  const visibility = await readScopeOf(viewer);
  // Срез отчёта (GitLab #361): сужает задачи релиза; вехи и «все» остаются прежними.
  const sliceSql = opts.report ? reportSliceSql(opts.report) : '';

  // 1. Вехи с видимых досок kind = 'milestones'.
  const msParams: unknown[] = [acc];
  const msBoardScope = notHiddenSql('b.project_id', visibility.hiddenIds ?? [], msParams);
  const msReadScope = recordReadScopeSql(viewer, msParams, visibility);
  const msProjectFilter = projectId !== undefined ? `AND b.project_id = $${msParams.push(projectId)}` : '';
  const msRows = (await pool.query<{ id: number | string; title: string; dueAt: string | null }>(
    `SELECT DISTINCT ON (r.id) r.id, r.title, r.due_at AS "dueAt"
       FROM boards b
       JOIN record_locations l ON l.board_id = b.id AND l.account_id = b.account_id
       JOIN records r ON r.id = l.record_id AND r.account_id = b.account_id AND r.deleted_at IS NULL
      WHERE b.account_id = $1
        AND b.kind = 'milestones'
        AND b.archived_at IS NULL
        AND r.parent_id IS NULL
        AND ${msBoardScope}
        ${msProjectFilter}
        ${msReadScope}
      ORDER BY r.id`,
    msParams,
  )).rows.map((r) => ({
    id: Number(r.id),
    title: r.title,
    dueAt: r.dueAt ? new Date(r.dueAt).toISOString() : null,
  }));

  // 2. Сводка всех упомянутых foundInRelease / fixedInRelease по видимым задачам.
  const aggParams: unknown[] = [acc];
  const aggScope = recordReadScopeSql(viewer, aggParams, visibility);
  const aggProjectFilter = projectId !== undefined ? `AND r.project_id = $${aggParams.push(projectId)}` : '';
  const aggRows = (await pool.query<{ name: string; foundCount: number | string; fixedCount: number | string }>(
    `WITH visible_tasks AS (
       SELECT NULLIF(btrim(COALESCE(r.data->>'foundInRelease', '')), '') AS found_rel,
              NULLIF(btrim(COALESCE(r.data->>'fixedInRelease', '')), '') AS fixed_rel
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id
        WHERE r.account_id = $1
          AND ot.key = 'task'
          AND r.deleted_at IS NULL
          ${aggProjectFilter}
          ${aggScope} ${sliceSql}
     ),
     unioned AS (
       SELECT found_rel AS name, 1 AS found_inc, 0 AS fixed_inc FROM visible_tasks WHERE found_rel IS NOT NULL
       UNION ALL
       SELECT fixed_rel AS name, 0 AS found_inc, 1 AS fixed_inc FROM visible_tasks WHERE fixed_rel IS NOT NULL
     )
     SELECT name,
            SUM(found_inc)::int AS "foundCount",
            SUM(fixed_inc)::int AS "fixedCount"
       FROM unioned
      GROUP BY name`,
    aggParams,
  )).rows.map((r) => ({
    name: r.name,
    foundCount: Number(r.foundCount ?? 0),
    fixedCount: Number(r.fixedCount ?? 0),
  }));

  const releases = mergeReleaseOptions(msRows, aggRows);

  // 3. Задачи «Что сломали» (foundInRelease) и «Что починили» (fixedInRelease).
  type Field = 'foundInRelease' | 'fixedInRelease';
  const taskFilter = (params: unknown[], fields: Field[]): string => {
    const scope = recordReadScopeSql(viewer, params, visibility);
    const projectFilter = projectId !== undefined ? `AND r.project_id = $${params.push(projectId)}` : '';
    const match = selectedRelease !== null ? `= $${params.push(selectedRelease)}` : 'IS NOT NULL';
    const tags = fields.map(field => `NULLIF(btrim(COALESCE(r.data->>'${field}', '')), '') ${match}`);
    return `r.account_id = $1 AND ot.key = 'task' AND r.deleted_at IS NULL
            AND (${tags.join(' OR ')}) ${projectFilter} ${scope} ${sliceSql}`;
  };

  const queryBucket = async (field: Field): Promise<ReleaseTaskItem[]> => {
    const params: unknown[] = [acc, MAX_ITEMS_PER_BUCKET];

    const { rows } = await pool.query<TaskRow>(
      `SELECT r.id,
              r.title,
              s.key AS "statusKey",
              s.name AS "statusName",
              s.active AS "statusActive",
              NULLIF(btrim(COALESCE(r.data->>'resolution', '')), '') AS resolution,
              NULLIF(btrim(COALESCE(r.data->>'priority', '')), '') AS priority,
              NULLIF(btrim(COALESCE(r.data->>'foundInRelease', '')), '') AS "foundInRelease",
              NULLIF(btrim(COALESCE(r.data->>'fixedInRelease', '')), '') AS "fixedInRelease",
              r.project_id AS "projectId",
              proj.title AS "projectName"
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id
         LEFT JOIN statuses s ON s.id = r.status_id
         LEFT JOIN records proj ON proj.id = r.project_id
        WHERE ${taskFilter(params, [field])}
        ORDER BY r.id DESC
        LIMIT $2`,
      params,
    );
    return rows.map((row) => toReleaseTaskItem(row));
  };

  const [broken, fixed] = await Promise.all([
    queryBucket('foundInRelease'),
    queryBucket('fixedInRelease'),
  ]);

  // При усечении списков группируем все видимые задачи, не выгружая их целиком.
  // Условие OR по тегам оставляет одну строку на задачу даже при совпадении обоих.
  const limited = broken.length === MAX_ITEMS_PER_BUCKET || fixed.length === MAX_ITEMS_PER_BUCKET;
  const resolutions = buildResolutionCounts(limited ? [] : [...broken, ...fixed]);
  if (limited) {
    const params: unknown[] = [acc];
    const { rows } = await pool.query<{ resolution: string | null; total: string | number }>(
      `SELECT r.data->>'resolution' AS resolution, COUNT(*) AS total
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id
        WHERE ${taskFilter(params, ['foundInRelease', 'fixedInRelease'])}
        GROUP BY r.data->>'resolution'`,
      params,
    );
    for (const row of rows) {
      resolutions[normalizeTaskResolution(row.resolution) ?? 'unset'] += Number(row.total);
    }
  }

  // Ключи проектов — одним запросом на оба списка и после всех расчётов: итоги от них не зависят.
  const keyOf = taskKeyFormatter(await projectKeysOfRecords([...broken, ...fixed].map((item) => item.id)));
  const withKey = (item: ReleaseTaskItem): ReleaseTaskItem => ({ ...item, key: keyOf(item.id) });

  return {
    selectedRelease,
    releases,
    broken: broken.map(withKey),
    fixed: fixed.map(withKey),
    resolutions,
  };
}
