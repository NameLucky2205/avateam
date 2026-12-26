import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarSnapshotJob } from './snapshot-store.js';

const mocks = vi.hoisted(() => ({
  claim: vi.fn(), complete: vi.fn(), fail: vi.fn(), fetch: vi.fn(), configured: vi.fn(),
  googleConfigured: vi.fn(), runWithAccount: vi.fn(), provider: vi.fn(),
}));
vi.mock('./snapshot-store.js', () => ({
  claimCalendarSnapshot: mocks.claim, completeCalendarSnapshot: mocks.complete, failCalendarSnapshot: mocks.fail,
}));
vi.mock('./provider.js', () => ({ getCalendarProvider: mocks.provider, isCalendarConfigured: mocks.configured }));
vi.mock('./google.js', () => ({ googleOAuthAppConfig: mocks.googleConfigured }));
vi.mock('../db.js', () => ({ runWithAccount: mocks.runWithAccount }));
vi.mock('../logger.js', () => ({ log: () => ({ warn: vi.fn() }) }));

import { calendarSyncErrorText, calendarSyncTick } from './sync-worker.js';
import { createScheduler } from '../runtime/scheduler.js';

const job = {
  id: 21, tenantId: 1, userId: 7, accountId: 11, revision: 3, leaseToken: 'lease-1',
  from: new Date('2030-10-01T00:00:00Z'), to: new Date('2030-11-01T00:00:00Z'),
  ref: { id: 11, provider: 'google', color: '#abc', config: {} },
} as CalendarSnapshotJob;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.claim.mockResolvedValue(job);
  mocks.complete.mockResolvedValue(undefined);
  mocks.fail.mockResolvedValue(undefined);
  mocks.fetch.mockResolvedValue([]);
  mocks.configured.mockReturnValue(true);
  mocks.googleConfigured.mockReturnValue({ clientId: 'test', clientSecret: 'test', redirectUri: 'https://example.invalid' });
  mocks.provider.mockReturnValue({ fetchEvents: mocks.fetch });
  mocks.runWithAccount.mockImplementation((_tenant: number, fn: () => Promise<void>) => fn());
});
afterEach(() => vi.useRealTimers());

describe('calendar snapshot worker', () => {
  it('fetches under the tenant context and persists successful empty results with the lease', async () => {
    await calendarSyncTick();
    expect(mocks.runWithAccount).toHaveBeenCalledWith(1, expect.any(Function));
    expect(mocks.provider).toHaveBeenCalledWith(expect.objectContaining({ id: 11, accountId: 1, userId: 7, syncRevision: 3 }));
    expect(mocks.fetch).toHaveBeenCalledWith(job.from, job.to);
    expect(mocks.complete).toHaveBeenCalledWith(job, []);
    expect(mocks.fail).not.toHaveBeenCalled();
  });

  it('does not publish a successful empty snapshot when Google is not configured', async () => {
    mocks.googleConfigured.mockReturnValue(null);
    await calendarSyncTick();
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.complete).not.toHaveBeenCalled();
    expect(mocks.fail).toHaveBeenCalledWith(job, expect.stringContaining('не настроено'));
  });

  it('retains the old snapshot and records only a safe failure message', async () => {
    mocks.fetch.mockRejectedValue(new Error('failed https://example.invalid/private?token=secret'));
    await calendarSyncTick();
    expect(mocks.complete).not.toHaveBeenCalled();
    expect(mocks.fail.mock.calls[0]?.[1]).not.toContain('secret');
  });

  it('does not overlap ticks and returns the active promise to scheduler shutdown', async () => {
    vi.useFakeTimers();
    let release!: (events: []) => void;
    mocks.fetch.mockReturnValue(new Promise<[]>((resolve) => { release = resolve; }));
    const errors = vi.fn();
    const scheduler = createScheduler(errors);
    scheduler.every(() => calendarSyncTick(), 2_000);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(mocks.claim).toHaveBeenCalledTimes(1);
    let stopped = false;
    const stopping = scheduler.stop().then(() => { stopped = true; });
    await Promise.resolve();
    expect(stopped).toBe(false);
    release([]);
    await stopping;
    expect(mocks.complete).toHaveBeenCalledOnce();
    expect(stopped).toBe(true);
    expect(errors).not.toHaveBeenCalled();
  });

  it('does no provider work when the queue is empty', async () => {
    mocks.claim.mockResolvedValue(null);
    await calendarSyncTick();
    expect(mocks.provider).not.toHaveBeenCalled();
  });
});

describe('calendar sync errors', () => {
  it('distinguishes incomplete data and timeouts without exposing provider text', () => {
    expect(calendarSyncErrorText({ code: 'CALENDAR_INCOMPLETE' })).toContain('меньший период');
    expect(calendarSyncErrorText(new DOMException('secret', 'TimeoutError'))).toContain('не ответил вовремя');
    expect(calendarSyncErrorText(new Error('401 bearer=secret'))).toContain('Переподключите');
    expect(calendarSyncErrorText(new Error('secret'))).not.toContain('secret');
  });
});
