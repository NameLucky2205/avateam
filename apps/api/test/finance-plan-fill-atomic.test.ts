import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { bypassQuery, pool, runWithAccount } from '../src/db.js';
import { TABLES } from '../src/finance/plan-cell.js';
import { fillEmptyPlanCells, type PlanFillCell } from '../src/finance/plan-fill.js';

for (const kind of ['bdr', 'money'] as const) {
  it(`план ${kind}: ошибка во второй тысяче не оставляет частично заполненный год`, { timeout: 60_000 }, async () => {
    const name = `Проверка заполнения плана ${randomUUID()}`;
    const { rows } = await bypassQuery('INSERT INTO accounts(name) VALUES ($1) RETURNING id', [name]);
    const id = Number(rows[0].id);
    try {
      await runWithAccount(id, async () => {
        const cell = (): PlanFillCell => ({
          section: 'income', ref: randomUUID(), title: 'Выручка', month: 8, amount: 125.25,
        });
        const manual = { ...cell(), amount: 0 };
        const fill = (cells: PlanFillCell[]) => fillEmptyPlanCells(kind, 2027, cells, null);
        const summary = async () => (await pool.query(
          `SELECT count(*)::int AS n, sum(amount)::float8 AS total FROM ${TABLES[kind].table}
           WHERE account_id = $1 AND year = 2027`, [id],
        )).rows[0];

        expect(await fill([manual])).toBe(1);
        const first = Array.from({ length: 1_000 }, cell);
        await expect(fill([...first, { ...cell(), month: 13 }])).rejects.toMatchObject({ code: '23514' });
        expect(await summary()).toEqual({ n: 1, total: 0 });

        const valid = [...first, cell(), { ...manual, amount: 400 }];
        expect(await fill(valid)).toBe(1_001);
        expect(await fill(valid)).toBe(0);
        expect(await summary()).toEqual({ n: 1_002, total: 125.25 * 1_001 });
      });
    } finally {
      await bypassQuery('DELETE FROM accounts WHERE id = $1 AND name = $2', [id, name]);
    }
  });
}
