import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { bypassConnect, runWithAccount, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { isCalendarConfigured, type CalendarAccountRef, type ProviderEvent } from './provider.js';

const DAY_MS = 86_400_000;
const MAX_WINDOWS = 8;
const MAX_EVENTS = 5_000;
const MAX_PAYLOAD_BYTES = 5 * 1024 * 1024;
const POLL_MS = 2_000;
const RETRY_SECONDS = 30;
const MAX_RETRY_SECONDS = 30 * 60;

export interface SnapshotAccountState {
  accountId: number;
  provider: CalendarAccountRef['provider'];
  name: string;
  color: string;
  events: ProviderEvent[] | null;
  status: 'fresh' | 'pending' | 'stale' | 'error' | 'unconfigured';
  refreshing: boolean;
  lastSuccessAt: string | null;
  error: string | null;
  retryAt: string | null;
}

export interface CalendarSnapshotJob {
  id: number;
  tenantId: number;
  userId: number;
  accountId: number;
  revision: number;
  leaseToken: string;
  from: Date;
  to: Date;
  ref: CalendarAccountRef;
}

interface AccountRow {
  id: number;
  account_id: number;
  user_id: number;
  provider: CalendarAccountRef['provider'];
  name: string;
  color: string;
  config: Record<string, unknown>;
  sync_revision: number;
}

interface SnapshotRow {
  id: number;
  events: ProviderEvent[] | null;
  synced_at: Date | null;
  next_attempt_at: Date | null;
  last_error: string | null;
  fresh: boolean;
  leased: boolean;
}

/** Raw provider windows are UTC-day aligned, with room for local all-day dates. */
export function normalizeSnapshotWindow(from: Date, to: Date): { from: Date; to: Date } {
  const start = from.getTime();
  const end = to.getTime();
  const paddedFrom = new Date(Math.floor(start / DAY_MS) * DAY_MS - DAY_MS);
  const paddedTo = new Date(Math.ceil(end / DAY_MS) * DAY_MS + DAY_MS);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 400 * DAY_MS
    || !Number.isFinite(paddedFrom.getTime()) || !Number.isFinite(paddedTo.getTime())) {
    throw Object.assign(new Error('Период календаря должен быть от 1 мгновения до 400 дней'), { status: 400 });
  }
  return { from: paddedFrom, to: paddedTo };
}

function accountRef(row: AccountRow): CalendarAccountRef {
  return { id: row.id, provider: row.provider, color: row.color, config: row.config,
    accountId: row.account_id, userId: row.user_id, syncRevision: row.sync_revision };
}

function snapshotState(account: AccountRow, row: SnapshotRow | null): SnapshotAccountState {
  const base = { accountId: account.id, provider: account.provider, name: account.name, color: account.color };
  if (!row) return { ...base, events: null, status: 'unconfigured', refreshing: false,
    lastSuccessAt: null, error: null, retryAt: null };
  return {
    ...base,
    events: row.events,
    status: row.events !== null ? (row.fresh ? 'fresh' : 'stale') : (row.last_error ? 'error' : 'pending'),
    // A failed attempt settles polling during its backoff. A new live lease resumes it.
    refreshing: row.leased || (row.next_attempt_at !== null && row.last_error === null),
    lastSuccessAt: row.synced_at?.toISOString() ?? null,
    error: row.last_error,
    retryAt: row.last_error ? row.next_attempt_at?.toISOString() ?? null : null,
  };
}

const SNAPSHOT_COLUMNS = `id, events, synced_at, next_attempt_at, last_error,
  (synced_at >= now() - interval '30 seconds') AS fresh,
  COALESCE(lease_until > now(), false) AS leased`;

