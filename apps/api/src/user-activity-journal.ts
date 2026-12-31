// Журнал активности сотрудников за период — для MCP (list_user_activity).
//
// Карточка «Активность» в администрировании (user-activity.ts) отвечает на
// вопрос «что делал один человек за последние N дней» и листается страницами
// по 50. Агенту-аудитору нужен другой срез: все сотрудники или один, точный
// интервал [from, to), события по возрастанию времени с курсором и сводка по
// дням — первый и последний заход, входы, серии работы, просмотры, действия.
// Источники те же, что у карточки, и те же предосторожности: payload событий
// не отдаётся, действия над записями закрытых зрителю проектов скрываются.
import { pool, type Db } from './db.js';
import { accountId } from './metamodel.js';
import type { Viewer } from './records.js';
import { projectRecordScopeSql } from './dev/project-access.js';
import { displayNameSql } from './user-name.js';
import { assertActivityAdmin, AUTH_MATCH } from './user-activity.js';
import { t } from '@avateam/shared';

export const JOURNAL_KINDS = ['login', 'session', 'view', 'action'] as const;
export type JournalKind = (typeof JOURNAL_KINDS)[number];

/** События входа, которые попадают в журнал (как в карточке «Активность»). */
export const JOURNAL_AUTH_EVENTS = [
  'login_success', 'logout', 'login_failed', 'locked', 'ip_blocked', 'password_changed', 'email_changed',
  'session_revoked', 'sessions_revoked_others', 'sessions_revoked_by_admin',
] as const;

/** Перерыв, после которого начинается новая серия работы (заход). */
export const SESSION_GAP_MINUTES = 30;
export const MAX_JOURNAL_DAYS = 366;
export const DEFAULT_JOURNAL_LIMIT = 200;
export const MAX_JOURNAL_LIMIT = 1000;

export interface JournalOptions {
  userId?: number;
  from: Date;
  to: Date;
  kinds: readonly JournalKind[];
  limit: number;
  cursor?: JournalCursor;
  summary: boolean;
}

export interface JournalCursor { at: string; id: string; }

/** Курсор непрозрачен для клиента: base64url от {at, id} последнего события страницы. */
export function encodeJournalCursor(c: JournalCursor): string {
  return Buffer.from(JSON.stringify([c.at, c.id]), 'utf8').toString('base64url');
}

export function decodeJournalCursor(raw: string): JournalCursor | null {
  try {
    const v: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'string' || typeof v[1] !== 'string') return null;
    if (Number.isNaN(new Date(v[0]).getTime()) || !/^(auth|session|visit|action):\d+$/.test(v[1])) return null;
    return { at: v[0], id: v[1] };
  } catch {
    return null;
  }
}

// $1 аккаунт, $2 сотрудник или NULL (все), $3 от, $4 до, $5 зритель (для видимости проектов).
const JOURNAL_CTE = `WITH target AS (
    SELECT * FROM users WHERE account_id=$1 AND ($2::bigint IS NULL OR id=$2::bigint)
  ), raw_events AS (
    SELECT 'auth:'||a.id AS id,'login'::text AS kind,a.event AS type,a.created_at AS at,u.id AS user_id,
      NULL::bigint AS record_id,NULL::text AS view_key,NULL::bigint AS session_id,a.ip,a.user_agent,
      NULL::timestamptz AS last_active_at,NULL::timestamptz AS expires_at
    FROM auth_audit a JOIN target u ON a.account_id=u.account_id AND ${AUTH_MATCH}
    WHERE a.created_at>=$3 AND a.created_at<$4 AND a.event IN (${JOURNAL_AUTH_EVENTS.map((e) => `'${e}'`).join(',')})
    UNION ALL
    SELECT 'session:'||s.id,'session','session_open',s.created_at,s.user_id,NULL,NULL,s.id,s.ip,s.user_agent,
      s.last_active_at,s.expires_at
    FROM sessions s JOIN target u ON u.id=s.user_id
    WHERE s.account_id=$1 AND s.created_at>=$3 AND s.created_at<$4 AND s.expires_at>now()
    UNION ALL
    SELECT 'visit:'||v.id,'view',CASE WHEN v.record_id IS NULL THEN 'page_view' ELSE 'record_view' END,
      v.occurred_at,v.user_id,v.record_id,v.view_key,v.session_id,NULL,NULL,NULL,NULL
    FROM user_activity_events v JOIN target u ON u.id=v.user_id
    WHERE v.account_id=$1 AND v.occurred_at>=$3 AND v.occurred_at<$4
    UNION ALL
    SELECT 'action:'||e.id,'action',e.type,e.occurred_at,e.actor_id,
      CASE WHEN e.aggregate_type='record' THEN e.aggregate_id ELSE NULL END,NULL,NULL,NULL,NULL,NULL,NULL
    FROM domain_events e JOIN target u ON u.id=e.actor_id
    WHERE e.account_id=$1 AND e.occurred_at>=$3 AND e.occurred_at<$4
  ), events AS (
    -- Как в карточке: скрываем только существующие записи закрытых зрителю проектов.
    SELECT e.* FROM raw_events e WHERE e.record_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM records r WHERE r.id=e.record_id AND r.account_id=$1
        AND NOT (${projectRecordScopeSql('$5')})
    )
  )`;

const TZ_SQL = `(SELECT coalesce(timezone,'UTC') FROM accounts WHERE id=$1)`;

