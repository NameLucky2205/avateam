import { afterEach, describe, expect, it, vi } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import { MAIL_ERROR_PUBLIC, collectChannelHealth } from './health.js';

afterEach(() => vi.restoreAllMocks());

/** Три запроса сбора: боты, ящики, последние входящие — по порядку. */
function answer(bots: unknown[], mailboxes: unknown[], inbound: unknown[]) {
  const spy = vi.spyOn(pool, 'query');
  spy.mockImplementation((async (sql: string) => {
    const text = String(sql);
    if (text.includes('FROM channel_bots')) return { rows: bots, rowCount: bots.length };
    if (text.includes('FROM email_imap_accounts')) return { rows: mailboxes, rowCount: mailboxes.length };
    if (text.includes('FROM record_actions')) return { rows: inbound, rowCount: inbound.length };
    throw new Error(`неожиданный запрос: ${text.slice(0, 60)}`);
  }) as never);
  return spy;
}

describe('collectChannelHealth', () => {
  it('собирает подключённые точки, ошибки и последнее входящее по каналам', async () => {
    answer(
      [{ channel: 'telegram', points: 1, errors: [] }, { channel: 'max', points: 0, errors: ['MAX не принял токен бота.'] }],
      [{ points: 2, broken: 0, latest: new Date('2026-11-23T09:00:00Z') }],
      [{ channel: 'telegram', last: new Date('2026-11-23T11:40:00Z') }, { channel: 'phone', last: new Date('2026-11-23T08:07:00Z') }, { channel: 'email', last: null }],
    );
    const health = await runWithAccount(1, () => collectChannelHealth());
    expect(health.telegram).toEqual({ points: 1, errors: [], lastInboundAt: '2026-11-23T11:40:00.000Z' });
    expect(health.max).toEqual({ points: 0, errors: ['MAX не принял токен бота.'], lastInboundAt: null });
    expect(health.email).toEqual({
      points: 2, errors: [], lastInboundAt: null,
      mailSync: { failed: 0, stale: 0, unchecked: 0, latestSuccessAt: '2026-11-23T09:00:00.000Z' },
    });
    expect(health.phone).toEqual({ points: 0, errors: [], lastInboundAt: '2026-11-23T08:07:00.000Z' });
    expect(health.whatsapp).toBeUndefined();
  });

  it('ограничивает выборку входящих аккаунтом и входящим направлением, по одному проходу на канал', async () => {
    const spy = answer([], [], []);
    await runWithAccount(7, () => collectChannelHealth());
    const inbound = spy.mock.calls.find(([sql]) => String(sql).includes('FROM record_actions'));
    expect(inbound).toBeDefined();
    expect(String(inbound![0])).toMatch(/direction = 'in'/);
    expect(String(inbound![0])).toMatch(/account_id = \$1/);
    expect(String(inbound![0])).toMatch(/ORDER BY a\.created_at DESC\s+LIMIT 1/);
    expect(String(inbound![0])).not.toMatch(/GROUP BY/);
    expect(inbound![1]).toEqual([7, ['email', 'telegram', 'whatsapp', 'max', 'phone']]);
  });

  it('текст ошибки IMAP наружу не отдаёт — только общую фразу', async () => {
    const spy = answer([], [{ points: 4, broken: 2, stale: 1, unchecked: 1, last_error: 'internal mail error' }], []);
    const health = await runWithAccount(1, () => collectChannelHealth());
    expect(health.email).toEqual({
      points: 4, errors: [MAIL_ERROR_PUBLIC], lastInboundAt: null,
      mailSync: { failed: 2, stale: 1, unchecked: 1, latestSuccessAt: null },
    });
    const mail = spy.mock.calls.find(([sql]) => String(sql).includes('FROM email_imap_accounts'));
    expect(String(mail![0])).not.toMatch(/last_error\)|array_agg/);
    expect(String(mail![0])).toContain('WHERE account_id = $1 AND enabled');
    expect(mail![1]).toEqual([1]);
    expect(String(mail![0])).toContain("coalesce(last_error, '') = '' AND last_success_at IS NULL");
    expect(String(mail![0])).toContain("coalesce(last_error, '') = '' AND last_success_at < now() - interval '24 hours'");
    expect(String(mail![0])).toContain('max(last_success_at)');
  });

  it('ошибку берёт только у подключённых ботов: устаревшая ошибка отключённого канал не красит', async () => {
    const spy = answer([], [], []);
    await runWithAccount(1, () => collectChannelHealth());
    const bots = spy.mock.calls.find(([sql]) => String(sql).includes('FROM channel_bots'));
    expect(String(bots![0])).toMatch(/FILTER \(WHERE is_active AND connected_at IS NOT NULL AND last_error <> ''\)/);
  });

  it('без контекста аккаунта ничего не спрашивает у базы и отдаёт пустоту', async () => {
    const spy = vi.spyOn(pool, 'query');
    expect(await collectChannelHealth()).toEqual({});
    expect(spy).not.toHaveBeenCalled();
  });
});
