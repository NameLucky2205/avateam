import { pool, tx, type Db } from './db.js';
import { accountId } from './metamodel.js';
import type { SessionUser } from './auth/sessions.js';
import type { Viewer } from './records.js';
import { projectRecordScopeSql } from './dev/project-access.js';

export function assertActivityAdmin(viewer: Pick<Viewer, 'role'>): void {
  if (!['owner', 'admin'].includes(viewer.role)) {
    throw Object.assign(new Error('Журнал доступен только администратору'), { status: 403 });
  }
}

/** last_seen_at остаётся технической метрикой запросов. Присутствие меняет только
 * явный сигнал видимой вкладки; возраст последнего ввода не продлевает активность. */
export async function recordPresence(auth: SessionUser, input: { idleSeconds: number; view: string; recordId?: number | null }, db?: Db): Promise<void> {
  const work = async (db: Db) => {
    const acc = await accountId();
    const s = (await db.query(`SELECT activity_context,activity_context_at FROM sessions
      WHERE id=$1 AND user_id=$2 AND account_id=$3 AND expires_at>now() FOR UPDATE`,
    [auth.sessionId, auth.userId, acc])).rows[0];
    if (!s) throw Object.assign(new Error('Сессия завершена'), { status: 401 });
    const recordId = input.recordId ? (await db.query(
      `SELECT r.id FROM records r WHERE r.id=$1 AND r.account_id=$2
        AND ${projectRecordScopeSql('$3')}`, [input.recordId, acc, auth.userId])).rows[0]?.id ?? null : null;
    const context = `${input.view}:${recordId ?? ''}`;
    // Повторный визит после перерыва тоже появляется в журнале. Обычный heartbeat — нет.
    const visit = s.activity_context !== context || !s.activity_context_at || Date.now() - new Date(s.activity_context_at).getTime() > 30 * 60_000;
    await db.query(`UPDATE sessions SET last_active_at=greatest(last_active_at,now()-make_interval(secs=>$4)),
      activity_context=$5,activity_context_at=CASE WHEN $6 THEN now() ELSE activity_context_at END
      WHERE id=$1 AND user_id=$2 AND account_id=$3`, [auth.sessionId, auth.userId, acc, input.idleSeconds, context, visit]);
    await db.query(`UPDATE users SET last_active_at=greatest(last_active_at,now()-make_interval(secs=>$3))
      WHERE id=$1 AND account_id=$2`, [auth.userId, acc, input.idleSeconds]);
    if (visit) await db.query(`INSERT INTO user_activity_events(account_id,user_id,session_id,view_key,record_id)
      VALUES($1,$2,$3,$4,$5)`, [acc, auth.userId, auth.sessionId, input.view, recordId]);
  };
  if (db) await work(db); else await tx(work);
}

// Новые входы закреплены за ID; старые сопоставляем по логину/уникальному email.
export const AUTH_MATCH = `(a.details->>'userId'=u.id::text OR (NOT (a.details ? 'userId') AND
 (lower(a.login)=lower(u.login) OR (u.email IS NOT NULL AND lower(a.login)=lower(u.email)
 AND NOT EXISTS(SELECT 1 FROM users other WHERE other.account_id=u.account_id AND other.id<>u.id AND lower(other.email)=lower(u.email))))))`;

/** Окно присутствия «В сети» — одно для всех (решение владельца 19.10.2026):
 * сигнал видимой вкладки или запрос по ключу API (MCP) за последние 5 минут.
 * Было 2 минуты и только вкладка — агенты, работающие лишь по MCP, всегда
 * числились «не в сети». */
export const PRESENCE_WINDOW_MINUTES = 5;

export type PresenceVia = 'browser' | 'api' | null;

/** Где человек «в сети»: вкладка важнее — она значит, что он сидит в ERP сам. */
export function presenceVia(browser: boolean, api: boolean): PresenceVia {
  if (browser) return 'browser';
  return api ? 'api' : null;
}

export async function listUserPresence(viewer: Viewer, db: Db = pool) {
  assertActivityAdmin(viewer);
  const acc = await accountId();
  const rows = (await db.query(`SELECT u.id AS "userId",greatest(u.last_active_at,auth.at,
    (SELECT max(e.occurred_at) FROM domain_events e WHERE e.account_id=u.account_id AND e.actor_id=u.id)) AS "lastActiveAt",
    (u.status='active' AND EXISTS(SELECT 1 FROM sessions s WHERE s.account_id=u.account_id AND s.user_id=u.id
      AND s.expires_at>now() AND s.last_active_at>now()-make_interval(mins=>$2))) AS browser,
    (u.status='active' AND EXISTS(SELECT 1 FROM api_keys k WHERE k.account_id=u.account_id AND k.user_id=u.id
      AND k.expires_at>now() AND k.last_used_at>now()-make_interval(mins=>$2))) AS api,
    auth.at AS "lastLoginAt",
    (SELECT max(k.last_used_at) FROM api_keys k WHERE k.account_id=u.account_id AND k.user_id=u.id) AS "lastApiAt"
    FROM users u LEFT JOIN LATERAL (SELECT max(a.created_at) AS at FROM auth_audit a
      WHERE a.account_id=u.account_id AND a.event='login_success' AND ${AUTH_MATCH}) auth ON true
    WHERE u.account_id=$1 ORDER BY u.id`, [acc, PRESENCE_WINDOW_MINUTES])).rows;
  return rows.map(({ browser, api, ...row }) => {
    const via = presenceVia(Boolean(browser), Boolean(api));
    return { ...row, online: via !== null, via };
  });
}

