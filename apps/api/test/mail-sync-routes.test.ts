import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import type { ImapSyncRow } from '../src/email/imap-accounts.js';

const imap = vi.hoisted(() => ({
  list: vi.fn(), row: vi.fn(), save: vi.fn(), sync: vi.fn(), busy: false,
}));

vi.mock('../src/email/imap-accounts.js', () => ({
  listImapAccounts: imap.list, syncRowOf: imap.row, saveSyncResult: imap.save,
  createImapAccount: vi.fn(), updateImapAccount: vi.fn(), deleteImapAccount: vi.fn(),
}));
vi.mock('../src/email/imap-ingest.js', () => {
  class MailboxBusyError extends Error { readonly status = 409; }
  // Маршруты зовут syncAccountLocked: проход + сохранение курсора под
  // блокировкой ящика. Сама блокировка проверяется в mail-sync-lock.test.ts.
  const syncAccountLocked = async (row: ImapSyncRow) => {
    if (imap.busy) throw new MailboxBusyError('Ящик уже проверяется');
    const r = await imap.sync(row);
    await imap.save(row.id, r.lastUid, null, {
      uidValidity: r.uidValidity, inbound: r.inserted, spamLastUid: r.spamLastUid, spamUidValidity: r.spamUidValidity,
    });
    return r;
  };
  return { syncAccountLocked, MailboxBusyError, verifyImap: vi.fn(), discoverImapFolders: vi.fn() };
});
vi.mock('../src/db.js', () => {
  const unexpectedQuery = () => { throw new Error('This route test must not access a database'); };
  return {
    pool: { query: unexpectedQuery, connect: unexpectedQuery, end: unexpectedQuery },
    bypassQuery: unexpectedQuery, bypassConnect: unexpectedQuery, tx: unexpectedQuery,
    runWithAccount: unexpectedQuery, currentAccountId: unexpectedQuery,
  };
});

import { emailRouter } from '../src/email/routes.js';

let account: ImapSyncRow;

beforeEach(() => {
  vi.clearAllMocks();
  imap.busy = false;
  account = {
    id: 1, accountId: 1, userId: 10, mailboxId: 7,
    imapHost: 'imap.test.invalid', imapPort: 993, imapUser: 'owner@test.invalid',
    imapPass: 'synthetic', useSsl: true, folder: 'INBOX', spamFolder: 'Spam',
    spamLastUid: 0, spamUidValidity: null, deleteOnFetch: false,
    lastUid: 10, uidValidity: null, authType: 'password', lastSyncAt: '2026-10-01T00:00:00Z',
  };
  imap.list.mockResolvedValue([{ id: account.id, enabled: true, imapUser: account.imapUser }]);
  imap.row.mockImplementation(async (_viewer, id: number) => id === account.id ? { ...account } : null);
  imap.sync.mockImplementation(async (row: ImapSyncRow) => ({
    inserted: row.spamLastUid < 42 ? 1 : 0,
    lastUid: 10, uidValidity: 99, restarted: false, spamLastUid: 42, spamUidValidity: 100,
  }));
  imap.save.mockImplementation(async (
    _id: number, lastUid: number, _error: string | null,
    opts: { uidValidity?: number; spamLastUid?: number; spamUidValidity?: number } = {},
  ) => {
    account.lastUid = lastUid;
    if (opts.uidValidity !== undefined) account.uidValidity = opts.uidValidity;
    if (opts.spamLastUid !== undefined) account.spamLastUid = opts.spamLastUid;
    if (opts.spamUidValidity !== undefined) account.spamUidValidity = opts.spamUidValidity;
  });
});

function post(path: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const req = {
      method: 'POST', url: path,
      auth: { userId: 10, accountId: 1, role: 'owner', login: 'tester', isStaff: true },
    } as Request;
    const res = { json: resolve } as unknown as Response;
    emailRouter(req, res, (error?: unknown) => {
      reject(error ?? new Error(`Unmatched route: ${path}`));
    });
  });
}

describe.each(['/mail/check', '/mail/mailboxes/1/sync'])('manual sync %s', (path) => {
  it('persists the spam cursor so the next check does not fetch the same spam again', async () => {
    expect(await post(path)).toMatchObject({ inserted: 1 });
    expect(imap.save).toHaveBeenCalledWith(1, 10, null, {
      uidValidity: 99, inbound: 1, spamLastUid: 42, spamUidValidity: 100,
    });

    expect(await post(path)).toMatchObject({ inserted: 0 });
    expect(imap.sync).toHaveBeenLastCalledWith(expect.objectContaining({
      uidValidity: 99, spamLastUid: 42, spamUidValidity: 100,
    }));
  });
});

// Аудит почты 16.10.2026, M4: ящик, который прямо сейчас забирает фоновый
// опрос, «Проверить почту» пропускает без ошибки — письма придут и так.
describe('ящик уже синхронизируется', () => {
  it('«Проверить почту» не считает это ошибкой и не трогает курсор', async () => {
    imap.busy = true;
    expect(await post('/mail/check')).toMatchObject({ inserted: 0, errors: [] });
    expect(imap.save).not.toHaveBeenCalled();
  });

  it('«Синхронизировать сейчас» отвечает 409, курсор не трогает', async () => {
    imap.busy = true;
    await expect(post('/mail/mailboxes/1/sync')).rejects.toMatchObject({ status: 409 });
    expect(imap.save).not.toHaveBeenCalled();
  });
});
