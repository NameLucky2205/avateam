import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { pool, runWithAccount } from './db.js';
import { leaveRecordVisit, listRecordViewers, listRecordVisits, touchRecordVisit } from './record-presence.js';
import type { SessionUser } from './auth/sessions.js';

it('SQL сохраняет историю, разделяет вкладки и арендаторов, снимает присутствие по TTL и отзыву сессии', { timeout: 60000 }, async () => {
  await runWithAccount(1, async () => {
    const db = await pool.connect();
    await db.query('BEGIN');
    try {
      expect((await db.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user')).rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
      const mark = `record-presence-${randomUUID()}`;
      const userId = (await db.query("INSERT INTO users(account_id,login,name) VALUES(1,$1,'Посетитель') RETURNING id", [mark])).rows[0].id;
      const typeId = (await db.query('SELECT id FROM object_types WHERE account_id=1 LIMIT 1')).rows[0].id;
      const recordId = (await db.query('INSERT INTO records(account_id,object_type_id,title) VALUES(1,$1,$2) RETURNING id', [typeId, mark])).rows[0].id;
      const sessionId = (await db.query("INSERT INTO sessions(account_id,user_id,token_hash,expires_at) VALUES(1,$1,$2,now()+interval '1 day') RETURNING id", [userId, mark])).rows[0].id;
      const auth: SessionUser = { sessionId, accountId: 1, userId, login: mark, name: mark, role: 'member', isStaff: true };
      const first = randomUUID(); const second = randomUUID(); const closed = randomUUID();
      expect((await touchRecordVisit(recordId, first, auth, db)).viewers).toHaveLength(1);
      await touchRecordVisit(recordId, first, auth, db);
      await touchRecordVisit(recordId, second, auth, db);
      expect((await listRecordVisits(recordId, { limit: 30 }, db)).items).toHaveLength(2);
      expect((await listRecordViewers(recordId, db)).viewers).toHaveLength(1);
      // Отмена первого запроса не гарантирует, что сервер не увидит его позже leave.
      await leaveRecordVisit(recordId, closed, auth, db);
      await expect(touchRecordVisit(recordId, closed, auth, db)).rejects.toMatchObject({ status: 409 });
      const spoofedSession = { ...auth, sessionId: (await db.query("INSERT INTO sessions(account_id,user_id,token_hash,expires_at) VALUES(1,$1,$2,now()+interval '1 day') RETURNING id", [userId, `${mark}-other`])).rows[0].id };
      await expect(touchRecordVisit(recordId, first, spoofedSession, db)).rejects.toMatchObject({ status: 409 });
      await leaveRecordVisit(recordId, first, auth, db);
      expect((await listRecordViewers(recordId, db)).viewers).toHaveLength(1);
      const firstPage = await listRecordVisits(recordId, { limit: 2 }, db);
      expect(firstPage.items).toHaveLength(2);
      expect(firstPage.nextCursor).not.toBeNull();
      const lastPage = await listRecordVisits(recordId, { limit: 2, before: firstPage.nextCursor! }, db);
      expect(lastPage.items).toHaveLength(1);
      expect(new Set([...firstPage.items, ...lastPage.items].map(v => v.id)).size).toBe(3);
      await db.query("UPDATE record_visits SET entered_at=now()-interval '2 minutes',last_seen_at=now()-interval '1 minute' WHERE visit_id=$1", [second]);
      expect((await listRecordViewers(recordId, db)).viewers).toHaveLength(0);
      const expired = (await listRecordVisits(recordId, { limit: 30 }, db)).items.find(v => v.active === false && v.leftAt && new Date(v.leftAt).getTime() - new Date(v.lastSeenAt).getTime() === 45_000);
      expect(expired).toBeDefined();
      await expect(touchRecordVisit(recordId, second, auth, db)).rejects.toMatchObject({ status: 409 });
      await db.query("SET LOCAL app.current_account='0'");
      expect((await db.query('SELECT * FROM record_visits WHERE record_id=$1', [recordId])).rows).toHaveLength(0);
      await db.query("SET LOCAL app.current_account='1'");
      const fresh = randomUUID();
      await touchRecordVisit(recordId, fresh, auth, db);
      await db.query('DELETE FROM sessions WHERE id=$1', [sessionId]);
      expect((await listRecordViewers(recordId, db)).viewers).toHaveLength(0);
      const history = await listRecordVisits(recordId, { limit: 30 }, db);
      expect(history.items).toHaveLength(4);
      expect(history.items.every(v => !v.active && v.leftAt != null)).toBe(true);
    } finally { await db.query('ROLLBACK'); db.release(); }
  });
});
