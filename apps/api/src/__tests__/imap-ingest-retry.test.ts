import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ attempted: [] as number[], folder: '', failFolder: 'INBOX' }));

vi.mock('imapflow', () => ({
  ImapFlow: class {
    on() { return this; }
    async connect() {}
    async logout() {}
    async status(folder: string) { return { uidNext: folder === 'Spam' ? 4 : 12, uidValidity: 99 }; }
    async getMailboxLock(folder: string) { state.folder = folder; return { release() {} }; }
    async *fetch() {
      if (state.folder !== state.failFolder) return;
      const uid = state.folder === 'Spam' ? 3 : 11;
      state.attempted.push(uid);
      yield { uid, source: Buffer.from('invalid synthetic message') };
    }
  },
}));

vi.mock('mailparser', () => ({
  simpleParser: async () => { throw new Error('synthetic parser failure'); },
}));

import { syncAccount } from '../email/imap-ingest.js';

beforeEach(() => { state.attempted.length = 0; state.failFolder = 'INBOX'; state.folder = ''; });

describe('IMAP cursor on message failure', () => {
  it('surfaces failure so the same UID is retried on the next poll', async () => {
    const account = {
      id: 1, accountId: 1, userId: 10, mailboxId: 7,
      imapHost: 'invalid.test', imapPort: 993, imapUser: 'user@invalid.test',
      imapPass: 'synthetic', useSsl: true, folder: 'INBOX', spamFolder: null,
      spamLastUid: 0, spamUidValidity: null, deleteOnFetch: false,
      lastUid: 10, uidValidity: 99, authType: 'password' as const, lastSyncAt: null, supportLine: false, supportTeamId: null,
      sentFolder: '', sentLastUid: 0, sentUidValidity: null, appendSent: false,
    };

    await expect(syncAccount(account)).rejects.toThrow('IMAP UID 11');
    await expect(syncAccount(account)).rejects.toThrow('IMAP UID 11');

    expect(state.attempted).toEqual([11, 11]);
  });

  it('uses a separate cursor for Spam and retries a failed spam message', async () => {
    state.failFolder = 'Spam';
    const account = {
      id: 1, accountId: 1, userId: 10, mailboxId: 7,
      imapHost: 'invalid.test', imapPort: 993, imapUser: 'user@invalid.test',
      imapPass: 'synthetic', useSsl: true, folder: 'INBOX', spamFolder: 'Spam',
      spamLastUid: 2, spamUidValidity: 99, deleteOnFetch: false,
      lastUid: 10, uidValidity: 99, authType: 'password' as const, lastSyncAt: null, supportLine: false, supportTeamId: null,
      sentFolder: '', sentLastUid: 0, sentUidValidity: null, appendSent: false,
    };
    await expect(syncAccount(account)).rejects.toThrow('IMAP Spam UID 3');
    await expect(syncAccount(account)).rejects.toThrow('IMAP Spam UID 3');
    expect(state.attempted).toEqual([3, 3]);
  });
});
