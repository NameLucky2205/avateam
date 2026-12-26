/**
 * «Следующий шаг» по письму на живой базе (GitLab #177): открытая задача даёт
 * отметку «ждёт» только в своём ящике; закрытая и удалённая — не дают.
 */
import assert from 'node:assert/strict';
import { it } from 'vitest';
import { pool, bypassConnect, runWithAccount } from '../db.js';
import { openNextSteps, rememberNextStep } from '../email/next-steps.js';

it('отметка «ждёт» есть, пока задача открыта, и только у владельца ящика', async () => {
  const c = await bypassConnect(); const original = pool.query; pool.query = c.query.bind(c);
  try {
    await c.query('BEGIN');
    const tag = 'next-step-' + Date.now();
    const user = async (suffix: string): Promise<number> => Number((await c.query(
      "INSERT INTO users(account_id,login,name,role) VALUES(1,$1,$2,'owner') RETURNING id", [tag + suffix, 'Имя ' + suffix])).rows[0].id);
    const me = await user('me'); const other = await user('other');
    const box = Number((await c.query('INSERT INTO email_mailboxes(account_id,user_id,email_address) VALUES(1,$1,$2) RETURNING id', [me, tag + '@test.invalid'])).rows[0].id);
    const mail = async (): Promise<number> => Number((await c.query(
      `INSERT INTO email_messages(account_id,mailbox_id,folder,direction,from_email,subject,body_text,sent_at)
       VALUES(1,$1,'inbox','in','client@test.invalid',$2,'текст',now()) RETURNING id`, [box, tag])).rows[0].id);
    const task = async (title: string, due: string): Promise<number> => {
      const id = Number((await c.query(
        `INSERT INTO records(account_id,object_type_id,title,data,author_id,due_at)
         VALUES(1,(SELECT id FROM object_types WHERE account_id=1 AND key='task'),$1,'{}'::jsonb,$2,$3) RETURNING id`, [tag + title, me, due])).rows[0].id);
      await c.query("INSERT INTO record_assignees(record_id,user_id,role) VALUES($1,$2,'assignee')", [id, me]);
      return id;
    };
    const first = await mail(); const second = await mail();
    const later = await task('later', '2026-12-10T15:00:00Z'); const sooner = await task('sooner', '2026-12-01T15:00:00Z');
    const removed = await task('removed', '2026-11-30T15:00:00Z');

    await c.query('SET LOCAL ROLE avateam_app'); await c.query("SET LOCAL app.current_account='1'");
    await runWithAccount(1, async () => {
      const viewer = { userId: me, role: 'owner' as const, isStaff: true };
      await rememberNextStep(c, 1, first, later, me);
      await rememberNextStep(c, 1, first, sooner, me);
      await rememberNextStep(c, 1, first, sooner, me); // повтор не дублирует
      await rememberNextStep(c, 1, second, removed, me);
      await c.query('UPDATE records SET deleted_at=now() WHERE id=$1', [removed]);

      const steps = await openNextSteps(viewer, [first, second]);
      // По письму — ближайший по сроку шаг; удалённая задача отметки не даёт.
      assert.deepEqual(steps.map(s => [s.messageId, s.recordId, s.title, s.assigneeName]), [[first, sooner, tag + 'sooner', 'Имя me']]);
      assert.equal(steps[0]!.dueAt, '2026-12-01T15:00:00.000Z');
      // Чужой ящик: отметок нет, даже зная номера писем.
      assert.deepEqual(await openNextSteps({ userId: other, role: 'owner', isStaff: true }, [first, second]), []);
      assert.deepEqual(await openNextSteps(viewer, []), []);
    });
  } finally { await c.query('ROLLBACK'); pool.query = original; c.release(); }
}, 60000);
