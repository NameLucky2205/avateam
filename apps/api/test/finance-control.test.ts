import { expect, it } from 'vitest';
import { bypassConnect, pool, runWithAccount } from '../src/db.js';
import { controlReviews, reviewSchema, saveReview } from '../src/finance/control-review.js';
import { payrollLabels, setPayrollLabel } from '../src/finance/payroll-classification.js';

const SLOW = { timeout: 60000 };

// Одна транзакция в изолированной тестовой базе. Изменения всегда откатываются.
it('контроль сохраняет результаты в ERP, проверяет версию и разделяет аккаунты', SLOW, async () => {
  const c = await bypassConnect();
  const original = pool.query;
  pool.query = c.query.bind(c) as typeof pool.query;
  try {
    await c.query('BEGIN');
    const accounts = (await c.query("INSERT INTO accounts(name) VALUES ('Контроль A'),('Контроль Б') RETURNING id")).rows;
    const a = Number(accounts[0].id), b = Number(accounts[1].id);
    const user = await c.query("INSERT INTO users (account_id,login,name,role) VALUES ($1,$2,'Проверка','owner') RETURNING id",
      [a, 'control-' + a]);
    const viewer = { role: 'owner' as const, isStaff: true, userId: Number(user.rows[0].id) };
    const input = reviewSchema.parse({
      month: '2025-10', id: 'b'.repeat(64), status: 'in_progress', comment: 'Сверим счёт', version: null,
    });
    const kind = { month: input.month, code: '0'.repeat(12), classification: 'bonus' as const, previous: null };

    await runWithAccount(a, async () => {
      const first = await saveReview(input, viewer);
      expect(first).toMatchObject({ status: 'in_progress', version: '1', hasTask: false, taskId: null });
      await expect(saveReview(input, viewer)).rejects.toMatchObject({ status: 409 });
      const done = await saveReview({ ...input, status: 'done', version: first.version }, viewer);
      expect(done).toMatchObject({ status: 'done', version: '2' });
      await expect(saveReview({ ...input, version: first.version }, viewer)).rejects.toMatchObject({ status: 409 });
      expect(await controlReviews(input.month, [input.id], viewer)).toEqual({ [input.id]: done });
      expect(await controlReviews(input.month, ['c'.repeat(64)], viewer)).toEqual({});
      await setPayrollLabel(kind, viewer.userId);
      await expect(setPayrollLabel(kind, viewer.userId)).rejects.toMatchObject({ status: 409 });
      expect((await payrollLabels()).get(kind.code)).toBe('bonus');
    });
    await runWithAccount(b, async () => {
      expect(await controlReviews(input.month, [input.id], viewer)).toEqual({});
      expect((await payrollLabels()).size).toBe(0);
    });
    await c.query('SAVEPOINT rls');
    await c.query('SET LOCAL ROLE avateam_app');
    await c.query("SELECT set_config('app.current_account',$1,true)", [String(b)]);
    for (const table of ['fin_control_reviews', 'fin_payroll_types']) {
      expect((await c.query('SELECT 1 FROM ' + table + ' WHERE account_id=$1', [a])).rows).toHaveLength(0);
    }
    await c.query('ROLLBACK TO SAVEPOINT rls');
    await runWithAccount(a, async () => {
      await setPayrollLabel({ ...kind, previous: 'bonus', classification: 'other' }, viewer.userId);
      await setPayrollLabel({ ...kind, previous: 'other', classification: null }, viewer.userId);
      expect((await payrollLabels()).size).toBe(0);
    });
  } finally {
    try { await c.query('ROLLBACK'); } finally { pool.query = original; c.release(); }
  }
});
