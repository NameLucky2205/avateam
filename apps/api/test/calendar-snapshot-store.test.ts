import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bypassQuery, pool, runWithAccount } from '../src/db.js';
import { updateAccount } from '../src/calendar/model.js';
import {
  claimCalendarSnapshot, completeCalendarSnapshot, failCalendarSnapshot, readExternalSnapshot,
  type CalendarSnapshotJob,
} from '../src/calendar/snapshot-store.js';
import { hasMigration, inRolledBackTx, migrationSql } from './migration-fixture.js';

// Database integration suite: run by CI after migrations, never a local Docker dependency.
const SLOW = { timeout: 60_000 };
const marker = `snapshot-${randomUUID()}`;
const from = new Date('2030-01-01T00:00:00Z');
const to = new Date('2030-02-01T00:00:00Z');
let tenantA: number;
let tenantB: number;
let owner: number;
let colleague: number;
let otherOwner: number;

async function connection(): Promise<number> {
  return (await bypassQuery<{ id: number }>(
    `INSERT INTO calendar_accounts(account_id,user_id,provider,name,config)
     VALUES ($1,$2,'ics',$3,$4::jsonb) RETURNING id`,
    [tenantA, owner, marker, JSON.stringify({ url: 'https://example.invalid/calendar.ics' })],
  )).rows[0]!.id;
}

async function snapshot(connectionId: number): Promise<{ id: number; events: unknown; next_attempt_at: Date }> {
  return (await bypassQuery<{ id: number; events: unknown; next_attempt_at: Date }>(
    `SELECT id,events,next_attempt_at FROM calendar_external_snapshots WHERE calendar_account_id=$1`,
    [connectionId],
  )).rows[0]!;
}

async function leasedJob(connectionId: number): Promise<CalendarSnapshotJob> {
  const row = await snapshot(connectionId);
  const leaseToken = randomUUID();
  await bypassQuery(`UPDATE calendar_external_snapshots
    SET lease_token=$2,lease_until=now()+interval '1 minute',attempts=1 WHERE id=$1`, [row.id, leaseToken]);
  return { id: row.id, tenantId: tenantA, userId: owner, accountId: connectionId, revision: 1,
    leaseToken, from, to, ref: { id: connectionId, provider: 'ics', color: '#000000', config: {} } };
}

beforeAll(async () => {
  [tenantA, tenantB] = (await bypassQuery<{ id: number }>(
    `INSERT INTO accounts(name) VALUES ($1),($2) RETURNING id`, [marker, `${marker}-other`],
  )).rows.map((row) => row.id) as [number, number];
  [owner, colleague, otherOwner] = (await bypassQuery<{ id: number }>(
    `INSERT INTO users(account_id,login,name) VALUES ($1,$3,'Owner'),($1,$4,'Colleague'),($2,$5,'Other') RETURNING id`,
    [tenantA, tenantB, marker, `${marker}-colleague`, `${marker}-other`],
  )).rows.map((row) => row.id) as [number, number, number];
}, 60_000);

afterEach(async () => {
  if (tenantA) await bypassQuery('DELETE FROM calendar_accounts WHERE account_id=$1', [tenantA]);
});
afterAll(async () => {
  if (!tenantA) return;
  await bypassQuery('DELETE FROM users WHERE account_id=ANY($1::bigint[])', [[tenantA, tenantB]]);
  await bypassQuery('DELETE FROM accounts WHERE id=ANY($1::bigint[])', [[tenantA, tenantB]]);
});