/** Read-only with respect to providers: only local SQL and durable refresh requests. */
export async function readExternalSnapshot(viewerUserId: number, from: Date, to: Date): Promise<{
  accounts: SnapshotAccountState[]; pollAfterMs: number | null;
}> {
  const window = normalizeSnapshotWindow(from, to);
  const tenantId = await accountId();
  const accounts = await tx(async (client) => {
    // Every writer takes parent then snapshot locks. This also serializes pruning/cap enforcement.
    const connections = (await client.query<AccountRow>(
      `SELECT id, account_id, user_id, provider, name, color, config, sync_revision
         FROM calendar_accounts WHERE account_id=$1 AND user_id=$2 AND active
         ORDER BY id FOR UPDATE`, [tenantId, viewerUserId],
    )).rows;
    const result: SnapshotAccountState[] = [];
    for (const account of connections) {
      let configured: boolean;
      try {
        configured = isCalendarConfigured(accountRef(account));
      } catch {
        result.push({ ...snapshotState(account, null), status: 'error',
          error: 'Не удалось прочитать настройки календаря. Переподключите календарь.' });
        continue;
      }
      if (!configured) {
        result.push(snapshotState(account, null));
        continue;
      }
      const owner = [tenantId, viewerUserId, account.id, account.sync_revision];
      await client.query(
        `DELETE FROM calendar_external_snapshots
          WHERE account_id=$1 AND user_id=$2 AND calendar_account_id=$3
            AND (source_revision<>$4 OR (last_requested_at < now()-interval '24 hours'
                 AND (lease_until IS NULL OR lease_until <= now())))`, owner,
      );
      let row = (await client.query<SnapshotRow>(
        `SELECT ${SNAPSHOT_COLUMNS} FROM calendar_external_snapshots
          WHERE account_id=$1 AND user_id=$2 AND calendar_account_id=$3 AND source_revision=$4
            AND window_from <= $5 AND window_to >= $6
            AND ((events IS NOT NULL AND last_error IS NULL) OR (window_from=$5 AND window_to=$6))
          ORDER BY (synced_at >= now()-interval '30 seconds') DESC NULLS LAST,
            (events IS NOT NULL) DESC, (window_to-window_from), id
          LIMIT 1 FOR UPDATE`, [...owner, window.from, window.to],
      )).rows[0];
      if (!row) {
        // At most one unexpired lease exists per connection, so there is always an idle eviction candidate.
        await client.query(
          `DELETE FROM calendar_external_snapshots WHERE id IN (
             SELECT id FROM calendar_external_snapshots
              WHERE account_id=$1 AND user_id=$2 AND calendar_account_id=$3
                AND (lease_until IS NULL OR lease_until<=now())
              ORDER BY last_requested_at, id
              LIMIT GREATEST((SELECT count(*) FROM calendar_external_snapshots
                WHERE account_id=$1 AND user_id=$2 AND calendar_account_id=$3)-$4+1, 0)
           )`, [tenantId, viewerUserId, account.id, MAX_WINDOWS],
        );
        row = (await client.query<SnapshotRow>(
          `INSERT INTO calendar_external_snapshots
             (account_id,user_id,calendar_account_id,source_revision,window_from,window_to,next_attempt_at)
           VALUES ($1,$2,$3,$4,$5,$6,now()) RETURNING ${SNAPSHOT_COLUMNS}`,
          [...owner, window.from, window.to],
        )).rows[0]!;
      } else {
        row = (await client.query<SnapshotRow>(
          `UPDATE calendar_external_snapshots
              SET last_requested_at=now(), next_attempt_at=CASE
                WHEN synced_at >= now()-interval '30 seconds' THEN next_attempt_at
                ELSE COALESCE(next_attempt_at,now()) END
            WHERE id=$1 AND account_id=$2 AND user_id=$3 RETURNING ${SNAPSHOT_COLUMNS}`,
          [row.id, tenantId, viewerUserId],
        )).rows[0]!;
      }
      result.push(snapshotState(account, row));
    }
    return result;
  });
  return { accounts, pollAfterMs: accounts.some((item) => item.refreshing || item.status === 'pending') ? POLL_MS : null };
}

