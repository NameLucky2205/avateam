import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImapSyncRow } from './imap-accounts.js';

const mocks = vi.hoisted(() => ({
  bypassQuery: vi.fn(),
  bypassConnect: vi.fn(),
  notify: vi.fn(),
  ownerTimezone: vi.fn(),
  serverHintFor: vi.fn(),
  listEnabledSyncRows: vi.fn(),
  saveSyncResult: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('../db.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db.js')>();
  return {
    ...actual,
    // Keep real runWithAccount & currentAccountId so the test proves ALS context is set!
    bypassQuery: mocks.bypassQuery,
    bypassConnect: mocks.bypassConnect,
  };
});

vi.mock('../notifications.js', () => ({
  notify: mocks.notify,
}));

vi.mock('./owner-timezone.js', () => ({
  ownerTimezone: mocks.ownerTimezone,
}));

vi.mock('./server-mismatch.js', () => ({
  serverHintFor: mocks.serverHintFor,
}));

vi.mock('./imap-accounts.js', () => ({
  listEnabledSyncRows: mocks.listEnabledSyncRows,
  saveSyncResult: mocks.saveSyncResult,
}));

vi.mock('../logger.js', () => ({
  log: () => ({
    info: vi.fn(),
    warn: mocks.warn,
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

import { currentAccountId } from '../db.js';
import { syncAllEnabled, warnOwnerIfMute } from './imap-ingest.js';

const ROW: ImapSyncRow = {
  id: 91,
  accountId: 77,
  userId: 505,
  mailboxId: 12,
  authType: 'password',
  imapHost: 'imap.example.com',
  imapPort: 993,
  imapUser: 'sales@example.com',
  imapPass: 'secret',
  useSsl: true,
  folder: 'INBOX',
  spamFolder: '',
  lastUid: 10,
  uidValidity: 1,
  spamLastUid: 0,
  spamUidValidity: null,
  sentFolder: '',
  sentLastUid: 0,
  sentUidValidity: null,
  appendSent: false,
  deleteOnFetch: false,
  supportLine: false,
  supportTeamId: null,
  lastSyncAt: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.ownerTimezone.mockResolvedValue('Europe/Moscow');
  mocks.serverHintFor.mockResolvedValue(null);
  mocks.saveSyncResult.mockResolvedValue(undefined);
});

describe('#493 mail_sync_failed alert runs inside runWithAccount (FORCE RLS)', () => {
  it('wraps notify() in runWithAccount(row.accountId) so ALS account context is active under FORCE RLS', async () => {
    expect(currentAccountId()).toBeNull();
    mocks.bypassQuery.mockResolvedValueOnce({
      rows: [{ failStreak: 30, lastSuccessAt: new Date('2026-09-21T11:05:00Z') }],
      rowCount: 1,
    });

    let accountInsideNotify: number | null = null;
    mocks.notify.mockImplementationOnce(async () => {
      accountInsideNotify = currentAccountId();
    });

    await warnOwnerIfMute(ROW, 'ETIMEDOUT');

    expect(mocks.notify).toHaveBeenCalledTimes(1);
    expect(accountInsideNotify).toBe(77);
    expect(mocks.notify).toHaveBeenCalledWith(
      77,
      505,
      'mail_sync_failed',
      expect.stringContaining('Почта sales@example.com не забирается с 21.09.2026, 14:05: ETIMEDOUT.'),
    );
    // ALS context is cleaned up after warnOwnerIfMute exits.
    expect(currentAccountId()).toBeNull();
  });

  it('does not notify before fail_streak hits 30 and repeats every 720 failures', async () => {
    mocks.bypassQuery.mockResolvedValueOnce({ rows: [{ failStreak: 29, lastSuccessAt: null }], rowCount: 1 });
    await warnOwnerIfMute(ROW, 'err');
    expect(mocks.notify).not.toHaveBeenCalled();

    mocks.bypassQuery.mockResolvedValueOnce({ rows: [{ failStreak: 31, lastSuccessAt: null }], rowCount: 1 });
    await warnOwnerIfMute(ROW, 'err');
    expect(mocks.notify).not.toHaveBeenCalled();

    let accountInsideRepeat: number | null = null;
    mocks.notify.mockImplementationOnce(async () => { accountInsideRepeat = currentAccountId(); });
    mocks.bypassQuery.mockResolvedValueOnce({ rows: [{ failStreak: 30 + 720, lastSuccessAt: null }], rowCount: 1 });
    await warnOwnerIfMute(ROW, 'err');
    expect(mocks.notify).toHaveBeenCalledTimes(1);
    expect(accountInsideRepeat).toBe(77);
  });

  it('logs warning instead of silently swallowing when warnOwnerIfMute fails inside syncAllEnabled', async () => {
    mocks.listEnabledSyncRows.mockResolvedValueOnce([ROW]);
    // Trigger syncAccountLocked failure without network I/O
    mocks.bypassConnect.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    mocks.bypassQuery.mockResolvedValueOnce({ rows: [{ failStreak: 30, lastSuccessAt: null }], rowCount: 1 });
    mocks.notify.mockRejectedValueOnce(new Error('RLS policy rejected insert'));

    const total = await syncAllEnabled();

    expect(total).toBe(0);
    expect(mocks.saveSyncResult).toHaveBeenCalledWith(91, 10, expect.any(String));
    expect(mocks.notify).toHaveBeenCalledTimes(1);
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        imapAccountId: 91,
        accountId: 77,
        err: expect.any(Error),
      }),
      expect.stringContaining('mail_sync_failed'),
    );
  });
});