export interface ActivityOptions { days: number; kind: 'all' | 'auth' | 'navigation' | 'action'; page: number; }
export async function getUserActivity(viewer: Viewer, userId: number, opts: ActivityOptions, db: Db = pool) {
  assertActivityAdmin(viewer);
  const acc = await accountId();
  const user = (await db.query('SELECT id,login,name,surname,role FROM users WHERE account_id=$1 AND id=$2', [acc, userId])).rows[0];
  if (!user) throw Object.assign(new Error('Пользователь не найден'), { status: 404 });
  // Не отдаём payload: там могут быть тексты писем и чувствительные поля записей.
  const cte = `WITH target AS (SELECT * FROM users WHERE account_id=$1 AND id=$2), raw_events AS (
    SELECT 'auth:'||a.id AS id,'auth' AS kind,a.event AS type,a.created_at AS at,
      NULL::bigint AS record_id,NULL::text AS view_key,a.ip,a.user_agent
    FROM auth_audit a JOIN target u ON a.account_id=u.account_id AND ${AUTH_MATCH}
    WHERE a.created_at>=now()-make_interval(days=>$3) AND a.event IN ('login_success','logout','login_failed','locked','ip_blocked',
      'password_changed','email_changed','session_revoked','sessions_revoked_others','sessions_revoked_by_admin')
    UNION ALL
    SELECT 'visit:'||v.id,'navigation','page_view',v.occurred_at,v.record_id,v.view_key,NULL,NULL
    FROM user_activity_events v WHERE v.account_id=$1 AND v.user_id=$2 AND v.occurred_at>=now()-make_interval(days=>$3)
    UNION ALL
    SELECT 'action:'||e.id,'action',e.type,e.occurred_at,
      CASE WHEN e.aggregate_type='record' THEN e.aggregate_id ELSE NULL END,NULL,NULL,NULL
    FROM domain_events e WHERE e.account_id=$1 AND e.actor_id=$2 AND e.occurred_at>=now()-make_interval(days=>$3)
  ), events AS (
    -- Скрываем только действия над существующей записью закрытого проекта:
    -- удалённая запись ничего не раскрывает, а действие остаётся в истории.
    SELECT e.* FROM raw_events e WHERE e.record_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM records r WHERE r.id=e.record_id AND r.account_id=$1
        AND NOT (${projectRecordScopeSql('$4')})
    )
  )`;
  const params = [acc, userId, opts.days, viewer.userId];
  const [summary, items, sessions] = await Promise.all([
    db.query(`${cte} SELECT count(*)::int AS "eventCount",
      count(*) FILTER(WHERE type='login_success')::int AS "loginCount",
      count(*) FILTER(WHERE kind='navigation')::int AS "viewCount",
      count(*) FILTER(WHERE kind='action')::int AS "actionCount",
      count(DISTINCT (at AT TIME ZONE (SELECT coalesce(timezone,'UTC') FROM accounts WHERE id=$1))::date) FILTER(WHERE kind<>'auth' OR type='login_success')::int AS "activeDays"
      FROM events`, params),
    db.query(`${cte} SELECT e.id,e.kind,e.type,e.at,e.record_id AS "recordId",e.view_key AS view,
      r.title AS "recordTitle",ot.name AS "objectTypeName",e.ip,e.user_agent AS "userAgent"
      FROM events e LEFT JOIN records r ON r.account_id=$1 AND r.id=e.record_id
      LEFT JOIN object_types ot ON ot.id=r.object_type_id AND ot.account_id=$1
      WHERE ($5='all' OR e.kind=$5) ORDER BY e.at DESC,e.id DESC LIMIT 51 OFFSET $6`, [...params, opts.kind, (opts.page - 1) * 50]),
    db.query(`SELECT count(*) OVER()::int AS total,id,created_at AS "createdAt",last_active_at AS "lastActiveAt",expires_at AS "expiresAt",user_agent AS "userAgent",ip
      FROM sessions WHERE account_id=$1 AND user_id=$2 AND expires_at>now() ORDER BY last_active_at DESC NULLS LAST LIMIT 30`, [acc, userId]),
  ]);
  return { user, summary: summary.rows[0], items: items.rows.slice(0, 50), hasMore: items.rows.length > 50, sessionCount: sessions.rows[0]?.total ?? 0, sessions: sessions.rows };
}
