// Провал в записи (drill-down): что стоит за числом в ячейке отчёта.
//
// Живёт отдельным модулем от reports.ts: там агрегация, здесь выборка строк.
// Общий код берём оттуда же (buildBase и предикаты осей), поэтому «12» в
// ячейке и длина этого списка не могут разъехаться.
import { pool } from './db.js';
import { runWithActorPermissions } from './permission-context.js';
import type { Viewer } from './records.js';
import {
  buildBase, buildDimension, pushDimensionFieldParam, pushDimensionTimezoneParam,
  type DimensionSql, type ReportConfig, type ReportDimension, type ReportRunOptions,
} from './reports.js';

// ─── Провал в записи (drill-down по ячейке сводной) ──────────────────────────

// Старые запросы получают первую страницу из 200 записей.
type DrillOptions = ReportRunOptions & { page?: number; limit?: number };
const MAX_DRILL_ROWS = 200;

/** Запись под ячейкой: минимум, нужный списку в диалоге. */
export interface ReportDrillRecord {
  id: number;
  title: string;
  objectTypeKey: string;
  objectTypeName: string;
  statusName: string | null;
  statusColor: string | null;
  dueAt: string | null;
  createdAt: string;
}

export interface ReportDrillResult {
  rows: ReportDrillRecord[];
  /** Сколько записей подходит ВСЕГО (может быть больше выданных). */
  total: number;
}

interface DrillRow {
  id: number;
  title: string | null;
  objectTypeKey: string;
  objectTypeName: string;
  statusName: string | null;
  statusColor: string | null;
  dueAt: Date | string | null;
  createdAt: Date | string;
}

function iso(v: Date | string | null): string | null {
  if (v == null) return null;
  return v instanceof Date ? v.toISOString() : String(v);
}

/**
 * Предикат «запись принадлежит этой группе оси».
 *
 * Строится из ТОГО ЖЕ выражения, по которому шла группировка (labelExpr), —
 * поэтому выборка совпадает с ячейкой ровно, включая слияние одноимённых
 * значений. Ключ уходит $-параметром: в SQL из него ничего не встраивается.
 */
function axisPredicate(
  dim: ReportDimension, d: DimensionSql, key: string, params: unknown[]
): string {
  params.push(key);
  // У date-оси ключ — ISO начала периода, а labelExpr — сам date_trunc-бакет.
  const cast = dim.kind === 'date' ? '::timestamptz' : '';
  return `${d.labelExpr} = $${params.length}${cast}`;
}

/**
 * Записи под ячейкой сводной (или под итогом строки/колонки, если задан только
 * один ключ; без ключей — весь набор отчёта).
 *
 * Скоуп, RBAC и пользовательский фильтр берутся из buildBase — тем же кодом,
 * что и агрегация, поэтому «12» в ячейке и длина этого списка не разъезжаются.
 */
export async function drillDownRecords(
  config: ReportConfig,
  viewer: Viewer,
  opts: DrillOptions | undefined,
  rowKey: string | null,
  colKey: string | null
): Promise<ReportDrillResult> {
  const run = () => runWithActorPermissions(viewer.userId, () => drillDownWithPermissions(config, viewer, opts, rowKey, colKey));
  return run();
}

async function drillDownWithPermissions(
  config: ReportConfig, viewer: Viewer, opts: DrillOptions | undefined,
  rowKey: string | null, colKey: string | null,
): Promise<ReportDrillResult> {
  const base = await buildBase(config, viewer, opts);
  const params = base.params;
  let where = base.where;
  const joinParts: string[] = [];

  // Параметры и JOIN'ы добавляем ТОЛЬКО для той оси, ключ которой задан:
  // выражение неиспользуемой оси в запрос не попадёт, а лишний $-параметр
  // Postgres отвергает («bind message supplies N parameters»).
  const dim2 = config.dimension2 ?? null;
  const activeDims: ReportDimension[] = [];
  if (rowKey !== null) activeDims.push(config.dimension);
  if (dim2 && colKey !== null) activeDims.push(dim2);
  const tzParamIdx = pushDimensionTimezoneParam(activeDims, base.timeZone, params);

  if (rowKey !== null) {
    const idx = pushDimensionFieldParam(config.dimension, params, 'строк');
    const d = buildDimension(config.dimension, idx, tzParamIdx);
    if (d.joins) joinParts.push(d.joins);
    where += ` AND ${axisPredicate(config.dimension, d, rowKey, params)}`;
  }

  if (dim2 && colKey !== null) {
    const idx = pushDimensionFieldParam(dim2, params, 'колонок');
    const d = buildDimension(dim2, idx, tzParamIdx);
    if (d.joins && !joinParts.includes(d.joins)) joinParts.push(d.joins);
    where += ` AND ${axisPredicate(dim2, d, colKey, params)}`;
  }

  const joins = joinParts.join(' ');
  const from =
    `FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
       ${joins}
      ${where}`;

  // count(DISTINCT r.id), а не count(*): JOIN исполнителей размножает строки,
  // и запись с двумя исполнителями посчиталась бы дважды.
  const total = Number(
    (await pool.query(`SELECT count(DISTINCT r.id)::int AS n ${from}`, params)).rows[0]?.n ?? 0
  );

  const limit = Math.min(opts?.limit ?? MAX_DRILL_ROWS, MAX_DRILL_ROWS);
  const offset = ((opts?.page ?? 1) - 1) * limit;
  const rows = (await pool.query(
    `SELECT DISTINCT ON (r.id)
            r.id, r.title,
            ot.key AS "objectTypeKey", ot.name AS "objectTypeName",
            s.name AS "statusName", s.color AS "statusColor",
            r.due_at AS "dueAt", r.created_at AS "createdAt"
       ${from}
      ORDER BY r.id DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  )).rows as DrillRow[];

  return {
    total,
    rows: rows.map((r): ReportDrillRecord => ({
      id: Number(r.id),
      title: r.title ?? '',
      objectTypeKey: r.objectTypeKey,
      objectTypeName: r.objectTypeName,
      statusName: r.statusName,
      statusColor: r.statusColor,
      dueAt: iso(r.dueAt),
      createdAt: iso(r.createdAt) ?? '',
    })),
  };
}
