import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ query: vi.fn(), bypassQuery: vi.fn(), permission: vi.fn(), prefs: vi.fn(), visible: vi.fn(), send: vi.fn() }));
vi.mock('./db.js', () => ({ pool: { query: mocks.query }, bypassQuery: mocks.bypassQuery, bypassConnect: vi.fn(), runWithAccount: (_id: number, fn: () => unknown) => fn() }));
vi.mock('./permission-context.js', () => ({ runWithPermissionRole: mocks.permission }));
vi.mock('./notifications.js', () => ({ getPrefs: mocks.prefs, notifyMany: vi.fn() }));
vi.mock('./records.js', () => ({ recordVisibleTo: mocks.visible }));
vi.mock('./channels/telegram.js', () => ({ sendTelegram: mocks.send }));
vi.mock('./dev/project-access.js', () => ({ projectRecordScopeSql: () => 'TRUE' }));
vi.mock('./logger.js', () => ({ log: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn() }) }));
vi.mock('./channels/bots/store.js', () => ({ purgeSeenEvents: vi.fn() }));
vi.mock('./events.js', () => ({ emit: vi.fn() }));
vi.mock('./helpdesk/operators.js', () => ({ lineOperators: vi.fn() }));
vi.mock('./helpdesk/escalation.js', () => ({ escalationTick: vi.fn(), scheduleEscalation: vi.fn() }));
vi.mock('./helpdesk/sla-attention.js', () => ({ slaAttentionTick: vi.fn() }));
vi.mock('./channels/bots/files.js', () => ({ channelFilesTick: vi.fn() }));
vi.mock('./mcp/key-expiry-notify.js', () => ({ keyExpiryTick: vi.fn() }));
vi.mock('./notification-digest.js', () => ({ notificationDigestTick: vi.fn() }));
vi.mock('./crm/lifecycle.js', () => ({ tickCrmLifecycle: vi.fn() }));
vi.mock('./webhooks/delivery.js', () => ({ dispatchEvent: vi.fn(), tickWebhookRetries: vi.fn() }));
vi.mock('./workflows/triggers.js', () => ({ prepareDomainEvent: vi.fn(async () => async () => true), tickSchedules: vi.fn() }));
vi.mock('./calc.js', () => ({ recomputeRecordCalc: vi.fn() }));
vi.mock('./planners/model.js', () => ({ tickPlanners: vi.fn() }));
vi.mock('./report-subscriptions.js', () => ({ tickReportSubscriptions: vi.fn() }));
vi.mock('./email/model.js', () => ({ sendQueuedMessage: vi.fn() }));
vi.mock('./outbox-drain.js', () => ({ drainQueue: vi.fn(), failJob: vi.fn(), MAX_JOBS_PER_TICK: 20 }));
vi.mock('./app-logs/retention.js', () => ({ APP_LOGS_SWEEP_INTERVAL_MS: 1000, APP_LOGS_SWEEP_STARTUP_DELAY_MS: 1000, sweepAppLogs: vi.fn() }));
import { telegramNotifyTick } from './worker.js';

const pending = (count: number) => Array.from({ length: count }, (_, index) => ({ id: index + 1, accountId: 1, userId: index + 1 }));
const closed = () => mocks.bypassQuery.mock.calls.filter(([sql]) => String(sql).startsWith('UPDATE notifications')).map(call => call[1]![0]);
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('TELEGRAM_BOT_TOKEN', 'unit');
  mocks.bypassQuery.mockImplementation(async (sql: string) => ({ rows: sql.includes('SELECT n.id') ? pending(2) : [], rowCount: 1 }));
  mocks.query.mockImplementation(async (_sql: string, params: number[]) => {
    const id = params[0]!;
    return { rows: [{ text: 'message-' + id, type: 'comment', recordId: id * 10, chatId: 'chat-' + id, role: 'member', isStaff: true }] };
  });
  mocks.permission.mockImplementation(async (_id: number, fn: () => unknown) => fn());
  mocks.prefs.mockResolvedValue({ mutedTypes: [], channels: {} });
  mocks.visible.mockResolvedValue(true);
  mocks.send.mockResolvedValue(true);
});
afterEach(() => vi.unstubAllEnvs());

describe('очередь Telegram не блокируется отменённым уведомлением', () => {
  it('закрывает уведомление пользователя, заблокированного после опроса, и доставляет следующее', async () => {
    mocks.permission.mockImplementation(async (id: number, fn: () => unknown) => {
      if (id === 1) throw Object.assign(new Error('Пользователь недоступен'), { status: 403 });
      return fn();
    });
    await telegramNotifyTick();
    expect(mocks.bypassQuery.mock.calls[0]![0]).toContain("u.status='active'");
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send).toHaveBeenCalledWith('chat-2', 'message-2');
    expect(closed()).toEqual([1, 2]);
  });

  it('закрывает mute и отозванный доступ, не оставляя их впереди разрешённой доставки', async () => {
    mocks.bypassQuery.mockImplementation(async (sql: string) => ({ rows: sql.includes('SELECT n.id') ? pending(3) : [], rowCount: 1 }));
    mocks.prefs.mockImplementation(async (id: number) => ({ mutedTypes: id === 1 ? ['comment'] : [], channels: {} }));
    mocks.visible.mockImplementation(async (id: number) => id !== 20);
    await telegramNotifyTick();
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send).toHaveBeenCalledWith('chat-3', 'message-3');
    expect(closed()).toEqual([1, 2, 3]);
  });

  it('оставляет ошибку транспорта для повтора, продолжая остальные доставки', async () => {
    mocks.send.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await telegramNotifyTick();
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(closed()).toEqual([2]);
  });
});
