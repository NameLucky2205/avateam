import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn(), release: vi.fn(), configured: vi.fn() }));
vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: async (fn: (client: { query: typeof mocks.query }) => Promise<unknown>) => fn({ query: mocks.query }),
  bypassConnect: async () => ({ query: mocks.query, release: mocks.release }),
  runWithAccount: (_account: number, fn: () => unknown) => fn(),
}));
vi.mock('../metamodel.js', () => ({ accountId: async () => 11 }));
vi.mock('./provider.js', () => ({ isCalendarConfigured: mocks.configured }));

import {
  claimCalendarSnapshot, completeCalendarSnapshot, failCalendarSnapshot, normalizeSnapshotWindow, readExternalSnapshot,
  type CalendarSnapshotJob,
} from './snapshot-store.js';

const job: CalendarSnapshotJob = {
  id: 1, tenantId: 11, userId: 22, accountId: 33, revision: 1,
  leaseToken: '00000000-0000-4000-8000-000000000001',
  from: new Date('2030-01-01T00:00:00Z'), to: new Date('2030-02-01T00:00:00Z'),
  ref: { id: 33, provider: 'ics', color: '#000000', config: { url: 'https://example.invalid/calendar.ics' } },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.query.mockReset();
  mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });
  mocks.configured.mockReturnValue(true);
});

