import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { bypassQuery, pool, runWithAccount } from '../src/db.js';
import { planCommand, planControl } from '../src/finance/plan-control.js';
import { writePlanCell } from '../src/finance/plan-cell.js';
import { fillEmptyPlanCells } from '../src/finance/plan-fill.js';

type Command = ReturnType<typeof planCommand.parse>;
const year = 2027;
const reason = 'Пересмотр плана';
const base = { year, month: 1, section: 'income' as const, title: 'Поступления', amount: 0, version: null };
const everyone = (userId: number) => ({ userId, edit: true, approve: true, control: true, hasOtherApprover: true });

it('проверяет период, причину и отбрасывает непредусмотренные поля решения', () => {
  const cmd = { kind: 'money', month: 1, year, action: 'submit', token: 'a'.repeat(64), version: 0 };
  expect(planCommand.parse(cmd).reason).toBe('');
  for (const bad of [{ year: 1999 }, { month: 0 }, { action: 'close', reason: '  ' }, { actor: 4 },
    { reason: 'я'.repeat(501) }, { token: 'x' }, { version: -1 }, { action: 'skip' }, { hasOtherApprover: true }]) {
    expect(planCommand.safeParse({ ...cmd, ...bad }).success).toBe(false);
  }
});

for (const kind of ['bdr', 'money'] as const) {
  it(`${kind}: независимые решения, версии, закрытие месяца и журнал`, { timeout: 60_000 }, async () => {
    const name = `Бюджет ${randomUUID()}`;
    const ids = (await bypassQuery('INSERT INTO accounts(name) VALUES ($1),($2) RETURNING id', [name, name + ' Б']))
      .rows.map((r) => Number(r.id));
    const account = ids[0]!;
    try {
      const users = await bypassQuery(
        `INSERT INTO users (account_id,login,name,role) SELECT $1, $2 || i, 'Тест', 'member'
           FROM generate_series(1,4) i RETURNING id`, [account, randomUUID()]);
      const actor = (i: number) => everyone(Number(users.rows[i].id));
      const author = actor(0), editor = actor(1), reviewer = actor(2), controller = actor(3);
      const single = { ...editor, hasOtherApprover: false };
      const key = { kind, year };
      const get = async (viewer = editor) => (await planControl(key, viewer)).months[0]!;
      const command = (current: Awaited<ReturnType<typeof get>>, action: Command['action']) =>
        ({ ...key, action, reason, month: 1, version: current.version, token: current.token });
      const cell = { ...base, ref: randomUUID() };
      await runWithAccount(account, async () => {
        const empty = await get();
        expect(empty.actions).toEqual([]);
        expect(await fillEmptyPlanCells(kind, year, [cell], author.userId)).toBe(1);
        const first = await get();
        expect(first).toMatchObject({ cells: 1, income: '0.00', actions: ['submit'] });
        const version = first.versions[0]!.version;
        const updated = await writePlanCell(kind, { ...cell, amount: 2.15, version }, editor.userId);
        await expect(planControl(command(first, 'submit'), editor)).rejects.toMatchObject({ status: 409 });
        const send = command(await get(), 'submit');
        await expect(planControl(send, { ...editor, edit: false })).rejects.toMatchObject({ status: 403 });
        expect(await get(single)).toMatchObject({ actions: [], hasOtherApprover: false });
        await expect(planControl(send, single)).rejects.toMatchObject({ status: 403 });
        expect(await get(single)).toMatchObject({ state: 'draft', version: 0, history: [] });
        // Два одинаковых запроса оставляют одно событие.
        await Promise.all([planControl(send, editor), planControl(send, editor)]);
        const submitted = await get();
        expect(submitted).toMatchObject({ state: 'submitted', income: '2.15', version: 1, revision: 1 });
        expect(submitted.history).toHaveLength(1);
        // Переключение на персональный доступ сохраняет историю, точный повтор и возврат.
        const replay = await planControl(send, single);
        expect(replay.months[0]).toMatchObject({ state: 'submitted', actions: ['return'], history: submitted.history });
        const approve = command(submitted, 'approve');
        for (const user of [author, editor, single, { ...reviewer, approve: false }]) {
          await expect(planControl(approve, user)).rejects.toMatchObject({ status: 403 });
        }
        await expect(writePlanCell(kind, { ...cell, amount: null, version: updated.version }, editor.userId))
          .rejects.toMatchObject({ status: 409 });
        await expect(fillEmptyPlanCells(kind, year, [{ ...cell, month: 3 }], editor.userId))
          .rejects.toMatchObject({ status: 409 });
        await writePlanCell(kind, { ...cell, month: 2 }, author.userId);
        await writePlanCell(kind === 'money' ? 'bdr' : 'money', cell, editor.userId);
        await planControl(approve, reviewer);
        await expect(planControl(command(submitted, 'return'), reviewer)).rejects.toMatchObject({ status: 409 });
        const close = command(await get(), 'close');
        await expect(planControl(close, { ...controller, control: false })).rejects.toMatchObject({ status: 403 });
        await planControl(close, controller);
        expect((await get()).actions).toEqual(['requestReopen']);
        const closed = await get(single);
        expect(closed).toMatchObject({ state: 'closed', actions: [], hasOtherApprover: false });
        await expect(planControl(command(closed, 'requestReopen'), single)).rejects.toMatchObject({ status: 403 });
        expect(await get(single)).toEqual(closed);
        await planControl(command(await get(), 'requestReopen'), controller);
        const deny = command(await get(), 'denyReopen');
        await expect(planControl(deny, controller)).rejects.toMatchObject({ status: 403 });
        await planControl(deny, reviewer);
        await planControl(command(await get(), 'requestReopen'), controller);
        const reopen = command(await get(), 'reopen');
        await expect(planControl(reopen, controller)).rejects.toMatchObject({ status: 403 });
        await planControl(reopen, reviewer);
        expect((await get()).state).toBe('approved');
        await planControl(command(await get(), 'revise'), editor);
        expect(await get()).toMatchObject({ state: 'draft', revision: 2 });
        const stale = { ...cell, amount: 6, version: updated.version };
        await expect(writePlanCell(kind, stale, author.userId)).rejects.toMatchObject({ status: 409 });
        await expect(writePlanCell(kind, { ...stale, revision: 1, amount: null }, author.userId))
          .rejects.toMatchObject({ status: 409 });
        const fill = [{ ...cell, month: 3 }];
        await expect(fillEmptyPlanCells(kind, year, fill, author.userId, Array(12).fill(1)))
          .rejects.toMatchObject({ status: 409 });
        const revisions = (await planControl(key, editor)).months.map((m) => m.revision);
        expect(await fillEmptyPlanCells(kind, year, fill, author.userId, revisions)).toBe(1);
        await writePlanCell(kind, { ...stale, revision: 2 }, author.userId);
        await planControl(command(await get(), 'submit'), editor);
        await planControl(command(await get(), 'return'), single);
        expect(await get()).toMatchObject({ state: 'draft', revision: 3, version: 10 });
        const snapshots = await pool.query(
          `SELECT snapshot->0->>'amount' AS amount FROM fin_plan_events
           WHERE account_id=$1 AND snapshot IS NOT NULL ORDER BY version`, [account]);
        expect(snapshots.rows).toEqual([{ amount: '2.15' }, { amount: '6.00' }]);
      });
      await runWithAccount(ids[1]!, async () => {
        expect(await get()).toMatchObject({ version: 0, cells: 0, history: [] });
        expect((await pool.query('SELECT month FROM fin_plan_events WHERE account_id=$1', [account])).rows).toEqual([]);
      });
    } finally {
      await bypassQuery('DELETE FROM users WHERE account_id=$1', [account]);
      await bypassQuery('DELETE FROM accounts WHERE id=ANY($1::bigint[])', [ids]);
    }
  });
}