export async function listActivityJournal(viewer: Viewer, opts: JournalOptions, db: Db = pool) {
  assertActivityAdmin(viewer);
  if (!(opts.from < opts.to)) throw Object.assign(new Error('Начало периода должно быть раньше конца'), { status: 400 });
  if (opts.to.getTime() - opts.from.getTime() > MAX_JOURNAL_DAYS * 86_400_000) {
    throw Object.assign(new Error(t('Период — не больше {v0} дней', { v0: MAX_JOURNAL_DAYS })), { status: 400 });
  }
  const acc = await accountId();
  if (opts.userId !== undefined) {
    const found = (await db.query('SELECT 1 FROM users WHERE account_id=$1 AND id=$2', [acc, opts.userId])).rows[0];
    if (!found) throw Object.assign(new Error('Пользователь не найден'), { status: 404 });
  }
  const base = [acc, opts.userId ?? null, opts.from.toISOString(), opts.to.toISOString(), viewer.userId];
  // Запросы по очереди: db может быть одним клиентом в транзакции (тесты), а
  // параллельные запросы на одном клиенте pg уже объявил устаревшими.
  const items = (await db.query(`${JOURNAL_CTE}
    SELECT e.id,e.kind,e.type,e.at,
      to_char(e.at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "atExact",
      e.user_id AS "userId",u.login AS "userLogin",${displayNameSql('u')} AS "userName",
      e.record_id AS "recordId",r.title AS "recordTitle",ot.key AS "objectTypeKey",ot.name AS "objectTypeName",
      e.view_key AS view,e.session_id AS "sessionId",e.ip,e.user_agent AS "userAgent",
      e.last_active_at AS "lastActiveAt",e.expires_at AS "expiresAt"
    FROM events e JOIN users u ON u.account_id=$1 AND u.id=e.user_id
    LEFT JOIN records r ON r.account_id=$1 AND r.id=e.record_id
    LEFT JOIN object_types ot ON ot.account_id=$1 AND ot.id=r.object_type_id
    WHERE e.kind=ANY($6::text[])
      AND ($7::timestamptz IS NULL OR (e.at,e.id)>($7::timestamptz,$8::text))
    ORDER BY e.at,e.id LIMIT $9`,
  [...base, [...opts.kinds], opts.cursor?.at ?? null, opts.cursor?.id ?? '', opts.limit + 1])).rows;
  const page = items.slice(0, opts.limit);
  const last = page[page.length - 1];
  const hasMore = items.length > opts.limit;
  const tz = (await db.query(`SELECT ${TZ_SQL} AS tz`, [acc])).rows[0]?.tz ?? 'UTC';
  const viewsSince = (await db.query(
    'SELECT min(occurred_at) AS at FROM user_activity_events WHERE account_id=$1', [acc])).rows[0]?.at ?? null;
  const result: Record<string, unknown> = {
    period: { from: opts.from.toISOString(), to: opts.to.toISOString(), timezone: tz },
    userId: opts.userId ?? null,
    types: [...opts.kinds],
    items: page.map(({ atExact: _atExact, ...row }) => row),
    count: page.length,
    hasMore,
    nextCursor: hasMore && last ? encodeJournalCursor({ at: last.atExact, id: last.id }) : null,
    viewsJournalSince: viewsSince,
  };
  if (opts.summary) {
    // Сводка — по всем видам событий за весь период, без учёта types и курсора.
    // Заход (session) — серия просмотров и действий без перерыва дольше
    // SESSION_GAP_MINUTES: строки sessions удаляются при выходе и истечении,
    // поэтому число серверных сессий задним числом не восстановить.
    result.summary = (await db.query(`${JOURNAL_CTE}, local AS (
        SELECT e.*,(e.at AT TIME ZONE ${TZ_SQL})::date AS day FROM events e
      ), work AS (
        SELECT l.*,CASE WHEN lag(l.at) OVER w IS NULL OR l.at-lag(l.at) OVER w>make_interval(mins=>$6)
          THEN 1 ELSE 0 END AS starts
        FROM local l WHERE l.kind IN ('view','action')
        WINDOW w AS (PARTITION BY l.user_id,l.day ORDER BY l.at,l.id)
      ), per_day AS (
        SELECT user_id,day,
          min(at) FILTER (WHERE kind<>'login' OR type='login_success') AS "firstAt",
          max(at) FILTER (WHERE kind<>'login' OR type IN ('login_success','logout')) AS "lastAt",
          count(*) FILTER (WHERE kind='login' AND type='login_success')::int AS logins,
          count(*) FILTER (WHERE kind='login' AND type='login_failed')::int AS "failedLogins",
          count(*) FILTER (WHERE kind='view')::int AS views,
          count(*) FILTER (WHERE kind='view' AND record_id IS NOT NULL)::int AS "recordViews",
          count(DISTINCT record_id) FILTER (WHERE kind='view')::int AS "distinctRecords",
          count(*) FILTER (WHERE kind='action')::int AS actions
        FROM local GROUP BY user_id,day
      ), series AS (
        SELECT user_id,day,sum(starts)::int AS sessions FROM work GROUP BY user_id,day
      )
      SELECT d.user_id AS "userId",u.login AS "userLogin",${displayNameSql('u')} AS "userName",
        to_char(d.day,'YYYY-MM-DD') AS day,d."firstAt",d."lastAt",d.logins,d."failedLogins",
        coalesce(s.sessions,0) AS sessions,d.views,d."recordViews",d."distinctRecords",d.actions
      FROM per_day d JOIN users u ON u.account_id=$1 AND u.id=d.user_id
      LEFT JOIN series s ON s.user_id=d.user_id AND s.day=d.day
      ORDER BY u.login,d.day`, [...base, SESSION_GAP_MINUTES])).rows;
  }
  return result;
}
