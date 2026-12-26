// «Активные сессии»: посмотреть свои входы и завершить лишние (жучок №233).
//
// Окно смены пароля обещало «Другие ваши сессии останутся открытыми — выйти из
// них можно отдельно», а выйти было негде: ни у сотрудника, ни у администратора
// не было ни списка своих сессий, ни кнопки. Администратор в «Активности»
// видел «Незавершённые сессии: N» без возможности их закрыть.
//
// Права — здесь, на сервере, а не в интерфейсе:
// - свои сессии видит и завершает сам человек, чужие этим путём недоступны
//   (условие user_id = свой в каждом запросе);
// - все сессии сотрудника завершает владелец или администратор, но сессии
//   владельца — только владелец (та же граница, что у сброса его пароля);
// - каждое завершение пишется в журнал входов (auth_audit): кто, чьи, сколько.
//
// Сессии ищутся с явным account_id: маршруты /api/auth/* работают до
// установки контекста аккаунта, поэтому запросы идут в обход RLS, как и сам
// поиск сессии (sessions.findSession).

import { bypassQuery, type Db } from '../db.js';
import { recordAuthEvent } from '../security/login-guard.js';
import type { Role, SessionUser } from './sessions.js';

const bypassDb: Db = { query: (text, params) => bypassQuery(text, params) };

/** Сколько сессий показываем: больше — уже не список, а повод «выйти везде». */
const SESSIONS_LIMIT = 50;

export interface ActiveSession {
  id: number;
  createdAt: string;
  /** Последнее действие человека во вкладке, а без него — последний запрос. */
  lastActiveAt: string | null;
  expiresAt: string;
  /** IP при входе; null — сессия старше колонки и в журнале не нашлась. */
  ip: string | null;
  userAgent: string | null;
  /** Эта сессия — та, из которой смотрят. */
  current: boolean;
}

/** Откуда пришёл запрос — для журнала входов. */
export interface RequestMeta {
  ip: string;
  userAgent: string | null;
}

const fail = (status: number, message: string): Error => Object.assign(new Error(message), { status });

/** Свои действующие сессии: текущая первой, дальше — по последней активности. */
export async function listOwnSessions(auth: SessionUser, db: Db = bypassDb): Promise<ActiveSession[]> {
  const rows = (await db.query(
    `SELECT id, created_at AS "createdAt",
            COALESCE(last_active_at, last_seen_at) AS "lastActiveAt",
            expires_at AS "expiresAt", ip, user_agent AS "userAgent",
            (id = $3) AS current
       FROM sessions
      WHERE account_id = $1 AND user_id = $2 AND expires_at > now()
      ORDER BY (id = $3) DESC, COALESCE(last_active_at, last_seen_at) DESC NULLS LAST, id DESC
      LIMIT $4`,
    [auth.accountId, auth.userId, auth.sessionId, SESSIONS_LIMIT],
  )).rows as ActiveSession[];
  return rows.map((r) => ({ ...r, id: Number(r.id) }));
}

/** Завершить одну свою сессию (не текущую — для неё есть «Выход»). */
export async function revokeOwnSession(
  auth: SessionUser, sessionId: number, meta: RequestMeta, db: Db = bypassDb,
): Promise<{ revoked: true }> {
  if (sessionId === auth.sessionId) {
    throw fail(400, 'Это текущая сессия — чтобы выйти из неё, нажмите «Выход»');
  }
  const res = await db.query(
    'DELETE FROM sessions WHERE id = $1 AND account_id = $2 AND user_id = $3 RETURNING id',
    [sessionId, auth.accountId, auth.userId],
  );
  if (!res.rowCount) throw fail(404, 'Сессия не найдена — возможно, она уже завершена');
  await recordAuthEvent('session_revoked', {
    login: auth.login, ip: meta.ip, accountId: auth.accountId, userAgent: meta.userAgent,
    details: { userId: auth.userId, sessionId },
  }, db);
  return { revoked: true };
}

/** Выйти на всех других устройствах: остаётся только текущая сессия. */
export async function revokeOtherSessions(
  auth: SessionUser, meta: RequestMeta, db: Db = bypassDb,
): Promise<{ revoked: number }> {
  const res = await db.query(
    'DELETE FROM sessions WHERE account_id = $1 AND user_id = $2 AND id <> $3',
    [auth.accountId, auth.userId, auth.sessionId],
  );
  const revoked = res.rowCount ?? 0;
  await recordAuthEvent('sessions_revoked_others', {
    login: auth.login, ip: meta.ip, accountId: auth.accountId, userAgent: meta.userAgent,
    details: { userId: auth.userId, revoked },
  }, db);
  return { revoked };
}

/** Кто вправе завершить сессии сотрудника с ролью targetRole. */
export function assertMayRevokeSessionsOf(actorRole: Role, targetRole: Role): void {
  if (actorRole !== 'owner' && actorRole !== 'admin') throw fail(403, 'Недостаточно прав');
  if (targetRole === 'owner' && actorRole !== 'owner') {
    throw fail(403, 'Сессии владельца может завершить только владелец');
  }
}

/**
 * Завершить все сессии сотрудника (администратор, окно «Активность»).
 * Свою текущую сессию администратор этим не закрывает — для неё есть «Выход».
 */
export async function revokeUserSessions(
  actor: SessionUser, targetUserId: number, meta: RequestMeta, db: Db = bypassDb,
): Promise<{ revoked: number }> {
  const target = (await db.query(
    'SELECT id, login, role FROM users WHERE account_id = $1 AND id = $2',
    [actor.accountId, targetUserId],
  )).rows[0] as { id: number; login: string; role: Role } | undefined;
  if (!target) throw fail(404, 'Пользователь не найден');
  assertMayRevokeSessionsOf(actor.role, target.role);

  const res = await db.query(
    'DELETE FROM sessions WHERE account_id = $1 AND user_id = $2 AND id <> $3',
    [actor.accountId, targetUserId, actor.sessionId],
  );
  const revoked = res.rowCount ?? 0;
  await recordAuthEvent('sessions_revoked_by_admin', {
    login: target.login, ip: meta.ip, accountId: actor.accountId, userAgent: meta.userAgent,
    details: { userId: targetUserId, byUserId: actor.userId, byLogin: actor.login, revoked },
  }, db);
  return { revoked };
}
