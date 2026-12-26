// Прогноз релиза — один на все экраны (GitLab #392): карточка релиза, «Релизы» и «Проекты».
//
// Считает runMonteCarloForecast из forecast-math.ts: сколько недель уйдёт на открытые задачи
// релиза, если закрывать их так же, как продукт закрывал последние 12 недель. Дата прогноза —
// p85 (шанс 85%), p50 — «в лучшем случае». Темп и остаток — по задачам, доступным смотрящему.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { NOT_DUPLICATE_SQL } from '../record-open.js';
import { visibleDataSql } from '../permissions.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import {
  buildWeekScale, computeObservedHistoryWeeks, FORECAST_HISTORY_WEEKS, MIN_FORECAST_HISTORY_WEEKS, runMonteCarloForecast,
} from './forecast-math.js';
import type { ProductRelease } from './product-releases.js';
import { projectsOfProducts } from './products.js';
import { readScopeOf } from './project-access.js';
import { visibleProjectsAmong } from './visible-projects.js';
import { estimateSql } from './estimate-sql.js';

export interface ReleaseForecast {
  /** ГГГГ-ММ-ДД; null — истории мало или за 12 недель ничего не закрыли. */
  p50: string | null;
  p85: string | null;
  historyWeeks: number;
  minWeeks: number;
}

/** Темп продукта: что его люди закрыли за последние 12 недель. */
export interface ReleasePace {
  /** Закрыто задач по неделям, старые впереди. */
  tasks: number[];
  closed: number;
  /** Сколько закрытых были с оценкой и сколько в них очков. Поле «Оценка» не видно — нули. */
  estimated: number;
  points: number;
  historyWeeks: number;
}

interface HistoryRow { projectId: number; week: string | null; closed: number; estimated: number; points: number; first: Date | null }

const assigneeSql = (join: string): string => `SELECT 1 FROM record_assignees ra ${join} WHERE ra.record_id = r.id AND ra.role = 'assignee'`;

/** Чем меряют темп: задачи проектов $2, закрытые людьми, — FROM и WHERE. Отбор один на «Релизы», «Проекты» и «Отчёты». */
export const CLOSED_BY_PEOPLE_SQL = `       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
       JOIN statuses s ON s.id = r.status_id AND s.active = false AND s.key <> 'cancelled'
      WHERE r.account_id = $1 AND r.project_id = ANY($2::bigint[]) AND r.deleted_at IS NULL AND ${NOT_DUPLICATE_SQL}
        AND (EXISTS (${assigneeSql("JOIN users u ON u.id = ra.user_id AND u.kind = 'staff'")})
             OR (NOT EXISTS (${assigneeSql('')}) AND EXISTS (SELECT 1 FROM users u WHERE u.id = r.author_id AND u.kind = 'staff')))`;

/** Закрыто людьми по неделям и проектам. */
async function readHistory(viewer: Viewer, ids: readonly number[], since: string): Promise<HistoryRow[]> {
  if (!ids.length) return [];
  const params: unknown[] = [await accountId(), [...ids], since];
  const readScope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
  const estimate = visibleDataSql(viewer.role, 'r.object_type_id', 'estimate', estimateSql());
  const { rows } = await pool.query<{ projectId: string; week: string | null; closed: number; estimated: number; points: number | null; first: Date | null }>(
    `SELECT r.project_id AS "projectId",
            CASE WHEN r.status_since >= ($3::date)::timestamptz
                 THEN to_char(date_trunc('week', r.status_since AT TIME ZONE 'UTC'), 'YYYY-MM-DD') END AS week,
            count(*)::int AS closed, count(${estimate})::int AS estimated, sum(${estimate}) AS points, min(r.status_since) AS first
${CLOSED_BY_PEOPLE_SQL}
        ${readScope}
      GROUP BY 1, 2`, params);
  return rows.map((r) => ({ projectId: Number(r.projectId), week: r.week, closed: Number(r.closed), estimated: Number(r.estimated), points: Number(r.points ?? 0), first: r.first }));
}

/** Темп каждого продукта — по его видимым человеку проектам. */
export async function readPaces(viewer: Viewer, productIds: readonly number[], now: Date = new Date()): Promise<Map<number, ReleasePace>> {
  return runWithActorPermissions(viewer.userId, async () => {
    const wanted = [...new Set(productIds)];
    // Число запросов от числа релизов и продуктов не зависит.
    const members = await projectsOfProducts(wanted);
    const visible = await visibleProjectsAmong(viewer, [...members.values()].flat());
    const weeks = buildWeekScale(FORECAST_HISTORY_WEEKS, now);
    const history = await readHistory(viewer, [...visible], weeks[0]!);
    return new Map(wanted.map((productId) => {
      const own = new Set(members.get(productId));
      const rows = history.filter((h) => own.has(h.projectId));
      const recent = rows.filter((h) => h.week !== null && weeks.includes(h.week));
      const sum = (key: 'closed' | 'estimated' | 'points'): number => recent.reduce((n, h) => n + h[key], 0);
      const first = rows.reduce<Date | null>((min, h) => (h.first && (!min || h.first < min) ? h.first : min), null);
      return [productId, {
        tasks: weeks.map((w) => recent.reduce((n, h) => n + (h.week === w ? h.closed : 0), 0)),
        closed: sum('closed'), estimated: sum('estimated'), points: sum('points'), historyWeeks: computeObservedHistoryWeeks(first, now),
      }];
    }));
  });
}

/** Когда при таком темпе закроют столько задач, если начать с from. */
export function forecastOf(pace: ReleasePace, remainingTasks: number, from: Date): ReleaseForecast {
  const result = runMonteCarloForecast({ remainingTasks, historyWeeks: pace.historyWeeks, now: from, weeklyBuckets: pace.tasks });
  return { p50: result.p50Date, p85: result.p85Date, historyWeeks: pace.historyWeeks, minWeeks: MIN_FORECAST_HISTORY_WEEKS };
}

/** Прогнозы по номерам релизов. У выпущенного и пустого релиза прогноза нет. */
export async function forecastReleases(
  viewer: Viewer, releases: ReadonlyArray<Pick<ProductRelease, 'id' | 'productId' | 'closedAt' | 'total' | 'closed'>>, now: Date = new Date(),
): Promise<Map<number, ReleaseForecast>> {
  const wanted = releases.filter((r) => !r.closedAt && r.total > 0);
  if (!wanted.length) return new Map();
  const paces = await readPaces(viewer, wanted.map((r) => r.productId), now);
  return new Map(wanted.map((r) => [r.id, forecastOf(paces.get(r.productId)!, r.total - r.closed, now)]));
}
