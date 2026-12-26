import { expect, it } from 'vitest';
import { bypassConnect, runWithAccount } from '../src/db.js';
import { bdrPlan, bdrPlanCellSchema, saveBdrPlanCell } from '../src/finance/bdr-plan.js';

const SLOW = { timeout: 60000 };
const REF = 'aaaaaaaa-0000-4000-8000-0000000000bd';

// План собственного БДР (GitLab #208, миграция 0256): владелец вводит суммы по
// статьям и месяцам; чужой аккаунт их не видит даже без WHERE (RLS).
it('план БДР: запись, перезапись, стирание и изоляция аккаунтов', SLOW, async () => {
  const c = await bypassConnect();
  let accounts: number[] = [];
  try {
    accounts = (await c.query(
      "INSERT INTO accounts(name) VALUES ('BDR plan A'), ('BDR plan B') RETURNING id"
    )).rows.map((r) => Number(r.id));
    const [a, b] = accounts;
    await c.query('BEGIN');
    let version: string | null = null;
    const cell = (amount: number | null, articleTitle = 'Выручка') => bdrPlanCellSchema.parse({
      year: 2026, month: 10, section: 'income', articleRef: REF.toUpperCase(), articleTitle, amount, version,
    });
    await runWithAccount(a!, async () => {
      const first = await saveBdrPlanCell(cell(1_500_000.555), null);
      expect(first.amount).toBe(1_500_000.56);
      expect(first.version).toMatch(/^\d+\.\d{6}$/);
      await expect(saveBdrPlanCell(cell(901), null)).rejects.toMatchObject({ status: 409 });
      version = first.version;
      const stale = cell(null);
      const written = await saveBdrPlanCell(cell(1_500_000.555), null);
      expect(written.version).not.toBe(version);
      version = written.version;
      await expect(saveBdrPlanCell(stale, null)).rejects.toMatchObject({ status: 409 });
      await expect(saveBdrPlanCell({ ...stale, amount: 902 }, null)).rejects.toMatchObject({ status: 409 });
      // Перезапись без названия не стирает сохранённое название статьи.
      const renamed = await saveBdrPlanCell(cell(2_000_000, ''), null);
      expect(renamed.amount).toBe(2_000_000);
      version = renamed.version;
      expect(await bdrPlan(2026)).toEqual([
        { section: 'income', articleRef: REF, articleTitle: 'Выручка', month: 10, amount: 2_000_000, version },
      ]);
    });
    await runWithAccount(b!, async () => { expect(await bdrPlan(2026)).toEqual([]); });

    await c.query('SAVEPOINT rls');
    await c.query('SET LOCAL ROLE avateam_app');
    await c.query("SELECT set_config('app.current_account',$1,true)", [String(b)]);
    expect((await c.query('SELECT count(*)::int AS n FROM fin_bdr_plan WHERE article_ref=$1', [REF])).rows[0].n).toBe(0);
    await expect(c.query(
      "INSERT INTO fin_bdr_plan(account_id,year,month,section,article_ref,amount) VALUES ($1,2026,1,'income',$2,1)", [a, REF]
    )).rejects.toMatchObject({ code: '42501' });
    await c.query('ROLLBACK TO SAVEPOINT rls');

    await runWithAccount(a!, async () => {
      expect(await saveBdrPlanCell(cell(null), null)).toEqual({ amount: null, version: null });
      await expect(saveBdrPlanCell(cell(101), null)).rejects.toMatchObject({ status: 409 });
      expect(await bdrPlan(2026)).toEqual([]);
    });
  } finally {
    await c.query('ROLLBACK');
    await c.query('DELETE FROM accounts WHERE id=ANY($1::bigint[])', [accounts]);
    c.release();
  }
});

it('ячейка плана: месяц 1–12, раздел доход/расход, ссылка 1С, конечная сумма', () => {
  const base = { version: null, year: 2026, month: 1, section: 'expense', articleRef: REF, amount: 1 };
  expect(bdrPlanCellSchema.safeParse(base).success).toBe(true);
  for (const bad of [{ version: undefined }, { version: 'old' }, { month: 13 }, { section: 'profit' }, { articleRef: 'nope' }, { amount: Infinity }, { year: 1999 }]) {
    expect(bdrPlanCellSchema.safeParse({ ...base, ...bad }).success).toBe(false);
  }
});
