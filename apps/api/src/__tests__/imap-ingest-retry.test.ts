import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImapSyncRow } from '../email/imap-accounts.js';

const state = vi.hoisted(() => ({
  attempted: [] as number[],
  folder: '',
  failFolder: 'INBOX' as string | null,
  failSpamStatus: false,
  inboxUidNext: 12,
  inboxUidValidity: 99,
  inboxUids: [11] as number[],
  sentUids: [] as number[],
  fetchRanges: [] as Array<{ folder: string; range: string }>,
  deletedUids: [] as number[],
  inserted: [] as Array<{ folder: string; messageId: string }>,
  savedSync: [] as unknown[][],
}));

vi.mock('imapflow', () => ({
  ImapFlow: class {
    on() { return this; }
    async connect() {}
    async logout() {}
    async list() {
      return [
        { path: 'INBOX', specialUse: '\\Inbox', flags: new Set() },
        { path: 'Spam', specialUse: '\\Junk', flags: new Set() },
        { path: 'Sent', specialUse: '\\Sent', flags: new Set() },
      ];
    }
    async status(folder: string) {
      if (folder === 'Spam' && state.failSpamStatus) {
        throw new Error('NO Mailbox does not exist');
      }
      if (folder === 'Spam') return { uidNext: 4, uidValidity: 99 };
      if (folder === 'Sent') return { uidNext: (state.sentUids.at(-1) ?? 0) + 1, uidValidity: 77 };
      return { uidNext: state.inboxUidNext, uidValidity: state.inboxUidValidity };
    }
    async getMailboxLock(folder: string) { state.folder = folder; return { release() {} }; }
    async *fetch(range: string) {
      state.fetchRanges.push({ folder: state.folder, range });
      if (state.folder === 'INBOX') {
        for (const uid of state.inboxUids) {
          state.attempted.push(uid);
          yield { uid, source: Buffer.from(`synthetic inbox ${uid}`) };
        }
        return;
      }
      if (state.folder === 'Spam' && state.failFolder === 'Spam') {
        state.attempted.push(3);
        yield { uid: 3, source: Buffer.from('invalid synthetic spam message') };
        return;
      }
      if (state.folder === 'Sent') {
        for (const uid of state.sentUids) {
          yield { uid, source: Buffer.from(`synthetic sent ${uid}`) };
        }
      }
    }
    async messageDelete(uids: number[]) {
      state.deletedUids.push(...uids);
    }
  },
}));

vi.mock('mailparser', () => ({
  simpleParser: async (buf: Buffer) => {
    const text = buf.toString('utf8');
    if (state.folder === state.failFolder) throw new Error('synthetic parser failure');
    return {
      messageId: `<${state.folder.toLowerCase()}-${text.replace(/\s+/g, '-')}@invalid.test>`,
      from: { value: [{ address: 'sender@invalid.test', name: 'Sender' }] },
      to: { value: [{ address: 'user@invalid.test', name: 'User' }] },
      subject: `Subj ${text}`,
      text,
      html: false,
      date: new Date('2026-12-27T10:00:00Z'),
      headers: new Map(),
      attachments: [],
    };
  },
}));

