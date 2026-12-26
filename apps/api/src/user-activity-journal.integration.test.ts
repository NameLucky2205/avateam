import { expect, it } from 'vitest';
import { pool, runWithAccount } from './db.js';
import { listActivityJournal, decodeJournalCursor, JOURNAL_KINDS } from './user-activity-journal.js';

const SLOW = { timeout: 60000 };

it('журнал за период: виды, границы [from,to), курсор, сводка по дням, права и RLS (откат)', async () => {
  await runWithAccount(1, async () => {
    const db = await pool.connect();
    await db.query('BEGIN');
    try {
      const role = (await db.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user')).rows[0];
      expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
      await db.query("UPDATE accounts SET timezone='Asia/Yakutsk' WHERE id=1");
      const mark = `journal-test-${Date.now()}`;
      const userId = (await db.query("INSERT INTO users(account_id,login,name) VALUES(1,$1,'Журнал') RETURNING id", [mark])).rows[0].id;
      const other = (await db.query("INSERT INTO users(account_id,login,name) VALUES(1,$1,'Другой') RETURNING id", [`${mark}-o`])).rows[0].id;
      const admin = { userId, role: 'admin' as const, isStaff: true };
      const typeId = (await db.query('SELECT id FROM object_types WHERE account_id=1 ORDER BY id LIMIT 1')).rows[0].id;
      const recordId = (await db.query("INSERT INTO records(account_id,object_type_id,title) VALUES(1,$1,$2) RETURNING id", [typeId, `Задача ${mark}`])).rows[0].id;
      const sessionId = (await db.query(`INSERT INTO sessions(account_id,user_id,token_hash,expires_at,created_at,ip,user_agent)
        VALUES(1,$1,$2,now()+interval '1 day','2026-12-01T00:10:00Z','10.0.0.1','Firefox') RETURNING id`, [userId, mark])).rows[0].id;
      // 01.12 по Якутску (UTC+9): вход 09:05, две серии просмотров с перерывом 2 часа, действие.
      await db.query(`INSERT INTO auth_audit(account_id,login,event,ip,user_agent,details,created_at) VALUES
        (1,$1,'login_failed','10.0.0.1','Firefox',$2,'2026-12-01T00:04:00Z'),
        (1,$1,'login_success','10.0.0.1','Firefox',$2,'2026-12-01T00:05:00Z'),
        (1,$1,'login_success','10.0.0.1','Firefox',$2,'2026-11-30T23:00:00Z')`, [mark, JSON.stringify({ userId })]);
      await db.query(`INSERT INTO user_activity_events(account_id,user_id,session_id,view_key,record_id,occurred_at) VALUES
        (1,$1,$2,'task',$3,'2026-12-01T00:20:00Z'),
        (1,$1,$2,'board',NULL,'2026-12-01T00:40:00Z'),
        (1,$1,$2,'task',$3,'2026-12-01T03:00:00Z'),
        (1,$1,$2,'task',$3,'2026-12-02T00:00:00Z'),
        (1,$4,NULL,'mail',NULL,'2026-12-01T01:00:00Z')`, [userId, sessionId, recordId, other]);
      await db.query(`INSERT INTO domain_events(account_id,aggregate_type,aggregate_id,type,actor_id,payload,occurred_at)
        VALUES(1,'record',$2,'record.status_changed',$1,'{"secret":"must not leak"}','2026-12-01T03:05:00Z')`, [userId, recordId]);

      const from = new Date('2026-12-01T00:00:00Z'); const to = new Date('2026-12-02T00:00:00Z');
      const all = await listActivityJournal(admin, { userId, from, to, kinds: [...JOURNAL_KINDS], limit: 100, summary: true }, db);
      const items = all.items as Array<Record<string, unknown>>;
      // 23:00 30.11 и 00:00 02.12 — вне [from,to); чужой просмотр — не этого сотрудника.
      expect(items.map((e) => `${e.kind}:${e.type}`)).toEqual([
        'login:login_failed', 'login:login_success', 'session:session_open',
        'view:record_view', 'view:page_view', 'view:record_view', 'action:record.status_changed',
      ]);
      expect(items[3]).toMatchObject({ recordId: recordId, recordTitle: `Задача ${mark}`, userLogin: mark, sessionId: sessionId });
      expect(items[2]).toMatchObject({ ip: '10.0.0.1', userAgent: 'Firefox' });
      expect(JSON.stringify(all)).not.toContain('must not leak');
      expect(all.hasMore).toBe(false); expect(all.nextCursor).toBeNull();
      expect(all.period).toMatchObject({ timezone: 'Asia/Yakutsk' });
      expect(all.summary).toEqual([expect.objectContaining({
        userId, day: '2026-12-01', logins: 1, failedLogins: 1, sessions: 2,
        views: 3, recordViews: 2, distinctRecords: 1, actions: 1,
      })]);

      // Курсор: по 2 события, без пропусков и повторов.
      const seen: string[] = []; let cursor: string | null = null;
      do {
        const page = await listActivityJournal(admin, { userId, from, to, kinds: [...JOURNAL_KINDS], limit: 2, summary: false,
          cursor: cursor ? decodeJournalCursor(cursor)! : undefined }, db);
        seen.push(...(page.items as Array<{ id: string }>).map((e) => e.id));
        cursor = page.nextCursor as string | null;
      } while (cursor);
      expect(seen).toEqual(items.map((e) => e.id));

      // Фильтр видов и все сотрудники.
      const views = await listActivityJournal(admin, { from, to, kinds: ['view'], limit: 100, summary: false }, db);
      const viewItems = views.items as Array<{ userId: number; kind: string }>;
      expect(viewItems.every((e) => e.kind === 'view')).toBe(true);
      expect(new Set(viewItems.map((e) => e.userId))).toEqual(new Set([userId, other]));

      await expect(listActivityJournal({ ...admin, role: 'member' }, { from, to, kinds: ['view'], limit: 10, summary: false }, db))
        .rejects.toMatchObject({ status: 403 });
      await expect(listActivityJournal(admin, { userId: 2 ** 40, from, to, kinds: ['view'], limit: 10, summary: false }, db))
        .rejects.toMatchObject({ status: 404 });
      // Чужой аккаунт: ни пользователя, ни событий.
      await db.query("SET LOCAL app.current_account='0'");
      expect((await db.query('SELECT * FROM user_activity_events WHERE user_id=$1', [userId])).rows).toHaveLength(0);
    } finally { await db.query('ROLLBACK'); db.release(); }
  });
}, SLOW.timeout);
