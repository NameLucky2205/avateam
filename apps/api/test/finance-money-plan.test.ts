import { expect, it } from 'vitest';
import { bypassConnect, runWithAccount } from '../src/db.js';
import { moneyPlan, moneyPlanByMonth, moneyPlanCellSchema, saveMoneyPlanCell } from '../src/finance/money-plan.js';
import { fillEmptyPlanCells } from '../src/finance/plan-fill.js';

const SLOW = { timeout: 60000 };
const ITEM = 'aaaaaaaa-0000-4000-8000-0000000000dd';
const OTHER = 'aaaaaaaa-0000-4000-8000-0000000000de';

// План денег (миграция 0266): владелец вводит суммы по статьям ДДС и месяцам;
// «по прошлому году» заполняет только пустые ячейки; чужой аккаунт плана не видит (RLS).
it('план денег: запись, заполнение пустых ячеек, итоги по месяцам и изоляция аккаунтов', SLOW, async () => {
  const c = await bypassConnect();
  let accounts: number[] = [];
  try {
    accounts = (await c.query(
      "INSERT INTO accounts(name) VALUES ('Money plan A'), ('Money plan B') RETURNING id"
    )).rows.map((r) => Number(r.id));
    const [a, b] = accounts;
    await c.query('BEGIN');
    let version: string | null = null;
    const cell = (amount: number | null, month = 3, itemTitle = 'Оплата от покупателей') => moneyPlanCellSchema.parse({
      year: 2027, month, section: 'income', itemRef: ITEM.toUpperCase(), itemTitle, amount, version,
    });
    await runWithAccount(a!, async () => {
      const first = await saveMoneyPlanCell(cell(1_000.555), null);
      expect(first.amount).toBe(1000.56);
      expect(first.version).toMatch(/^\d+\.\d{6}$/);
      await expect(saveMoneyPlanCell(cell(901), null)).rejects.toMatchObject({ status: 409 });
      version = first.version;
      const stale = cell(null);
      const written = await saveMoneyPlanCell(cell(1_000.555), null);
      expect(written.version).not.toBe(version);
      version = written.version;
      await expect(saveMoneyPlanCell(stale, null)).rejects.toMatchObject({ status: 409 });
      await expect(saveMoneyPlanCell({ ...stale, amount: 902 }, null)).rejects.toMatchObject({ status: 409 });
      // Заполнение не трогает введённое: март остаётся 1000,56, апрель и выплата — дописываются.
      expect(await fillEmptyPlanCells('money', 2027, [
        { section: 'income', ref: ITEM, title: 'Оплата от покупателей', month: 3, amount: 999 },
        { section: 'income', ref: ITEM, title: 'Оплата от покупателей', month: 4, amount: 500 },
        { section: 'expense', ref: OTHER, title: 'Зарплата', month: 3, amount: 300 },
      ], null)).toBe(2);
      expect((await moneyPlan(2027)).sort((x, y) => x.month - y.month || x.section.localeCompare(y.section))).toEqual([
        { section: 'expense', articleRef: OTHER, articleTitle: 'Зарплата', month: 3, amount: 300, version: expect.any(String) },
        { section: 'income', articleRef: ITEM, articleTitle: 'Оплата от покупателей', month: 3, amount: 1000.56, version },
        { section: 'income', articleRef: ITEM, articleTitle: 'Оплата от покупателей', month: 4, amount: 500, version: expect.any(String) },
      ]);
      expect([...(await moneyPlanByMonth([2027])).entries()].sort()).toEqual([
        ['2027-03', { income: 1000.56, outcome: 300 }], ['2027-04', { income: 500, outcome: null }],
      ]);
    });
    await runWithAccount(b!, async () => { expect(await moneyPlan(2027)).toEqual([]); });

    await c.query('SAVEPOINT rls');
    await c.query('SET LOCAL ROLE avateam_app');
    await c.query("SELECT set_config('app.current_account',$1,true)", [String(b)]);
    expect((await c.query('SELECT count(*)::int AS n FROM fin_money_plan WHERE item_ref=$1', [ITEM])).rows[0].n).toBe(0);
    await expect(c.query(
      "INSERT INTO fin_money_plan(account_id,year,month,section,item_ref,amount) VALUES ($1,2027,1,'income',$2,1)", [a, ITEM]
    )).rejects.toMatchObject({ code: '42501' });
    await c.query('ROLLBACK TO SAVEPOINT rls');

    await runWithAccount(a!, async () => {
      expect(await saveMoneyPlanCell(cell(null), null)).toEqual({ amount: null, version: null });
      await expect(saveMoneyPlanCell(cell(101), null)).rejects.toMatchObject({ status: 409 });
      expect((await moneyPlan(2027)).filter((x) => x.month === 3 && x.section === 'income')).toEqual([]);
    });
  } finally {
    await c.query('ROLLBACK');
    await c.query('DELETE FROM accounts WHERE id=ANY($1::bigint[])', [accounts]);
    c.release();
  }
});

it('ячейка плана денег: месяц 1–12, раздел поступление/выплата, ссылка 1С, конечная сумма', () => {
  const base = { version: null, year: 2027, month: 1, section: 'expense', itemRef: ITEM, amount: 1 };
  expect(moneyPlanCellSchema.safeParse(base).success).toBe(true);
  for (const bad of [{ version: undefined }, { version: 'old' }, { month: 0 }, { section: 'outcome' }, { itemRef: 'nope' }, { amount: Number.NaN }, { year: 2101 }]) {
    expect(moneyPlanCellSchema.safeParse({ ...base, ...bad }).success).toBe(false);
  }
});
