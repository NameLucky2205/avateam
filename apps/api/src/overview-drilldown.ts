import { pool } from './db.js';
import { amountSql } from './amount-sql.js';
import { DEAL_OUTCOME_SQL } from './deal-stage.js';

export type OverviewList = 'pipeline' | 'conversion' | 'stage' | 'wonDeals' | 'topDeals' | 'deadlines' | 'todayTasks' | 'overdueTasks' | 'myDeals';

export interface OverviewRow {
  id: number;
  title: string;
  statusName: string | null;
  statusColor: string | null;
  dueAt: string | null;
  createdAt: string;
  outcome: 'won' | 'lost' | null;
  data: { amount?: number };
}

export interface OverviewPage {
  rows: OverviewRow[];
  total: number;
  /** null — суммы стадии не заполнены. У скрытого поля ключ отсутствует. */
  sum?: number | null;
  conversion?: { won: number; lost: number; percent: number | null };
}

export function conversionPercent(won: number, lost: number): number | null {
  return won + lost > 0 ? (won / (won + lost)) * 100 : null;
}

/**
 * Итог и страница из одной выборки и одного снимка БД. До LIMIT в ней только
 * ключи, порядок и значения для расчёта. Названия читаются для одной страницы.
 * Сырой r.data не выдаётся даже для «Моего дня».
 */
export async function overviewPage(
  selection: { fromSql: string; params: unknown[] },
  kind: OverviewList,
  page: number,
  limit: number,
  showAmount = false,
): Promise<OverviewPage> {
  const { fromSql, params } = selection;
  const conversion = kind === 'conversion';
  const byDue = kind === 'todayTasks' || kind === 'overdueTasks' || kind === 'deadlines';
  const order = byDue ? 'r.due_at ASC NULLS LAST, r.id DESC'
    : kind === 'topDeals' ? 'r.amount DESC NULLS LAST, r.id DESC' : 'r.id DESC';
  const limitIndex = params.push(limit);
  const offsetIndex = params.push((page - 1) * limit);
  const result = await pool.query(
    `WITH matching AS (
       SELECT r.id, r.due_at,
              ${showAmount ? amountSql() : 'NULL::numeric'} AS amount,
              ${conversion ? DEAL_OUTCOME_SQL : 'NULL::text'} AS outcome
         ${fromSql}
     ), page AS (
       SELECT r.* FROM matching r ORDER BY ${order} LIMIT $${limitIndex} OFFSET $${offsetIndex}
     )
     SELECT SUM(amount)::float AS sum,
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE outcome = 'won')::int AS won,
            COUNT(*) FILTER (WHERE outcome = 'lost')::int AS lost,
            (SELECT json_agg(json_build_object(
               'id', r.id, 'title', rec.title, 'statusName', s.name, 'statusColor', s.color,
               'dueAt', r.due_at, 'createdAt', rec.created_at, 'outcome', r.outcome,
               'data', json_strip_nulls(json_build_object('amount', r.amount))
             ) ORDER BY ${order})
               FROM page r
               JOIN records rec ON rec.id = r.id AND rec.account_id = $1
               LEFT JOIN statuses s ON s.id = rec.status_id) AS items
       FROM matching`,
    params,
  );
  const summary = result.rows[0];
  const sum = kind === 'stage' && summary?.sum == null ? null : Number(summary?.sum ?? 0);
  const won = Number(summary?.won ?? 0);
  const lost = Number(summary?.lost ?? 0);
  return {
    total: Number(summary?.total ?? 0),
    rows: summary?.items ?? [],
    ...(showAmount ? { sum } : {}),
    ...(conversion ? { conversion: { won, lost, percent: conversionPercent(won, lost) } } : {}),
  };
}
