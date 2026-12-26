// «Заполнить по прошлому году» для планов владельца (БДР и деньги): факт
// прошлого года ложится в план того же месяца, но только в пустые ячейки —
// то, что владелец уже ввёл, не перезаписывается.

import { z } from 'zod';
import { editDraft } from './plan-guard.js';
import { TABLES, type PlanKind } from './plan-cell.js';

export interface PlanFillCell { section: 'income' | 'expense'; ref: string; title: string; month: number; amount: number }
export const planFillSchema = z.object({
  year: z.number().int().min(2001).max(2100),
  revisions: z.array(z.number().int().positive().max(2_147_483_647)).length(12).optional(),
});

const CHUNK = 1_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ячейки из факта: месяц с оборотом от рубля — сумма в план; без ссылки на статью план не привязать. */
export function fillCells(
  rows: ReadonlyArray<{ section: 'income' | 'expense'; ref: string; title: string; fact: readonly number[] }>,
): PlanFillCell[] {
  return rows
    .filter((r) => UUID.test(r.ref))
    .flatMap((r) => r.fact.flatMap((amount, i) => (Math.abs(amount) >= 1
      ? [{ section: r.section, ref: r.ref.toLowerCase(), title: r.title.slice(0, 300), month: i + 1, amount: Math.round(amount * 100) / 100 }]
      : [])));
}

/** Записать ячейки в пустые места плана года. Возвращает, сколько записано. */
export async function fillEmptyPlanCells(kind: PlanKind, year: number, cells: readonly PlanFillCell[], userId: number | null, revisions?: readonly number[]): Promise<number> {
  const t = TABLES[kind];
  return editDraft(kind, year, null, userId, revisions, async (db, account, touched) => {
    let written = 0;
    for (let i = 0; i < cells.length; i += CHUNK) {
      const { rows } = await db.query<{ month: number }>(
        `INSERT INTO ${t.table} (account_id, year, month, section, ${t.ref}, ${t.title}, amount, updated_by)
         SELECT $1, $2, x.month, x.section, x.ref::uuid, x.title, round(x.amount, 2), $4
           FROM jsonb_to_recordset($3::jsonb) AS x(month int, section text, ref text, title text, amount numeric)
         ON CONFLICT DO NOTHING RETURNING month`,
        [account, year, JSON.stringify(cells.slice(i, i + CHUNK)), userId],
      );
      for (const row of rows) touched.add(row.month);
      written += rows.length;
    }
    return written;
  });
}