describe('canonical external calendar windows', () => {
  it('pads UTC days without changing the supplied dates', () => {
    const from = new Date('2030-03-30T23:30:00-07:00');
    const to = new Date('2030-04-02T00:00:00Z');
    const window = normalizeSnapshotWindow(from, to);
    expect(window.from.toISOString()).toBe('2030-03-30T00:00:00.000Z');
    expect(window.to.toISOString()).toBe('2030-04-03T00:00:00.000Z');
    expect(from.toISOString()).toBe('2030-03-31T06:30:00.000Z');
  });

  it('rejects invalid, inverted and unbounded requests before touching the database', async () => {
    for (const [from, to] of [
      [new Date('invalid'), new Date()],
      [new Date('2030-01-02'), new Date('2030-01-01')],
      [new Date('2030-01-01'), new Date('2032-01-01')],
      [new Date(8.64e15 - 1000), new Date(8.64e15)],
    ]) {
      await expect(readExternalSnapshot(22, from!, to!)).rejects.toMatchObject({ status: 400 });
    }
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('accepts the 400-day bound and rejects one millisecond more', () => {
    const from = new Date('2030-01-01T12:00:00Z');
    expect(() => normalizeSnapshotWindow(from, new Date(from.getTime() + 400 * 86_400_000))).not.toThrow();
    expect(() => normalizeSnapshotWindow(from, new Date(from.getTime() + 400 * 86_400_000 + 1))).toThrow();
  });
});

describe('external snapshot store boundaries', () => {
  it('does not enqueue an unconfigured connection or expose its config', async () => {
    mocks.configured.mockReturnValue(false);
    mocks.query.mockResolvedValueOnce({ rows: [{
      id: 33, provider: 'ics', name: 'Calendar', color: '#000000', config: {}, sync_revision: 1,
    }] });
    const result = await readExternalSnapshot(22, new Date('2030-01-01'), new Date('2030-02-01'));
    expect(result.accounts).toEqual([{
      accountId: 33, provider: 'ics', name: 'Calendar', color: '#000000', events: null,
      status: 'unconfigured', refreshing: false, lastSuccessAt: null, error: null, retryAt: null,
    }]);
    expect(result.pollAfterMs).toBeNull();
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });

  it('isolates corrupt stored credentials and still enqueues the next connection', async () => {
    mocks.configured.mockImplementationOnce(() => { throw new Error('private decryption detail'); });
    const connection = { id: 33, account_id: 11, user_id: 22, provider: 'ics',
      name: 'Calendar', color: '#000000', config: {}, sync_revision: 1 };
    mocks.query.mockResolvedValueOnce({ rows: [connection, { ...connection, id: 34 }] })
      .mockResolvedValueOnce({ rows: [] }) // cleanup for the healthy connection
      .mockResolvedValueOnce({ rows: [] }) // no covering snapshot
      .mockResolvedValueOnce({ rows: [] }) // enforce window limit
      .mockResolvedValueOnce({ rows: [{ id: 1, events: null, synced_at: null,
        next_attempt_at: new Date(), last_error: null, fresh: false, leased: false }] });
    const result = await readExternalSnapshot(22, new Date('2030-01-01'), new Date('2030-02-01'));
    expect(result.accounts[0]).toMatchObject({ accountId: 33, events: null, status: 'error',
      refreshing: false, lastSuccessAt: null, retryAt: null,
      error: 'Не удалось прочитать настройки календаря. Переподключите календарь.' });
    expect(result.accounts[1]).toMatchObject({ accountId: 34, status: 'pending', refreshing: true });
    expect(JSON.stringify(result)).not.toContain('private decryption detail');
    expect(mocks.query.mock.calls[4]?.[1].slice(0, 3)).toEqual([11, 22, 34]);
    expect(mocks.query).toHaveBeenCalledTimes(5);
  });

  it('rejects malformed or excessive provider payloads before publishing', async () => {
    const event = { id: -1, title: 'event', startAt: '2030-01-01T10:00:00Z', endAt: null,
      allDay: false, location: null, externalId: 'one' };
    await expect(completeCalendarSnapshot(job, Array.from({ length: 5001 }, () => event)))
      .rejects.toMatchObject({ code: 'CALENDAR_INCOMPLETE' });
    await expect(completeCalendarSnapshot(job, [{ ...event, title: 'x'.repeat(5 * 1024 * 1024) }]))
      .rejects.toMatchObject({ code: 'CALENDAR_INCOMPLETE' });
    await expect(completeCalendarSnapshot(job, [{ ...event, startAt: 'invalid' }])).rejects.toThrow();
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it.each(['success', 'failure'] as const)('updates connection status after an accepted %s result', async (result) => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: job.accountId }] })
      .mockResolvedValueOnce({ rowCount: 1 });
    expect(await (result === 'success'
      ? completeCalendarSnapshot(job, []) : failCalendarSnapshot(job, 'Сервис недоступен'))).toBe(true);
    const [sql, params] = mocks.query.mock.calls[2]!;
    expect(sql).toContain('UPDATE calendar_accounts SET');
    expect(sql).toContain('AND account_id=$2 AND user_id=$3 AND sync_revision=$4 AND active');
    expect(params.slice(0, 4)).toEqual([job.accountId, job.tenantId, job.userId, job.revision]);
    if (result === 'success') expect(sql).toContain('last_sync_at=now(),last_error=NULL');
    else {
      expect(sql).not.toContain('last_sync_at=');
      expect(params[4]).toBe('Сервис недоступен');
    }
  });

  it.each(['success', 'failure'] as const)('does not update connection status for a rejected %s lease', async (result) => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: job.accountId }] })
      .mockResolvedValueOnce({ rowCount: 0 });
    expect(await (result === 'success'
      ? completeCalendarSnapshot(job, []) : failCalendarSnapshot(job, 'Сервис недоступен'))).toBe(false);
    expect(mocks.query).toHaveBeenCalledTimes(2);
  });

  it('commits and releases the claim connection before returning work', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] }) // bounded retention cleanup, autocommit
      .mockResolvedValueOnce({ rows: [] }) // BEGIN
      .mockResolvedValueOnce({ rows: [{ id: 33, account_id: 11, user_id: 22,
        sync_revision: 1, provider: 'ics', color: '#000000', config: {} }] })
      .mockResolvedValueOnce({ rows: [{ id: 1, window_from: job.from, window_to: job.to }] })
      .mockResolvedValueOnce({ rows: [] }); // COMMIT
    const claimed = await claimCalendarSnapshot();
    expect(claimed).toMatchObject({ id: 1, tenantId: 11, userId: 22, accountId: 33, revision: 1 });
    expect(claimed?.leaseToken).toMatch(/^[\da-f-]{36}$/);
    // The initial SELECT's MVCC snapshot can predate a concurrent claim's commit.
    // This second check executes with a fresh snapshot after the parent row is locked.
    expect(mocks.query.mock.calls[3]?.[0]).toContain('WHERE busy.calendar_account_id=$3 AND busy.lease_until>now()');
    expect(mocks.query.mock.calls.at(-1)?.[0]).toBe('COMMIT');
    expect(mocks.release).toHaveBeenCalledOnce();
  });
});
