// Именованные метрики отчётов: определение агрегата, на которое ССЫЛАЮТСЯ
// отчёты (reports.config.metricId), а не копируют его в себя.
//
// Смысл ссылки — в распространении: уточнили правило «выигранная сделка» один
// раз, и все отчёты стали считать по новому. Копия дала бы разъезжающиеся
// цифры при первом же уточнении.
import { z } from 'zod';
import { pool } from './db.js';
import { accountId } from './metamodel.js';
import { metricSchema, visibleReportDefinitions, type ReportMetric } from './reports.js';
import type { Role } from './auth/sessions.js';

/** Определение метрики: агрегат и (опционально) собственный фильтр. */
export interface ReportMetricDef {
  id: number;
  name: string;
  /** Тип объекта, к которому применима; null — к любому. */
  objectTypeKey: string | null;
  metric: ReportMetric;
  /** Filter DSL: применяется ДОПОЛНИТЕЛЬНО к фильтру отчёта (логическое И). */
  filter?: unknown;
  createdAt: string;
}

export const reportMetricInputSchema = z.object({
  name: z.string().min(1).max(120),
  objectTypeKey: z.string().min(1).nullable().optional(),
  metric: metricSchema,
  filter: z.unknown().optional(),
});
export type ReportMetricInput = z.infer<typeof reportMetricInputSchema>;

interface MetricRow {
  id: number;
  name: string;
  objectTypeKey: string | null;
  config: { metric?: ReportMetric; filter?: unknown } | null;
  createdAt: Date | string;
}

function toDef(row: MetricRow): ReportMetricDef {
  const cfg = row.config ?? {};
  return {
    id: Number(row.id),
    name: row.name,
    objectTypeKey: row.objectTypeKey,
    metric: cfg.metric ?? { kind: 'count' },
    ...(cfg.filter === undefined ? {} : { filter: cfg.filter }),
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  };
}

const SELECT_COLUMNS =
  `id, name, object_type_key AS "objectTypeKey", config, created_at AS "createdAt"`;

/** Справочник доступных роли метрик аккаунта. */
export async function listReportMetrics(role: Role = 'member'): Promise<ReportMetricDef[]> {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT ${SELECT_COLUMNS} FROM report_metrics WHERE account_id = $1 ORDER BY name`,
    [acc]
  )).rows as MetricRow[];
  return [...await visibleReportDefinitions(rows.map(toDef), role)];
}

/**
 * Одна метрика аккаунта или null. Используется при выполнении отчёта:
 * отсутствие — это не «считай как раньше», а ошибка (см. resolveConfig).
 */
export async function getReportMetric(id: number, role: Role = 'member'): Promise<ReportMetricDef | null> {
  const acc = await accountId();
  const row = (await pool.query(
    `SELECT ${SELECT_COLUMNS} FROM report_metrics WHERE id = $1 AND account_id = $2`,
    [id, acc]
  )).rows[0] as MetricRow | undefined;
  if (!row) return null;
  const def = toDef(row);
  return (await visibleReportDefinitions([def], role)).has(def) ? def : null;
}

export async function createReportMetric(
  input: ReportMetricInput, createdBy: number | null
): Promise<ReportMetricDef> {
  const acc = await accountId();
  const config = {
    metric: input.metric,
    ...(input.filter === undefined ? {} : { filter: input.filter }),
  };
  try {
    const row = (await pool.query(
      `INSERT INTO report_metrics (account_id, name, object_type_key, config, created_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING ${SELECT_COLUMNS}`,
      [acc, input.name.trim(), input.objectTypeKey ?? null, JSON.stringify(config), createdBy]
    )).rows[0] as MetricRow;
    return toDef(row);
  } catch (e) {
    // UNIQUE (account_id, name): одноимённые метрики сделали бы выбор в
    // конструкторе неоднозначным, поэтому отвечаем понятной 409, а не 500.
    if ((e as { code?: string }).code === '23505') {
      throw Object.assign(new Error('Метрика с таким названием уже есть'), { status: 409 });
    }
    throw e;
  }
}

/** Удалить метрику аккаунта. Чужие/несуществующие — no-op, как у отчётов. */
export async function deleteReportMetric(id: number): Promise<void> {
  const acc = await accountId();
  await pool.query('DELETE FROM report_metrics WHERE id = $1 AND account_id = $2', [id, acc]);
}
