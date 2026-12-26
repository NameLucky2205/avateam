import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn(), clientQuery: vi.fn(), release: vi.fn(), bypassQuery: vi.fn(), sendTelegram: vi.fn(), assigned: true }));
vi.mock('./db.js', () => ({ pool: { query: mocks.query, connect: async () => ({ query: mocks.clientQuery, release: mocks.release }) },
  currentAccountId: () => 1, runWithAccount: (_account: number, fn: () => unknown) => fn(),
  bypassQuery: mocks.bypassQuery, bypassConnect: vi.fn(), tx: vi.fn() }));
vi.mock('./metamodel.js', () => ({ accountId: async () => 1, accountTimezone: async () => 'UTC' }));
vi.mock('./channels/telegram.js', () => ({ sendTelegram: mocks.sendTelegram }));
vi.mock('./user-timezone.js', () => ({ userTimezone: async () => 'UTC' }));
import { listNotifications, markRead, notificationDigest } from './notifications.js';
import { notificationDigestTick } from './notification-digest.js';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.assigned = true;
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('u.permission_role_id')) return { rows: [{ roleId: mocks.assigned ? 4 : null, active: true, status: 'active' }] };
    if (sql.includes('FROM permission_role_rules')) return { rows: [{ objectTypeId: 42, canView: true, canCreate: false, canEdit: false, canDelete: false, rowScope: 'own' }] };
    if (sql.startsWith('SELECT role,is_staff')) return { rows: [{ role: 'member', isStaff: true }] };
    if (sql.includes('COUNT(*)::int AS c')) return { rows: [{ c: 0 }] };
    return { rows: [] };
  });
  mocks.bypassQuery.mockResolvedValue({ rows: [{ accountId: 1, userId: 7 }] });
  mocks.clientQuery.mockImplementation(async (sql: string) => {
    if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }] };
    if (sql.includes('SELECT p.digest_time')) return { rows: [{ time: '09:00', days: [1, 2, 3, 4, 5], last: null, chatId: 'unit', role: 'member', isStaff: true }] };
    return { rows: [] };
  });
});
afterEach(() => vi.unstubAllEnvs());

function assertFullRecipientScope(sql: string): void {
  expect(sql).toContain('r.deleted_at IS NULL');
  expect(sql).toContain('read_perm.can_view');
  expect(sql).toContain("WHEN 'own'");
  expect(sql).toContain("WHEN 'team'");
  expect(sql).toContain('r.object_type_id=ANY(');
  expect(sql).toContain('n.record_id IS NULL OR');
}

describe('уведомления наследуют полную текущую видимость получателя', () => {
  it.each([{ ids: undefined }, { ids: [] as number[] }])('«Прочитать все» не затрагивает скрытые события и другие каналы ($ids)', async ({ ids }) => {
    await markRead(7, ids);
    const [sql, params] = mocks.query.mock.calls.find(([query]) => query.startsWith('UPDATE notifications'))!;
    assertFullRecipientScope(sql);
    expect(sql).toContain('n.user_id=$1 AND n.read_at IS NULL AND n.in_app AND');
    expect(params[0]).toBe(7);
    expect(params).toContainEqual([42]);
  });

  it('клик по системному окну помечает только указанные id получателя независимо от колокольчика', async () => {
    await markRead(7, [51]);
    expect(mocks.query).toHaveBeenCalledOnce();
    expect(mocks.query).toHaveBeenCalledWith(
      expect.stringContaining('WHERE user_id=$1 AND read_at IS NULL AND id = ANY($2::bigint[])'), [7, [51]],
    );
  });

  it('отдельный канал браузера сохраняет область доступа и не расширяет колокольчик', async () => {
    await expect(listNotifications(7, 30, true)).resolves.toEqual({ items: [], unread: 0, browserItems: [] });
    const reads = mocks.query.mock.calls.filter(([sql]) => String(sql).includes('FROM notifications n'));
    expect(reads).toHaveLength(3);
    const sql = String(reads[2]![0]);
    assertFullRecipientScope(sql);
    expect(sql).toContain('n.browser AND');
    expect(sql).toContain("->>'browser'");
    expect(sql).toContain('p.muted_types');
  });
  it('список и счётчик пересекают базовые права с матрицей и областью дополнительной роли', async () => {
    await expect(listNotifications(7)).resolves.toEqual({ items: [], unread: 0 });
    const reads = mocks.query.mock.calls.filter(([sql]) => String(sql).includes('FROM notifications n'));
    expect(reads).toHaveLength(2);
    for (const [sql, params] of reads) {
      assertFullRecipientScope(String(sql));
      expect(params).toContainEqual([42]);
    }
  });

  it('сводка приложения использует ту же полную видимость', async () => {
    expect(await notificationDigest(7)).toEqual({ groups: [], total: 0 });
    assertFullRecipientScope(String(mocks.query.mock.calls.find(([sql]) => String(sql).includes('FROM notifications n'))![0]));
  });

  it('базовое ограничение остаётся и без назначенной роли', async () => {
    mocks.assigned = false;
    await listNotifications(7);
    const sql = String(mocks.query.mock.calls.find(([query]) => String(query).includes('FROM notifications n'))![0]);
    expect(sql).toContain('read_perm.can_view');
    expect(sql).not.toContain('r.object_type_id=ANY(');
  });

  it('сводка Telegram проверяет полную видимость вместе с текущей матрицей каналов и mute', async () => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'unit');
    await notificationDigestTick(new Date('2026-10-29T12:00:00Z'));
    const sql = String(mocks.clientQuery.mock.calls.find(([query]) => String(query).includes('FROM notifications n'))![0]);
    assertFullRecipientScope(sql);
    expect(sql).toContain('NOT n.type=ANY(p.muted_types)');
    expect(sql).toContain("p.channels->n.type->>'telegram'");
    expect(mocks.sendTelegram).not.toHaveBeenCalled();
    expect(mocks.release).toHaveBeenCalled();
  });
});
