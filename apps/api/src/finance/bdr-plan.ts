// План собственного БДР (GitLab #208): владелец вводит суммы по статьям и
// месяцам в AVATEAM, хранятся в fin_bdr_plan (миграция 0256, RLS по аккаунту).

import { z } from 'zod';
import { currentAccountId, pool } from '../db.js';
import { versionSchema, writePlanCell } from './plan-cell.js';
import type { BdrPlanCell } from './bdr-model.js';

/** Ячейка плана: сумма или null — «стереть план за этот месяц». */
export const bdrPlanCellSchema = z.object({
  year: z.number().int().min(2000).max(2100),
  month: z.number().int().min(1).max(12),
  section: z.enum(['income', 'expense']),
  articleRef: z.string().uuid().transform((s) => s.toLowerCase()),
  articleTitle: z.string().trim().max(300).default(''),
  version: versionSchema,
  revision: z.number().int().positive().max(2_147_483_647).optional(),
  amount: z.number().finite().min(-1e12).max(1e12).nullable(),
});
export type BdrPlanInput = z.infer<typeof bdrPlanCellSchema>;

export async function bdrPlan(year: number): Promise<BdrPlanCell[]> {
  const { rows } = await pool.query(
    `SELECT section, article_ref::text AS "articleRef", article_title AS "articleTitle",
            month, amount::float8 AS amount, extract(epoch from updated_at)::text AS version
       FROM fin_bdr_plan
      WHERE account_id = $1 AND year = $2`,
    [requireAccount(), year],
  );
  return rows as BdrPlanCell[];
}

/** Записать или стереть одну ячейку плана. Возвращает то, что теперь в ячейке. */
export async function saveBdrPlanCell(input: BdrPlanInput, userId: number | null) {
  return writePlanCell('bdr', { ...input, ref: input.articleRef, title: input.articleTitle }, userId);
}

function requireAccount(): number {
  const acc = currentAccountId();
  if (acc == null) throw Object.assign(new Error('Нет контекста аккаунта'), { status: 401 });
  return acc;
}