/** Reserve a single job across processes; no connection or SQL lock escapes this call. */
export async function claimCalendarSnapshot(): Promise<CalendarSnapshotJob | null> {
  const client = await bypassConnect();
  let inTransaction = false;
  try {
    // GC is an autocommit statement: child-row locks must end before taking parent locks below.
    await client.query(
      `DELETE FROM calendar_external_snapshots WHERE id IN (
         SELECT id FROM calendar_external_snapshots
          WHERE last_requested_at < now()-interval '24 hours'
            AND (lease_until IS NULL OR lease_until<=now())
          ORDER BY last_requested_at,id LIMIT 100 FOR UPDATE SKIP LOCKED
       )`,
    );
    await client.query('BEGIN');
    inTransaction = true;
    const account = (await client.query<AccountRow>(
      `SELECT ca.id,ca.account_id,ca.user_id,ca.provider,ca.name,ca.color,ca.config,ca.sync_revision
         FROM calendar_external_snapshots s JOIN calendar_accounts ca
           ON ca.id=s.calendar_account_id AND ca.account_id=s.account_id AND ca.user_id=s.user_id
        WHERE ca.active AND ca.sync_revision=s.source_revision
          AND s.next_attempt_at<=now() AND (s.lease_until IS NULL OR s.lease_until<=now())
          AND s.last_requested_at>=now()-interval '24 hours'
          AND NOT EXISTS (SELECT 1 FROM calendar_external_snapshots busy
            WHERE busy.calendar_account_id=ca.id AND busy.lease_until>now())
        ORDER BY s.next_attempt_at,s.id LIMIT 1 FOR UPDATE OF ca SKIP LOCKED`,
    )).rows[0];
    if (!account) {
      await client.query('COMMIT');
      inTransaction = false;
      return null;
    }
    const leaseToken = randomUUID();
    const row = (await client.query<{ id: number; window_from: Date; window_to: Date }>(
      `UPDATE calendar_external_snapshots SET lease_token=$5,lease_until=now()+interval '60 seconds',
          attempts=LEAST(attempts+1,1000000),last_attempt_at=now()
        WHERE id=(SELECT id FROM calendar_external_snapshots
          WHERE account_id=$1 AND user_id=$2 AND calendar_account_id=$3 AND source_revision=$4
            AND next_attempt_at<=now() AND (lease_until IS NULL OR lease_until<=now())
            AND NOT EXISTS (SELECT 1 FROM calendar_external_snapshots busy
              WHERE busy.calendar_account_id=$3 AND busy.lease_until>now())
          ORDER BY next_attempt_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING id,window_from,window_to`,
      [account.account_id, account.user_id, account.id, account.sync_revision, leaseToken],
    )).rows[0];
    await client.query('COMMIT');
    inTransaction = false;
    if (!row) return null;
    return { id: row.id, tenantId: account.account_id, userId: account.user_id,
      accountId: account.id, revision: account.sync_revision, leaseToken,
      from: row.window_from, to: row.window_to, ref: accountRef(account) };
  } catch (error) {
    if (inTransaction) await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

const eventSchema = z.object({
  id: z.number().int().safe(), title: z.string(),
  startAt: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  endAt: z.string().refine((value) => Number.isFinite(Date.parse(value))).nullable(),
  allDay: z.boolean(), location: z.string().nullable(), externalId: z.string().nullable(),
}).strict();

function payloadJson(events: ProviderEvent[]): string {
  if (events.length > MAX_EVENTS) {
    throw Object.assign(new Error('В календаре слишком много событий для одного периода'), { code: 'CALENDAR_INCOMPLETE' });
  }
  const parsed = z.array(eventSchema).parse(events);
  const json = JSON.stringify(parsed);
  // PostgreSQL jsonb::text adds spaces; reserve room for these separators in its CHECK limit.
  if (Buffer.byteLength(json, 'utf8') + parsed.length * 20 > MAX_PAYLOAD_BYTES) {
    throw Object.assign(new Error('Ответ календаря превышает допустимый размер'), { code: 'CALENDAR_INCOMPLETE' });
  }
  return json;
}

async function withCurrentJob(
  job: CalendarSnapshotJob, fn: (client: pg.PoolClient) => Promise<boolean>,
): Promise<boolean> {
  return runWithAccount(job.tenantId, () => tx(async (client) => {
    const account = (await client.query(
      `SELECT id FROM calendar_accounts
        WHERE id=$1 AND account_id=$2 AND user_id=$3 AND sync_revision=$4 AND active FOR UPDATE`,
      [job.accountId, job.tenantId, job.userId, job.revision],
    )).rows[0];
    return account ? fn(client) : false;
  }));
}

/** Publish only the currently leased revision; expired workers cannot overwrite newer data. */
export async function completeCalendarSnapshot(job: CalendarSnapshotJob, events: ProviderEvent[]): Promise<boolean> {
  const json = payloadJson(events);
  return withCurrentJob(job, async (client) => {
    const published = (await client.query(
      `UPDATE calendar_external_snapshots SET events=$7::jsonb,synced_at=now(),
          next_attempt_at=NULL,attempts=0,last_error=NULL,lease_token=NULL,lease_until=NULL
        WHERE id=$1 AND account_id=$2 AND user_id=$3 AND calendar_account_id=$4
          AND source_revision=$5 AND lease_token=$6 AND lease_until>now()`,
      [job.id, job.tenantId, job.userId, job.accountId, job.revision, job.leaseToken, json],
    )).rowCount === 1;
    if (!published) return false;
    await client.query(
      `UPDATE calendar_accounts SET last_sync_at=now(),last_error=NULL
        WHERE id=$1 AND account_id=$2 AND user_id=$3 AND sync_revision=$4 AND active`,
      [job.accountId, job.tenantId, job.userId, job.revision],
    );
    return true;
  });
}

/** safeError is a user-facing message, never a provider response, URL or token. */
export async function failCalendarSnapshot(job: CalendarSnapshotJob, safeError: string): Promise<boolean> {
  const message = safeError.slice(0, 500);
  return withCurrentJob(job, async (client) => {
    const failed = (await client.query(
      `UPDATE calendar_external_snapshots SET last_error=$7,
          next_attempt_at=now()+LEAST($8*power(2,LEAST(GREATEST(attempts-1,0),6)),$9)*interval '1 second',
          lease_token=NULL,lease_until=NULL
        WHERE id=$1 AND account_id=$2 AND user_id=$3 AND calendar_account_id=$4
          AND source_revision=$5 AND lease_token=$6 AND lease_until>now()`,
      [job.id, job.tenantId, job.userId, job.accountId, job.revision, job.leaseToken,
        message, RETRY_SECONDS, MAX_RETRY_SECONDS],
    )).rowCount === 1;
    if (!failed) return false;
    await client.query(
      `UPDATE calendar_accounts SET last_error=$5
        WHERE id=$1 AND account_id=$2 AND user_id=$3 AND sync_revision=$4 AND active`,
      [job.accountId, job.tenantId, job.userId, job.revision, message],
    );
    return true;
  });
}
