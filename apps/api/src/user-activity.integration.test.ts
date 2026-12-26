import { expect, it } from 'vitest';
import { pool, runWithAccount } from './db.js';
import { getUserActivity, listUserPresence, recordPresence } from './user-activity.js';
import type { SessionUser } from './auth/sessions.js';

it('presence, history, isolation, pagination and logout survive real SQL under RLS (rollback)', { timeout: 60000 }, async () => {
  await runWithAccount(1, async () => {
    const db = await pool.connect();
    await db.query('BEGIN');
    try {
      const role = (await db.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user')).rows[0];
      expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
      const mark = `activity-test-${Date.now()}`;
      const userId = (await db.query("INSERT INTO users(account_id,login,name) VALUES(1,$1,'Activity test') RETURNING id", [mark])).rows[0].id;
      const sessionId = (await db.query("INSERT INTO sessions(account_id,user_id,token_hash,expires_at) VALUES(1,$1,$2,now()+interval '1 day') RETURNING id", [userId,mark])).rows[0].id;
      const auth: SessionUser = { sessionId,accountId:1,userId,login:mark,name:mark,role:'admin',isStaff:true };
      const ownPresence = async () => (await listUserPresence(auth, db)).find(p => p.userId === userId);
      // Техническая last_seen_at только что обновилась, но человек ещё не активен.
      expect((await ownPresence()).online).toBe(false);
      await recordPresence(auth,{ view:'admin',idleSeconds:75 },db);
      expect(await ownPresence()).toMatchObject({ online:true, via:'browser' });
      const age = (await db.query('SELECT extract(epoch FROM now()-last_active_at)::float AS age FROM users WHERE id=$1',[userId])).rows[0].age;
      expect(age).toBeGreaterThanOrEqual(74);
      await recordPresence(auth,{ view:'admin',idleSeconds:75 },db);
      expect((await db.query('SELECT count(*)::int AS n FROM user_activity_events WHERE user_id=$1',[userId])).rows[0].n).toBe(1);
      await db.query("INSERT INTO auth_audit(account_id,login,event,details) VALUES(1,$1,'login_success',$2)",[mark,JSON.stringify({userId})]);
      await db.query("INSERT INTO domain_events(account_id,aggregate_type,aggregate_id,type,actor_id,payload) VALUES(1,'record',0,'record.updated',$1,'{\"secret\":\"must not leak\"}')",[userId]);
      const report = await getUserActivity(auth,userId,{ days:30,kind:'all',page:1 },db);
      expect(report.summary).toMatchObject({ loginCount:1,viewCount:1,actionCount:1,activeDays:1 });
      expect(JSON.stringify(report)).not.toContain('must not leak');
      expect(report.sessions).toHaveLength(1);
      await db.query("INSERT INTO user_activity_events(account_id,user_id,view_key) SELECT 1,$1,'task' FROM generate_series(1,55)",[userId]);
      const first = await getUserActivity(auth,userId,{days:30,kind:'navigation',page:1},db);
      const second = await getUserActivity(auth,userId,{days:30,kind:'navigation',page:2},db);
      expect(first.items).toHaveLength(50); expect(first.hasMore).toBe(true);
      expect(second.items).toHaveLength(6); expect(second.hasMore).toBe(false);
      expect(new Set([...first.items,...second.items].map(e=>e.id)).size).toBe(56);
      await expect(getUserActivity({...auth,role:'member'},userId,{days:30,kind:'all',page:1},db)).rejects.toMatchObject({status:403});
      await db.query("SET LOCAL app.current_account='0'");
      expect((await db.query('SELECT * FROM user_activity_events WHERE user_id=$1',[userId])).rows).toHaveLength(0);
      await expect(getUserActivity(auth,userId,{days:30,kind:'all',page:1},db)).rejects.toMatchObject({status:404});
      await db.query("SET LOCAL app.current_account='1'");
      await db.query('DELETE FROM sessions WHERE id=$1',[sessionId]);
      expect((await ownPresence()).online).toBe(false);
      expect((await ownPresence()).lastActiveAt).not.toBeNull();
      // Агент без вкладки: запрос по ключу за 5 минут — «в сети» через API, старше — нет.
      const keyId = (await db.query("INSERT INTO api_keys(account_id,user_id,name,token_hash,last_used_at) VALUES(1,$1,'mcp',$2,now()) RETURNING id",[userId,`${mark}-key`])).rows[0].id;
      expect(await ownPresence()).toMatchObject({ online:true, via:'api' });
      await db.query("UPDATE api_keys SET last_used_at=now()-interval '6 minutes' WHERE id=$1",[keyId]);
      expect(await ownPresence()).toMatchObject({ online:false, via:null });
      expect((await db.query('SELECT session_id FROM user_activity_events WHERE user_id=$1',[userId])).rows.every(r=>r.session_id===null)).toBe(true);
    } finally { await db.query('ROLLBACK'); db.release(); }
  });
});