describe('durable calendar snapshots (PostgreSQL)', () => {
  it('replays the migration and enforces its RLS/owner constraints', async () => {
    if (hasMigration('0276_calendar_external_snapshots.sql')) {
      await inRolledBackTx(async (client) => {
        const sql = migrationSql('0276_calendar_external_snapshots.sql');
        await client.query(sql);
        await client.query(sql);
      });
    }
    const id = await connection();
    await runWithAccount(tenantA, () => readExternalSnapshot(owner, from, to));
    expect((await runWithAccount(tenantB, () => pool.query(
      'SELECT id FROM calendar_external_snapshots WHERE calendar_account_id=$1', [id],
    ))).rows).toEqual([]);
    expect((await runWithAccount(tenantA, () => readExternalSnapshot(colleague, from, to))).accounts).toEqual([]);
    expect((await runWithAccount(tenantB, () => readExternalSnapshot(otherOwner, from, to))).accounts).toEqual([]);
    await expect(bypassQuery(
      `INSERT INTO calendar_external_snapshots(account_id,user_id,calendar_account_id,source_revision,window_from,window_to)
       VALUES ($1,$2,$3,1,'2040-01-01T00:00:00Z','2040-02-01T00:00:00Z')`, [tenantB, otherOwner, id],
    )).rejects.toMatchObject({ code: '23503' });
  }, SLOW.timeout);

  it('keeps successful empty data distinct from a cold miss and preserves it across errors', async () => {
    const id = await connection();
    const cold = await runWithAccount(tenantA, () => readExternalSnapshot(owner, from, to));
    expect(cold.accounts[0]).toMatchObject({ status: 'pending', events: null });
    const job = await leasedJob(id);
    expect(await completeCalendarSnapshot(job, [])).toBe(true);
    const fresh = await runWithAccount(tenantA, () => readExternalSnapshot(owner, from, to));
    expect(fresh.accounts[0]).toMatchObject({ status: 'fresh', events: [], refreshing: false });
    expect(fresh.pollAfterMs).toBeNull();
    const parentSuccess = (await bypassQuery('SELECT last_sync_at,last_error FROM calendar_accounts WHERE id=$1', [id])).rows[0]!;
    expect(parentSuccess.last_sync_at).toBeInstanceOf(Date);
    expect(parentSuccess.last_error).toBeNull();
    await bypassQuery(`UPDATE calendar_external_snapshots SET synced_at=now()-interval '1 minute'
      WHERE calendar_account_id=$1`, [id]);
    await runWithAccount(tenantA, () => readExternalSnapshot(owner, from, to));
    const failedJob = await leasedJob(id);
    expect(await failCalendarSnapshot(failedJob, 'Календарь временно недоступен')).toBe(true);
    const beforePoll = await snapshot(id);
    const stale = await runWithAccount(tenantA, () => readExternalSnapshot(owner, from, to));
    expect(stale.accounts[0]).toMatchObject({ status: 'stale', events: [], refreshing: false,
      error: 'Календарь временно недоступен' });
    expect(stale.pollAfterMs).toBeNull();
    expect((await snapshot(id)).next_attempt_at).toEqual(beforePoll.next_attempt_at);
    const parentFailure = (await bypassQuery('SELECT last_sync_at,last_error FROM calendar_accounts WHERE id=$1', [id])).rows[0]!;
    expect(parentFailure.last_sync_at).toEqual(parentSuccess.last_sync_at);
    expect(parentFailure.last_error).toBe('Календарь временно недоступен');
  }, SLOW.timeout);

  it('rejects an expired lease and results from a replaced or disabled source', async () => {
    const id = await connection();
    await runWithAccount(tenantA, () => readExternalSnapshot(owner, from, to));
    const expired = await leasedJob(id);
    await bypassQuery("UPDATE calendar_accounts SET last_error='Предыдущая ошибка' WHERE id=$1", [id]);
    await bypassQuery(`UPDATE calendar_external_snapshots SET lease_until=now()-interval '1 second' WHERE id=$1`, [expired.id]);
    expect(await completeCalendarSnapshot(expired, [])).toBe(false);
    expect((await bypassQuery('SELECT last_sync_at,last_error FROM calendar_accounts WHERE id=$1', [id])).rows[0])
      .toEqual({ last_sync_at: null, last_error: 'Предыдущая ошибка' });
    const replaced = await leasedJob(id);
    await bypassQuery('UPDATE calendar_accounts SET sync_revision=sync_revision+1 WHERE id=$1', [id]);
    expect(await completeCalendarSnapshot(replaced, [])).toBe(false);
    const cold = await runWithAccount(tenantA, () => readExternalSnapshot(owner, from, to));
    expect(cold.accounts[0]).toMatchObject({ events: null, status: 'pending' });
    await bypassQuery('UPDATE calendar_accounts SET active=false WHERE id=$1', [id]);
    expect((await runWithAccount(tenantA, () => readExternalSnapshot(owner, from, to))).accounts).toEqual([]);
    expect(await failCalendarSnapshot({ ...replaced, revision: 2 }, 'Недоступен')).toBe(false);
    await bypassQuery('DELETE FROM calendar_accounts WHERE id=$1', [id]);
    expect(await snapshot(id)).toBeUndefined();
  }, SLOW.timeout);

  it('keeps presentation edits cached and invalidates only real active transitions through updateAccount', async () => {
    const id = await connection();
    const viewer = { userId: owner, role: 'member' as const, isStaff: true };
    await runWithAccount(tenantA, () => readExternalSnapshot(owner, from, to));
    expect(await completeCalendarSnapshot(await leasedJob(id), [])).toBe(true);
    const cachedId = (await snapshot(id)).id;
    const revision = async (): Promise<number> => (await bypassQuery<{ sync_revision: number }>(
      'SELECT sync_revision FROM calendar_accounts WHERE id=$1', [id],
    )).rows[0]!.sync_revision;

    await expect(runWithAccount(tenantA, () => updateAccount({ ...viewer, userId: colleague }, id, { active: false })))
      .rejects.toMatchObject({ status: 404 });
    await expect(runWithAccount(tenantB, () => updateAccount({ ...viewer, userId: otherOwner }, id, { active: false })))
      .rejects.toMatchObject({ status: 404 });
    await runWithAccount(tenantA, () => updateAccount(viewer, id, { name: 'Renamed calendar', color: '#123456', active: true }));
    expect(await revision()).toBe(1);
    expect((await snapshot(id)).id).toBe(cachedId);
    const renamed = await runWithAccount(tenantA, () => readExternalSnapshot(owner, from, to));
    expect(renamed.accounts[0]).toMatchObject({ name: 'Renamed calendar', color: '#123456', status: 'fresh', events: [] });

    await runWithAccount(tenantA, () => updateAccount(viewer, id, { active: false }));
    expect(await revision()).toBe(2);
    expect(await snapshot(id)).toBeUndefined();
    expect((await runWithAccount(tenantA, () => readExternalSnapshot(owner, from, to))).accounts).toEqual([]);
    await runWithAccount(tenantA, () => updateAccount(viewer, id, { active: false }));
    expect(await revision()).toBe(2);

    await runWithAccount(tenantA, () => updateAccount(viewer, id, { active: true }));
    expect(await revision()).toBe(3);
    const reenabled = await runWithAccount(tenantA, () => readExternalSnapshot(owner, from, to));
    expect(reenabled.accounts[0]).toMatchObject({ status: 'pending', events: null });
    expect((await snapshot(id)).id).not.toBe(cachedId);
  }, SLOW.timeout);

  it.each([false, true])('gives a smaller window its own attempt after a covering failure (prior success: %s)', async (priorSuccess) => {
    const id = await connection();
    await runWithAccount(tenantA, () => readExternalSnapshot(owner, from, new Date('2031-01-01')));
    if (priorSuccess) {
      expect(await completeCalendarSnapshot(await leasedJob(id), [])).toBe(true);
      await bypassQuery("UPDATE calendar_external_snapshots SET synced_at=now()-interval '1 minute' WHERE calendar_account_id=$1", [id]);
    }
    expect(await failCalendarSnapshot(await leasedJob(id), 'Выберите меньший период')).toBe(true);
    const month = await runWithAccount(tenantA, () => readExternalSnapshot(owner, from, to));
    expect(month.accounts[0]).toMatchObject({ status: 'pending', events: null, error: null, refreshing: true });
    expect((await bypassQuery('SELECT id FROM calendar_external_snapshots WHERE calendar_account_id=$1', [id])).rows)
      .toHaveLength(2);
  }, SLOW.timeout);

  it('bounds simultaneous distinct window requests to eight rows per connection', async () => {
    const id = await connection();
    await Promise.all(Array.from({ length: 16 }, (_, index) => runWithAccount(tenantA, () =>
      readExternalSnapshot(owner, new Date(Date.UTC(2040 + index, 0, 1)), new Date(Date.UTC(2040 + index, 1, 1))),
    )));
    const rows = (await bypassQuery('SELECT id FROM calendar_external_snapshots WHERE calendar_account_id=$1', [id])).rows;
    expect(rows).toHaveLength(8);
  }, SLOW.timeout);

  it('serializes concurrent claims for different windows of one connection', async () => {
    const id = await connection();
    await runWithAccount(tenantA, () => readExternalSnapshot(owner, from, to));
    await runWithAccount(tenantA, () => readExternalSnapshot(owner, new Date('2031-01-01'), new Date('2031-02-01')));
    await bypassQuery(`UPDATE calendar_external_snapshots SET next_attempt_at='1900-01-01T00:00:00Z'
      WHERE calendar_account_id=$1`, [id]);
    const jobs = await Promise.all([claimCalendarSnapshot(), claimCalendarSnapshot()]);
    expect(jobs.filter((job) => job?.accountId === id)).toHaveLength(1);
    expect((await bypassQuery(`SELECT id FROM calendar_external_snapshots
      WHERE calendar_account_id=$1 AND lease_until>now()`, [id])).rows).toHaveLength(1);
  }, SLOW.timeout);
});
