import { afterAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { bypassConnect, pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import type { Role, SessionUser } from '../src/auth/sessions.js';
import {
  assertMayRevokeSessionsOf, listOwnSessions, revokeOtherSessions, revokeOwnSession, revokeUserSessions,
} from '../src/auth/session-admin.js';

/**
 * «Активные сессии» (жучок №233): список своих сессий, завершение одной,
 * «выйти на всех других устройствах» и «завершить все сессии сотрудника».
 * Главное — границы: чужую сессию своим путём не закрыть, сессии владельца
 * закрывает только владелец, всё пишется в журнал входов. Прогон в
 * транзакции от владельца базы и откатывается.
 */
const SLOW = { timeout: 60000 };
const MARK = `sess233-${Date.now()}`;
const META = { ip: '198.51.100.9', userAgent: 'vitest' };

afterAll(async () => { await pool.end(); }, 60000);

async function inTx(fn: (c: pg.PoolClient, acc: number) => Promise<void>): Promise<void> {
  const c = await bypassConnect();
  try {
    await c.query('BEGIN');
    await fn(c, await accountId());
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

async function user(c: pg.PoolClient, acc: number, suffix: string, role: Role): Promise<number> {
  return Number((await c.query(
    `INSERT INTO users (account_id, login, name, role) VALUES ($1, $2, $3, $4) RETURNING id`,
    [acc, `${MARK}-${suffix}`, `Тест ${suffix}`, role])).rows[0].id);
}

async function session(c: pg.PoolClient, acc: number, userId: number, tag: string): Promise<number> {
  return Number((await c.query(
    `INSERT INTO sessions (account_id, user_id, token_hash, expires_at, ip, user_agent)
     VALUES ($1, $2, $3, now() + interval '1 day', '203.0.113.5', 'Mozilla/5.0 Chrome/130') RETURNING id`,
    [acc, userId, `${MARK}-${tag}`])).rows[0].id);
}

const auth = (acc: number, userId: number, sessionId: number, role: Role, login = `${MARK}-${userId}`): SessionUser =>
  ({ sessionId, accountId: acc, userId, login, name: login, role, isStaff: true });

const alive = async (c: pg.PoolClient, ids: number[]): Promise<number[]> =>
  (await c.query('SELECT id FROM sessions WHERE id = ANY($1) ORDER BY id', [ids])).rows.map((r) => Number(r.id));

const audit = async (c: pg.PoolClient, event: string): Promise<Array<{ login: string; details: Record<string, unknown> }>> =>
  (await c.query(`SELECT login, details FROM auth_audit WHERE event = $1 AND user_agent = 'vitest' ORDER BY id`, [event])).rows;

describe('свои сессии', () => {
  it('список: только свои действующие, текущая первой, с IP и устройством', SLOW, async () => {
    await inTx(async (c, acc) => {
      const me = await user(c, acc, 'me', 'member');
      const other = await user(c, acc, 'other', 'member');
      const cur = await session(c, acc, me, 'cur');
      const phone = await session(c, acc, me, 'phone');
      await session(c, acc, other, 'foreign');
      await c.query(`INSERT INTO sessions (account_id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, now() - interval '1 minute')`,
        [acc, me, `${MARK}-expired`]);

      const list = await listOwnSessions(auth(acc, me, cur, 'member'), c);
      expect(list.map((s) => s.id)).toEqual([cur, phone]);
      expect(list[0]).toMatchObject({ current: true, ip: '203.0.113.5', userAgent: 'Mozilla/5.0 Chrome/130' });
      expect(list[1]?.current).toBe(false);
    });
  });

  it('завершить одну: свою — да; текущую — 400; чужую — 404, и она жива', SLOW, async () => {
    await inTx(async (c, acc) => {
      const me = await user(c, acc, 'me', 'member');
      const other = await user(c, acc, 'other', 'member');
      const cur = await session(c, acc, me, 'cur');
      const phone = await session(c, acc, me, 'phone');
      const foreign = await session(c, acc, other, 'foreign');
      const a = auth(acc, me, cur, 'member');

      await expect(revokeOwnSession(a, cur, META, c)).rejects.toMatchObject({ status: 400 });
      await expect(revokeOwnSession(a, foreign, META, c)).rejects.toMatchObject({ status: 404 });
      expect(await revokeOwnSession(a, phone, META, c)).toEqual({ revoked: true });
      expect(await alive(c, [cur, phone, foreign])).toEqual([cur, foreign]);
      expect((await audit(c, 'session_revoked'))[0]?.details).toMatchObject({ userId: me, sessionId: phone });
    });
  });

  it('«выйти на всех других устройствах» оставляет только текущую', SLOW, async () => {
    await inTx(async (c, acc) => {
      const me = await user(c, acc, 'me', 'member');
      const other = await user(c, acc, 'other', 'member');
      const cur = await session(c, acc, me, 'cur');
      const s2 = await session(c, acc, me, 's2');
      const s3 = await session(c, acc, me, 's3');
      const foreign = await session(c, acc, other, 'foreign');

      expect(await revokeOtherSessions(auth(acc, me, cur, 'member'), META, c)).toEqual({ revoked: 2 });
      expect(await alive(c, [cur, s2, s3, foreign])).toEqual([cur, foreign]);
      expect((await audit(c, 'sessions_revoked_others'))[0]?.details).toMatchObject({ userId: me, revoked: 2 });
    });
  });
});

describe('завершить все сессии сотрудника (администратор)', () => {
  it('права: участник — нет; администратор — не владельца; владелец — всех', () => {
    expect(() => assertMayRevokeSessionsOf('member', 'member')).toThrow(/Недостаточно прав/);
    expect(() => assertMayRevokeSessionsOf('admin', 'owner')).toThrow(/только владелец/);
    expect(() => assertMayRevokeSessionsOf('admin', 'admin')).not.toThrow();
    expect(() => assertMayRevokeSessionsOf('owner', 'owner')).not.toThrow();
  });

  it('администратор закрывает сессии сотрудника, но не владельца; запись в журнале', SLOW, async () => {
    await inTx(async (c, acc) => {
      const admin = await user(c, acc, 'admin', 'admin');
      const owner = await user(c, acc, 'owner', 'owner');
      const staff = await user(c, acc, 'staff', 'member');
      const adminCur = await session(c, acc, admin, 'admin-cur');
      const staffA = await session(c, acc, staff, 'staff-a');
      const staffB = await session(c, acc, staff, 'staff-b');
      const ownerS = await session(c, acc, owner, 'owner-s');
      const a = auth(acc, admin, adminCur, 'admin', `${MARK}-admin`);

      await expect(revokeUserSessions(a, owner, META, c)).rejects.toMatchObject({ status: 403 });
      expect(await alive(c, [ownerS])).toEqual([ownerS]);
      await expect(revokeUserSessions({ ...a, role: 'member' }, staff, META, c)).rejects.toMatchObject({ status: 403 });
      await expect(revokeUserSessions(a, 2_000_000_000, META, c)).rejects.toMatchObject({ status: 404 });

      expect(await revokeUserSessions(a, staff, META, c)).toEqual({ revoked: 2 });
      expect(await alive(c, [staffA, staffB, adminCur])).toEqual([adminCur]);
      const row = (await audit(c, 'sessions_revoked_by_admin'))[0];
      expect(row?.login).toBe(`${MARK}-staff`);
      expect(row?.details).toMatchObject({ userId: staff, byUserId: admin, revoked: 2 });

      // Владелец завершает и сессии владельца; свою текущую — нет.
      const ownerCur = await session(c, acc, owner, 'owner-cur');
      expect(await revokeUserSessions(auth(acc, owner, ownerCur, 'owner'), owner, META, c)).toEqual({ revoked: 1 });
      expect(await alive(c, [ownerS, ownerCur])).toEqual([ownerCur]);
    });
  });
});
