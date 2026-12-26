import { expect, it } from 'vitest';
import { bypassConnect, pool, runWithAccount } from '../src/db.js';
import { assertAssignableUsers } from '../src/assignee-validation.js';
import { addAssignee, createRecord } from '../src/records.js';
import { planningTools } from '../src/mcp/planning.js';
import { listTags } from '../src/tags.js';

const SLOW = { timeout: 60000 };
it('GitLab #184/#182/#134: блокировки сотрудников, видимость меток и закрытые страницы', SLOW, async () => {
  const c = await bypassConnect();
  const original = pool.query;
  pool.query = c.query.bind(c) as typeof pool.query;
  try {
    await c.query('BEGIN');
    await runWithAccount(1, async () => {
      const mark = `BACKLOG${Date.now()}`;
      const person = async (status: string) => Number((await c.query(
        `INSERT INTO users(account_id,login,name,role,status,kind) VALUES(1,$1,$1,'member',$2,'staff') RETURNING id`, [mark+status, status]
      )).rows[0].id);
      const member = await person('active');
      const blocked = await person('blocked');
      const admin = Number((await c.query("SELECT id FROM users WHERE account_id=1 AND role IN ('owner','admin') ORDER BY id LIMIT 1")).rows[0].id);
      const type = Number((await c.query("SELECT id FROM object_types WHERE account_id=1 AND key='task'")).rows[0].id);
      // Режим own: агрегат обязан учитывать те же права, что список записей.
      await c.query(`INSERT INTO object_permissions(account_id,object_type_id,role,can_view,row_scope)
        VALUES(1,$1,'member',true,'own') ON CONFLICT(object_type_id,role) DO UPDATE SET can_view=true,row_scope='own'`,[type]);
      const tag = mark+'tag';
      await c.query('INSERT INTO tags(account_id,name) VALUES(1,$1)',[tag]);
      const rec = async (author: number, deleted: boolean) => Number((await c.query(
        `INSERT INTO records(account_id,object_type_id,title,author_id,data,deleted_at)
         VALUES(1,$1,$2,$3,$4::jsonb,CASE WHEN $5 THEN now() END) RETURNING id`,[type,mark,author,JSON.stringify({tags:[tag]}),deleted]
      )).rows[0].id);
      const own = await rec(member,false);
      await rec(admin,false);
      await rec(member,true);
      const viewer = {userId:member,role:'member' as const,isStaff:true};
      expect((await listTags(viewer)).find(t=>t.name===tag)?.usage).toBe(1);
      expect((await listTags({userId:admin,role:'admin',isStaff:true})).find(t=>t.name===tag)?.usage).toBe(3);

      await expect(assertAssignableUsers(1,[blocked])).rejects.toMatchObject({status:400});
      await expect(addAssignee(own,blocked,'assignee',admin)).rejects.toMatchObject({status:400});
      await expect(createRecord({objectTypeKey:'task',title:mark,assigneeIds:[blocked],dueAt:'2026-12-01T00:00:00Z'},admin)).rejects.toMatchObject({status:400});
      await expect(planningTools.find(t=>t.name==='set_assignees')!.handler(
        {recordId:own,userIds:[member,blocked]}, {userId:admin,role:'admin',isStaff:true}
      )).rejects.toMatchObject({status:400});
      expect(Number((await c.query('SELECT count(*) FROM record_assignees WHERE record_id=$1',[own])).rows[0].count)).toBe(0);

      for (const title of ['Доступы','Доступы для сотрудников','Тестовый LDAP','Тестовый стенд','Реестр "Клиент -> Версия"']) {
        const page = (await c.query(`INSERT INTO dev_wiki_pages(account_id,title,blocks) VALUES(1,$1,'[]') RETURNING id,admin_only`,[title])).rows[0];
        expect(page.admin_only).toBe(true);
        await c.query('UPDATE dev_wiki_pages SET admin_only=false WHERE id=$1',[page.id]);
        expect((await c.query('SELECT admin_only FROM dev_wiki_pages WHERE id=$1',[page.id])).rows[0].admin_only).toBe(true);
      }
      const page = (await c.query(`INSERT INTO dev_wiki_pages(account_id,title,blocks) VALUES(1,'Открытый регламент','[]') RETURNING id,admin_only`)).rows[0];
      expect(page.admin_only).toBe(false);
      await c.query("UPDATE dev_wiki_pages SET title='Доступы для сотрудников' WHERE id=$1",[page.id]);
      expect((await c.query('SELECT admin_only FROM dev_wiki_pages WHERE id=$1',[page.id])).rows[0].admin_only).toBe(true);
    });
  } finally {
    await c.query('ROLLBACK');
    pool.query = original;
    c.release();
  }
});