vi.mock('../db.js', () => {
  const query = async (sql: string, args: unknown[] = []) => {
    if (sql.includes('pg_try_advisory_lock')) return { rows: [{ ok: true }], rowCount: 1 };
    if (sql.includes('pg_advisory_unlock')) return { rows: [], rowCount: 1 };
    if (sql.includes('INSERT INTO email_messages')) {
      const folder = sql.includes("'sent','out'") ? 'sent' : String(args[15] ?? 'inbox');
      const messageId = sql.includes("'sent','out'") ? String(args[12]) : String(args[10]);
      state.inserted.push({ folder, messageId });
      return { rows: [{ id: state.inserted.length }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };
  return {
    pool: { query },
    bypassQuery: query,
    bypassConnect: async () => ({ query, release() {} }),
    runWithAccount: (_id: number, fn: () => unknown) => fn(),
    tx: (fn: (db: { query: typeof query }) => unknown) => fn({ query }),
  };
});

vi.mock('../email/imap-accounts.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../email/imap-accounts.js')>();
  return {
    ...actual,
    saveSyncResult: async (...args: unknown[]) => { state.savedSync.push(args); },
  };
});

vi.mock('../email/contact-link.js', () => ({
  linkMessageToContact: async () => null,
  linkMessageToRecordContact: async () => null,
  linkOutgoingMessageToContact: async () => null,
}));

import { syncAccount, syncAccountLocked } from '../email/imap-ingest.js';

const baseAccount = (over: Partial<ImapSyncRow> = {}): ImapSyncRow => ({
  id: 1, accountId: 1, userId: 10, mailboxId: 7,
  imapHost: 'invalid.test', imapPort: 993, imapUser: 'user@invalid.test',
  imapPass: 'synthetic', useSsl: true, folder: 'INBOX', spamFolder: null,
  spamLastUid: 0, spamUidValidity: null, deleteOnFetch: false,
  lastUid: 10, uidValidity: 99, authType: 'password', lastSyncAt: null, supportLine: false, supportTeamId: null,
  sentFolder: '', sentLastUid: 0, sentUidValidity: null, appendSent: false,
  ...over,
});

beforeEach(() => {
  state.attempted.length = 0;
  state.failFolder = 'INBOX';
  state.failSpamStatus = false;
  state.folder = '';
  state.inboxUidNext = 12;
  state.inboxUidValidity = 99;
  state.inboxUids = [11];
  state.sentUids = [];
  state.fetchRanges.length = 0;
  state.deletedUids.length = 0;
  state.inserted.length = 0;
  state.savedSync.length = 0;
});

describe('IMAP cursor on message failure and isolation (#479, #648)', () => {
  it('surfaces INBOX failure so the same UID is retried on the next poll', async () => {
    const account = baseAccount();

    await expect(syncAccount(account)).rejects.toThrow('IMAP UID 11');
    await expect(syncAccount(account)).rejects.toThrow('IMAP UID 11');

    expect(state.attempted).toEqual([11, 11]);
  });

  it('isolates Spam message failure: keeps spamLastUid before failed UID, preserves INBOX cursor and syncs Sent (#479)', async () => {
    state.failFolder = 'Spam';
    state.inboxUids = [11];
    state.sentUids = [5];
    const account = baseAccount({
      spamFolder: 'Spam', spamLastUid: 2, spamUidValidity: 99,
      sentFolder: 'Sent', sentLastUid: 4, sentUidValidity: 77,
    });

    const first = await syncAccount(account);
    expect(first.lastUid).toBe(11);
    expect(first.spamLastUid).toBe(2);
    expect(first.spamError).toContain('IMAP Spam UID 3');
    expect(first.sent).toMatchObject({ status: 'ok', inserted: 1, lastUid: 5 });

    // Next poll uses updated INBOX cursor (11) and unchanged spamLastUid (2), retrying Spam UID 3.
    state.inboxUids = [];
    const second = await syncAccount({ ...account, lastUid: first.lastUid, spamLastUid: first.spamLastUid });
    expect(second.spamLastUid).toBe(2);
    expect(second.spamError).toContain('IMAP Spam UID 3');
    expect(state.attempted).toEqual([11, 3, 3]);
  });

  it('isolates Spam folder status error so syncAccountLocked saves INBOX cursor and Sent sync (#479)', async () => {
    state.failFolder = null;
    state.failSpamStatus = true;
    state.inboxUids = [11];
    state.sentUids = [5];
    const account = baseAccount({
      spamFolder: null, spamLastUid: 2, spamUidValidity: 99,
      sentFolder: 'Sent', sentLastUid: 4, sentUidValidity: 77,
    });

    const result = await syncAccountLocked(account);
    expect(result.lastUid).toBe(11);
    expect(result.spamFolder).toBeNull();
    expect(result.spamLastUid).toBe(2);
    expect(result.spamError).toContain('NO Mailbox does not exist');
    expect(result.sent).toMatchObject({ status: 'ok', inserted: 1, lastUid: 5 });
    expect(state.savedSync).toHaveLength(1);
    expect(state.savedSync[0]).toEqual([
      1, 11, null,
      expect.objectContaining({
        uidValidity: 99,
        inbound: 1,
        spamLastUid: 2,
        spamFolder: null,
        sent: expect.objectContaining({ status: 'ok', lastUid: 5 }),
      }),
    ]);
  });

  it('checks UIDVALIDITY in delete_on_fetch mode and fetches UID 1 after mailbox rebuild (#648)', async () => {
    state.failFolder = null;
    state.inboxUidNext = 2;
    state.inboxUidValidity = 200; // changed from saved 99
    state.inboxUids = [1];

    const account = baseAccount({
      deleteOnFetch: true,
      lastUid: 100,
      uidValidity: 99,
      spamFolder: '',
    });

    const result = await syncAccount(account);
    expect(result.restarted).toBe(true);
    expect(result.lastUid).toBe(1);
    expect(result.uidValidity).toBe(200);
    expect(result.inserted).toBe(1);
    expect(state.fetchRanges).toContainEqual({ folder: 'INBOX', range: '1:*' });
    expect(state.deletedUids).toEqual([1]);
  });

  it('fetches full mailbox (not capped by FIRST_SYNC_CAP) on initial delete_on_fetch sync and records uidValidity (#648)', async () => {
    state.failFolder = null;
    state.inboxUidNext = 500;
    state.inboxUidValidity = 321;
    state.inboxUids = [1, 2];

    const account = baseAccount({
      deleteOnFetch: true,
      lastUid: 0,
      uidValidity: null,
      spamFolder: '',
    });

    const result = await syncAccount(account);
    expect(result.restarted).toBe(false);
    expect(result.lastUid).toBe(2);
    expect(result.uidValidity).toBe(321);
    expect(result.inserted).toBe(2);
    expect(state.fetchRanges).toContainEqual({ folder: 'INBOX', range: '1:*' });
    expect(state.deletedUids).toEqual([1, 2]);
  });
});
