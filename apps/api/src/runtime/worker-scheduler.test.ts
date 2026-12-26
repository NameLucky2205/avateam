import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ query: vi.fn(), bypassQuery: vi.fn(), permission: vi.fn(), prefs: vi.fn(), visible: vi.fn(), send: vi.fn(), connect: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query: mocks.query }, bypassQuery: mocks.bypassQuery, bypassConnect: mocks.connect, runWithAccount: (_id: number, fn: () => unknown) => fn() }));
vi.mock('../permission-context.js', () => ({ runWithPermissionRole: mocks.permission }));
vi.mock('../notifications.js', () => ({ getPrefs: mocks.prefs, notifyMany: vi.fn() }));
vi.mock('../records.js', () => ({ recordVisibleTo: mocks.visible }));
vi.mock('../channels/telegram.js', () => ({ sendTelegram: mocks.send }));
vi.mock('../dev/project-access.js', () => ({ projectRecordScopeSql: () => 'TRUE' }));
vi.mock('../logger.js', () => ({ log: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn() }) }));
vi.mock('../channels/bots/store.js', () => ({ purgeSeenEvents: vi.fn() }));
vi.mock('../events.js', () => ({ emit: vi.fn() }));
vi.mock('../helpdesk/operators.js', () => ({ lineOperators: vi.fn() }));
vi.mock('../helpdesk/escalation.js', () => ({ escalationTick: vi.fn(), scheduleEscalation: vi.fn() }));
vi.mock('../helpdesk/sla-attention.js', () => ({ slaAttentionTick: vi.fn() }));
vi.mock('../channels/bots/files.js', () => ({ channelFilesTick: vi.fn() }));
vi.mock('../mcp/key-expiry-notify.js', () => ({ keyExpiryTick: vi.fn() }));
vi.mock('../notification-email.js', () => ({ EMAIL_RECIPIENTS_SQL: 'mock recipients', notificationEmailTick: vi.fn(async () => {}) }));
vi.mock('../notification-digest.js', () => ({ notificationDigestTick: vi.fn() }));
vi.mock('../crm/lifecycle.js', () => ({ tickCrmLifecycle: vi.fn() }));
vi.mock('../calendar/sync-worker.js', () => ({ calendarSyncTick: vi.fn() }));
vi.mock('../webhooks/delivery.js', () => ({ dispatchEvent: vi.fn(), tickWebhookRetries: vi.fn() }));
vi.mock('../workflows/triggers.js', () => ({ prepareDomainEvent: vi.fn(async () => async () => true), tickSchedules: vi.fn() }));
vi.mock('../calc.js', () => ({ recomputeRecordCalc: vi.fn() }));
vi.mock('../planners/model.js', () => ({ tickPlanners: vi.fn() }));
vi.mock('../report-subscriptions.js', () => ({ tickReportSubscriptions: vi.fn() }));
vi.mock('../email/model.js', () => ({ sendQueuedMessage: vi.fn() }));
vi.mock('../outbox-drain.js', () => ({ drainQueue: vi.fn(), failJob: vi.fn(), MAX_JOBS_PER_TICK: 20 }));
vi.mock('../app-logs/retention.js', () => ({ APP_LOGS_SWEEP_INTERVAL_MS: 1000, APP_LOGS_SWEEP_STARTUP_DELAY_MS: 1000, sweepAppLogs: vi.fn() }));
import { startWorker, stopWorker } from '../worker.js';
import { sweepAppLogs } from '../app-logs/retention.js';
import { drainQueue } from '../outbox-drain.js';
import { notificationEmailTick } from '../notification-email.js';
import { calendarSyncTick } from '../calendar/sync-worker.js';
import { prepareDomainEvent } from '../workflows/triggers.js';


beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.mocked(drainQueue).mockResolvedValue({ processed: 0, hitLimit: false });
  vi.mocked(calendarSyncTick).mockReset().mockResolvedValue(undefined);
});
afterEach(async () => {
  await stopWorker();
  vi.useRealTimers();
});

describe('worker timer ownership', () => {
  it('owns all 24 intervals and 15 startup timers; repeated start/stop is safe', async () => {
    const worker = startWorker();
    expect(vi.getTimerCount()).toBe(39);
    expect(startWorker()).toBe(worker);
    const stopped = stopWorker();
    expect(worker.stop()).toBe(stopped);
    expect(vi.getTimerCount()).toBe(0);
    await stopped;
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(drainQueue).not.toHaveBeenCalled();
    expect(sweepAppLogs).not.toHaveBeenCalled();
    expect(calendarSyncTick).not.toHaveBeenCalled();
    expect(notificationEmailTick).not.toHaveBeenCalled();
  });

  it('waits for the actual app-log sweep and refuses restart while draining', async () => {
    let finish!: (count: number) => void;
    const work = new Promise<number>((resolve) => { finish = resolve; });
    vi.mocked(sweepAppLogs).mockReturnValue(work);
    const worker = startWorker(1_000_000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sweepAppLogs).toHaveBeenCalledTimes(2);
    const stopped = stopWorker();
    expect(startWorker()).toBe(worker);
    expect(vi.getTimerCount()).toBe(0);
    let done = false;
    void stopped.then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    finish(0);
    await stopped;
    const restarted = startWorker();
    expect(restarted).not.toBe(worker);
    expect(vi.getTimerCount()).toBe(39);
    await restarted.stop();
  });

  it('waits for the active calendar refresh and cancels its subsequent ticks', async () => {
    let finish!: () => void;
    vi.mocked(calendarSyncTick).mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
    const worker = startWorker(1_000_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(calendarSyncTick).toHaveBeenCalledOnce();
    let done = false;
    const stopped = worker.stop().then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    finish();
    await stopped;
    await vi.advanceTimersByTimeAsync(6_000);
    expect(done).toBe(true);
    expect(calendarSyncTick).toHaveBeenCalledOnce();
  });

  it('finishes an acquired outbox transaction but starts no further job after stop', async () => {
    let selected!: (value: { rows: object[] }) => void;
    const selectedJob = new Promise<{ rows: object[] }>((resolve) => { selected = resolve; });
    const client = {
      query: vi.fn(async (sql: string) => sql.includes('SELECT o.id') ? selectedJob : { rows: [] }),
      release: vi.fn(),
    };
    mocks.connect.mockResolvedValue(client);
    vi.mocked(drainQueue).mockImplementation(async (processOne) => {
      const worked = await processOne();
      expect(worked).toBe(true);
      expect(await processOne()).toBe(false);
      return { processed: 1, hitLimit: false };
    });
    const worker = startWorker(5);
    await vi.advanceTimersByTimeAsync(5);
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    const stopped = worker.stop();
    let done = false;
    void stopped.then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    selected({ rows: [{ id: 1, event_id: '13', account_id: 1, type: 'record.updated', aggregate_id: 2, payload: {} }] });
    await stopped;
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(client.query).toHaveBeenCalledWith('COMMIT');
    expect(prepareDomainEvent).toHaveBeenCalledWith(1, 'record.updated', { recordId: 2 }, '13');
    expect(client.query).toHaveBeenCalledWith("UPDATE outbox SET status='done' WHERE id=$1", [1]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});
