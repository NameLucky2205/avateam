// План по деньгам владельца («План денег»): суммы поступлений и выплат по
// статьям ДДС 1С и месяцам, хранятся в fin_money_plan (миграция 0266, RLS по
// аккаунту). Устроен как план БДР: ячейки того же вида, другая таблица.

import { z } from 'zod';
import { currentAccountId, pool } from '../db.js';
import { versionSchema, writePlanCell } from './plan-cell.js';
import type { BdrPlanCell } from './bdr-model.js';

/** Ячейка плана: сумма или null — «стереть план за этот месяц». Раздел expense — выплата. */
export const moneyPlanCellSchema = z.object({
  year: z.number().int().min(2000).max(2100),
  month: z.number().int().min(1).max(12),
  section: z.enum(['income', 'expense']),
  itemRef: z.string().uuid().transform((s) => s.toLowerCase()),
  itemTitle: z.string().trim().max(300).default(''),
  version: versionSchema,
  revision: z.number().int().positive().max(2_147_483_647).optional(),
  amount: z.number().finite().min(-1e12).max(1e12).nullable(),
});
export type MoneyPlanInput = z.infer<typeof moneyPlanCellSchema>;

/** Ячейки плана за год — в виде ячеек БДР: статья здесь — статья ДДС. */
export async function moneyPlan(year: number): Promise<BdrPlanCell[]> {
  const { rows } = await pool.query(
    `SELECT section, item_ref::text AS "articleRef", item_title AS "articleTitle", month, amount::float8 AS amount, extract(epoch from updated_at)::text AS version
       FROM fin_money_plan
      WHERE account_id = $1 AND year = $2`,
    [requireAccount(), year],
  );
  return rows as BdrPlanCell[];
}

/** План по месяцам: «ГГГГ-ММ» → поступления и выплаты; null — по этому разделу месяц не планировали. */
export async function moneyPlanByMonth(years: readonly number[]): Promise<Map<string, { income: number | null; outcome: number | null }>> {
  const { rows } = await pool.query(
    `SELECT year, month, section, sum(amount)::float8 AS amount
       FROM fin_money_plan
      WHERE account_id = $1 AND year = ANY($2::int[])
      GROUP BY year, month, section`,
    [requireAccount(), [...years]],
  );
  const out = new Map<string, { income: number | null; outcome: number | null }>();
  for (const r of rows as Array<{ year: number; month: number; section: 'income' | 'expense'; amount: number }>) {
    const key = `${r.year}-${String(r.month).padStart(2, '0')}`;
    const cur = out.get(key) ?? { income: null, outcome: null };
    out.set(key, r.section === 'income' ? { ...cur, income: r.amount } : { ...cur, outcome: r.amount });
  }
  return out;
}

/** Записать или стереть одну ячейку плана. Возвращает то, что теперь в ячейке. */
export async function saveMoneyPlanCell(input: MoneyPlanInput, userId: number | null) {
  return writePlanCell('money', { ...input, ref: input.itemRef, title: input.itemTitle }, userId);
}

function requireAccount(): number {
  const acc = currentAccountId();
  if (acc == null) throw Object.assign(new Error('Нет контекста аккаунта'), { status: 401 });
  return acc;
}
