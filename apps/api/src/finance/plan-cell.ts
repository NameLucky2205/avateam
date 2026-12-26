import { z } from 'zod';
import { editDraft } from './plan-guard.js';

/** Таблицы планов: имена колонок разные, остальное одинаково (миграции 0256 и 0266). */
export const TABLES = {
  bdr: { table: 'fin_bdr_plan', ref: 'article_ref', title: 'article_title' },
  money: { table: 'fin_money_plan', ref: 'item_ref', title: 'item_title' },
} as const;
export type PlanKind = keyof typeof TABLES;

/** Храним микросекунды PostgreSQL строкой, без потери точности в Date. */
export const versionSchema = z.string().regex(/^\d{1,15}\.\d{6}$/).nullable();
interface PlanWrite {
  year: number; month: number; section: 'income' | 'expense'; ref: string; title: string;
  amount: number | null; version: string | null; revision?: number;
}

function conflict(): never {
  throw Object.assign(new Error('Ячейку уже изменили. Обновите отчёт и сравните суммы перед повторной записью.'), { status: 409 });
}

/** Только пустую ячейку можно создать без версии. Устаревший UPDATE не может создать удалённую строку. */
export async function writePlanCell(kind: PlanKind, cell: PlanWrite, userId: number | null) {
  return editDraft(kind, cell.year, cell.month, userId, cell.revision, async (db, account, touched) => {
    touched.add(cell.month);
    const t = TABLES[kind];
    const key = [account, cell.year, cell.month, cell.section, cell.ref];
    const version = 'extract(epoch from updated_at)::text';
    const match = `account_id = $1 AND year = $2 AND month = $3 AND section = $4 AND ${t.ref} = $5 AND ${version} = $6`;
    if (cell.amount === null) {
      if (cell.version === null) return conflict();
      const result = await db.query(`DELETE FROM ${t.table} WHERE ${match}`, [...key, cell.version]);
      if (result.rowCount !== 1) return conflict();
      return { amount: null, version: null };
    }

    const returning = `RETURNING amount::float8 AS amount, ${version} AS version`;
    const values = [cell.title, cell.amount, userId];
    const result = cell.version === null
      ? await db.query(
        `INSERT INTO ${t.table} (account_id, year, month, section, ${t.ref}, ${t.title}, amount, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, round($7::numeric, 2), $8, clock_timestamp())
         ON CONFLICT DO NOTHING ${returning}`, [...key, ...values])
      : await db.query(
        `UPDATE ${t.table}
            SET ${t.title} = coalesce(nullif($7, ''), ${t.title}), amount = round($8::numeric, 2), updated_by = $9,
                updated_at = greatest(clock_timestamp(), updated_at + interval '1 microsecond')
          WHERE ${match} ${returning}`, [...key, cell.version, ...values]);
    if (result.rowCount !== 1) return conflict();
    return result.rows[0] as { amount: number; version: string };
  });
}
