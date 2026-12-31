// Чистые unit-тесты GitLab #476 (без PG): Telegram-дайджест выводит русские
// подписи для уведомлений базы знаний вместо сырых ключей.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  bypassQuery: vi.fn(),
  clientQuery: vi.fn(),
  clientRelease: vi.fn(),
  sendTelegram: vi.fn(),
  runWithAccount: vi.fn(),
  runWithPermissionRole: vi.fn(),
  userTimezone: vi.fn(),
  digestDueAt: vi.fn(),
  recordReadScopeSql: vi.fn(),
}));

vi.mock('./db.js', () => ({
  bypassQuery: mocks.bypassQuery,
  pool: { connect: async () => ({ query: mocks.clientQuery, release: mocks.clientRelease }) },
  runWithAccount: mocks.runWithAccount,
}));
vi.mock('./channels/telegram.js', () => ({ sendTelegram: mocks.sendTelegram }));
vi.mock('./user-timezone.js', () => ({ userTimezone: mocks.userTimezone }));
vi.mock('./notification-policy.js', () => ({ digestDueAt: mocks.digestDueAt }));
vi.mock('./permission-context.js', () => ({ runWithPermissionRole: mocks.runWithPermissionRole }));
vi.mock('./records.js', () => ({ recordReadScopeSql: mocks.recordReadScopeSql }));
vi.mock('./logger.js', () => ({ log: () => ({ error: vi.fn(), warn: vi.fn() }) }));

import { notificationDigestTick } from './notification-digest.js';

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('TELEGRAM_BOT_TOKEN', 'test-token');
  mocks.runWithAccount.mockImplementation((_acc: number, fn: () => unknown) => fn());
  mocks.runWithPermissionRole.mockImplementation((_uid: number, fn: () => unknown) => fn());
  mocks.userTimezone.mockResolvedValue('Europe/Moscow');
  mocks.digestDueAt.mockReturnValue(new Date('2026-12-30T09:00:00Z'));
  mocks.recordReadScopeSql.mockReturnValue('');
  mocks.sendTelegram.mockResolvedValue(true);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('notificationDigestTick — подписи уведомлений базы знаний (GitLab #476)', () => {
  it('форматирует kb_ack_requested, kb_review_due, kb_article_requested и kb_article_outdated человекочитаемыми подписями', async () => {
    mocks.bypassQuery.mockResolvedValueOnce({ rows: [{ accountId: 1, userId: 7 }] });
    mocks.clientQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }] };
      if (sql.includes('p.digest_time AS time')) {
        return {
          rows: [{ time: '09:00', days: [1, 2, 3, 4, 5], last: null, chatId: '123456', role: 'member', isStaff: true }],
        };
      }
      if (sql.includes('GROUP BY n.type')) {
        return {
          rows: [
            { type: 'kb_ack_requested', count: 2 },
            { type: 'kb_review_due', count: 1 },
            { type: 'kb_article_requested', count: 3 },
            { type: 'kb_article_outdated', count: 1 },
          ],
        };
      }
      return { rows: [] };
    });

    await notificationDigestTick(new Date('2026-12-30T09:05:00Z'));

    expect(mocks.sendTelegram).toHaveBeenCalledOnce();
    const [chatId, body] = mocks.sendTelegram.mock.calls[0]! as [string, string];
    expect(chatId).toBe('123456');
    expect(body).toBe([
      'Сводка Team ERP',
      'Ознакомление со статьёй БЗ: 2',
      'Проверка статьи БЗ: 1',
      'Запрос статьи в БЗ: 3',
      'Статья БЗ устарела: 1',
    ].join('\n'));
    expect(body).not.toContain('kb_ack_requested');
    expect(body).not.toContain('kb_review_due');
    expect(body).not.toContain('kb_article_requested');
    expect(body).not.toContain('kb_article_outdated');
  });
});
