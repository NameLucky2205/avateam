import { pool, tx, type Db } from './db.js';
import { accountId } from './metamodel.js';
import type { SessionUser } from './auth/sessions.js';
import { avatarColumnsSql } from './user-avatar-meta.js';

export const RECORD_PRESENCE_TTL_SECONDS = 45;

export interface RecordViewer {
  userId: number;
  name: string;
  avatarUrl: string | null;
  avatarVersion?: number;
  enteredAt: string;
  lastSeenAt: string;
}
export interface RecordVisit extends RecordViewer {
  id: string;
  leftAt: string | null;
  active: boolean;
}

const ttl = `interval '${RECORD_PRESENCE_TTL_SECONDS} seconds'`;
const activeSql = `v.left_at IS NULL AND v.last_seen_at > now()-${ttl}
  AND s.expires_at > now() AND u.status='active'`;
const nameSql = `coalesce(nullif(trim(concat_ws(' ',u.name,u.surname)),''),u.login)`;
const iso = (value: Date | string): string => new Date(value).toISOString();

/** История сортируется по неизменяемому ID: heartbeat не сдвигает строки между страницами. */
export function encodeVisitCursor(id: string): string {
  return Buffer.from(id).toString('base64url');
}
export function decodeVisitCursor(cursor: string): string {
  const id = Buffer.from(cursor, 'base64url').toString();
  if (!/^[1-9]\d{0,18}$/.test(id) || encodeVisitCursor(id) !== cursor || BigInt(id) > 9223372036854775807n) {
    throw Object.assign(new Error('Неверная страница истории посещений'), { status: 400 });
  }
  return id;
}

/** Видимость записи проверяет роут через recordVisibleTo, как для ленты и истории изменений. */
export async function listRecordViewers(recordId: number, db: Db = pool) {
  const acc = await accountId();
  const result = await db.query(`SELECT now() AS "serverTime", coalesce(json_agg(people ORDER BY people."enteredAt",people."userId"), '[]') AS viewers
    FROM (SELECT v.user_id AS "userId",${nameSql} AS name,${avatarColumnsSql('u')},
      min(v.entered_at) AS "enteredAt",max(v.last_seen_at) AS "lastSeenAt"
      FROM record_visits v
      JOIN users u ON u.id=v.user_id AND u.account_id=v.account_id
      JOIN sessions s ON s.id=v.session_id AND s.user_id=v.user_id AND s.account_id=v.account_id
      WHERE v.account_id=$1 AND v.record_id=$2 AND ${activeSql}
      GROUP BY v.user_id,u.id,u.name,u.surname,u.login) people`, [acc, recordId]);
  const row = result.rows[0];
  return { viewers: row.viewers as RecordViewer[], serverTime: iso(row.serverTime) };
}

async function assertLiveSession(auth: SessionUser, acc: number, db: Db): Promise<void> {
  const session = (await db.query(`SELECT s.id FROM sessions s JOIN users u ON u.id=s.user_id AND u.account_id=s.account_id
    WHERE s.id=$1 AND s.user_id=$2 AND s.account_id=$3 AND s.expires_at>now() AND u.status='active' FOR SHARE OF s`,
  [auth.sessionId, auth.userId, acc])).rows[0];
  if (!session || auth.accountId !== acc) throw Object.assign(new Error('Сессия завершена. Войдите снова'), { status: 401 });
}

async function saveVisit(recordId: number, visitId: string, auth: SessionUser, leave: boolean, db: Db) {
  const acc = await accountId();
  await assertLiveSession(auth, acc, db);
  // Leave тоже создаёт строку: закрытие вкладки может обогнать её первый heartbeat.
  // Закрытый UUID не оживает от запоздавшего сетевого запроса.
  const saved = (await db.query(`INSERT INTO record_visits(account_id,record_id,user_id,session_id,visit_id,left_at)
    SELECT $1,r.id,$3,$4,$5,CASE WHEN $6 THEN now() ELSE NULL END
      FROM records r WHERE r.account_id=$1 AND r.id=$2 AND r.deleted_at IS NULL
    ON CONFLICT (account_id,visit_id) DO UPDATE SET
      last_seen_at=CASE WHEN $6 THEN record_visits.last_seen_at ELSE now() END,
      left_at=CASE WHEN $6 THEN coalesce(record_visits.left_at,least(now(),record_visits.last_seen_at+${ttl})) ELSE NULL END
    WHERE record_visits.record_id=$2 AND record_visits.user_id=$3 AND record_visits.session_id=$4
      AND ($6 OR (record_visits.left_at IS NULL AND record_visits.last_seen_at > now()-${ttl}))
    RETURNING id`, [acc, recordId, auth.userId, auth.sessionId, visitId, leave])).rows[0];
  if (!saved) throw Object.assign(new Error('Посещение завершено. Откройте запись снова'), { status: 409 });
}

export async function touchRecordVisit(recordId: number, visitId: string, auth: SessionUser, db?: Db) {
  const work = async (connection: Db) => {
    await saveVisit(recordId, visitId, auth, false, connection);
    return listRecordViewers(recordId, connection);
  };
  return db ? work(db) : tx(work);
}

export async function leaveRecordVisit(recordId: number, visitId: string, auth: SessionUser, db?: Db): Promise<void> {
  const work = (connection: Db) => saveVisit(recordId, visitId, auth, true, connection);
  if (db) await work(db); else await tx(work);
}

export async function listRecordVisits(recordId: number, options: { limit: number; before?: string }, db: Db = pool) {
  const acc = await accountId();
  const before = options.before ? decodeVisitCursor(options.before) : null;
  const rows = (await db.query(`SELECT v.id::text AS id,v.user_id AS "userId",${nameSql} AS name,
    ${avatarColumnsSql('u')},v.entered_at AS "enteredAt",v.last_seen_at AS "lastSeenAt",
    coalesce((${activeSql}),false) AS active,
    CASE WHEN ${activeSql} THEN NULL ELSE coalesce(v.left_at,
      CASE WHEN s.id IS NULL OR u.status<>'active' THEN v.last_seen_at
        ELSE least(v.last_seen_at+${ttl},s.expires_at) END) END AS "leftAt"
    FROM record_visits v
    JOIN users u ON u.id=v.user_id AND u.account_id=v.account_id
    LEFT JOIN sessions s ON s.id=v.session_id AND s.user_id=v.user_id AND s.account_id=v.account_id
    WHERE v.account_id=$1 AND v.record_id=$2 AND ($3::bigint IS NULL OR v.id<$3)
    ORDER BY v.id DESC LIMIT $4`, [acc, recordId, before, options.limit + 1])).rows;
  const page = rows.slice(0, options.limit);
  const items: RecordVisit[] = page.map(row => ({ ...row, enteredAt: iso(row.enteredAt),
    lastSeenAt: iso(row.lastSeenAt), leftAt: row.leftAt == null ? null : iso(row.leftAt) })) as RecordVisit[];
  return { items, nextCursor: rows.length > options.limit ? encodeVisitCursor(page[page.length - 1]!.id) : null };
}
