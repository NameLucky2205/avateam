import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  category: null as string | null, duplicate: false,
  folder: '', inserts: [] as Array<{ sql: string; args: unknown[] }>,
  ruleScopes: [] as unknown[][], labelAssignments: [] as unknown[][],
}));

vi.mock('imapflow', () => ({
  ImapFlow: class {
    on() { return this; }
    async connect() {}
    async logout() {}
    async list() { return [{ path: 'INBOX', specialUse: '\\Inbox', flags: new Set() }, { path: 'Junk', specialUse: '\\Junk', flags: new Set() }]; }
    async status(folder: string) { return { uidNext: folder === 'Junk' ? 2 : 1, uidValidity: 99 }; }
    async getMailboxLock(folder: string) { state.folder = folder; return { release() {} }; }
    async *fetch() {
      if (state.folder === 'Junk') yield { uid: 1, source: Buffer.from('synthetic message') };
    }
  },
}));

vi.mock('mailparser', () => ({ simpleParser: async () => ({
  messageId: '<spam-1@test>', from: { value: [{ address: 'sender@test.invalid', name: 'Sender' }] },
  to: { value: [{ address: 'owner@test.invalid' }] }, subject: 'Spam', text: 'body',
  headers: new Map(), attachments: [],
}) }));

vi.mock('../src/db.js', () => {
  const query = async (sql: string, args: unknown[]) => {
    if (sql.includes('FROM mail_rules')) {
      state.ruleScopes.push(args);
      return { rows: [{ id: 5, matchType: 'from_email', pattern: 'sender@test.invalid', category: state.category, labelId: state.category ? null : 42 }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO email_messages')) {
      state.inserts.push({ sql, args });
      // Повтор по (mailbox_id, message_id) — ON CONFLICT DO NOTHING не возвращает строку.
      return state.duplicate ? { rows: [], rowCount: 0 } : { rows: [{ id: 99 }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO email_message_labels')) state.labelAssignments.push(args);
    return { rows: [], rowCount: 0 };
  };
  return {
    pool: { query: async () => ({ rows: [] }) },
    bypassQuery: query,
    runWithAccount: (_id: number, fn: () => unknown) => fn(),
    tx: (fn: (db: { query: typeof query }) => unknown) => fn({ query }),
  };
});
vi.mock('../src/metamodel.js', () => ({ accountId: async () => 1, accountTimezone: async () => 'UTC' }));
vi.mock('../src/email/contact-link.js', () => ({ linkMessageToContact: async () => {} }));
vi.mock('../src/files/storage.js', () => ({ putFile: async () => ({}) }));

import { syncAccount } from '../src/email/imap-ingest.js';

describe('IMAP spam import', () => {
  it('discovers Junk and stores its messages in Spam with a separate cursor', async () => {
    state.inserts.length = 0;
    state.ruleScopes.length = 0;
    state.labelAssignments.length = 0;
    const result = await syncAccount({
      id: 1, accountId: 1, userId: 10, mailboxId: 7,
      imapHost: 'imap.test', imapPort: 993, imapUser: 'owner@test.invalid',
      imapPass: 'synthetic', useSsl: true, folder: 'INBOX', spamFolder: null,
      spamLastUid: 0, spamUidValidity: null, deleteOnFetch: false,
      lastUid: 0, uidValidity: null, authType: 'password', lastSyncAt: null,
    });
    expect(result).toMatchObject({ inserted: 1, spamLastUid: 1, lastUid: 0 });
    expect(state.inserts).toHaveLength(1);
    expect(state.inserts[0]?.args[15]).toBe('spam');
    expect(state.ruleScopes).toEqual([[1, 10]]);
    expect(state.labelAssignments).toEqual([[99, 42]]);
    expect(state.inserts[0]?.args[16]).toBe(false);
    state.category = 'personal';
    state.inserts.length = 0;
    await syncAccount({
      id: 1, accountId: 1, userId: 10, mailboxId: 7,
      imapHost: 'imap.test', imapPort: 993, imapUser: 'owner@test.invalid',
      imapPass: 'synthetic', useSsl: true, folder: 'INBOX', spamFolder: null,
      spamLastUid: 0, spamUidValidity: null, deleteOnFetch: false,
      lastUid: 0, uidValidity: null, authType: 'password', lastSyncAt: null,
    });
    expect(state.inserts[0]?.args[14]).toBe('personal');
    expect(state.inserts[0]?.args[16]).toBe(true);
    state.category = null;
  });

  // M4: повтор письма отсекает уникальный индекс, а не предварительный SELECT —
  // второй проход не считает письмо новым и не навешивает метки повторно.
  it('повтор по Message-ID не считается новым письмом', async () => {
    state.inserts.length = 0;
    state.labelAssignments.length = 0;
    state.duplicate = true;
    const result = await syncAccount({
      id: 1, accountId: 1, userId: 10, mailboxId: 7,
      imapHost: 'imap.test', imapPort: 993, imapUser: 'owner@test.invalid',
      imapPass: 'synthetic', useSsl: true, folder: 'INBOX', spamFolder: null,
      spamLastUid: 0, spamUidValidity: null, deleteOnFetch: false,
      lastUid: 0, uidValidity: null, authType: 'password', lastSyncAt: null,
    });
    state.duplicate = false;
    expect(state.inserts[0]?.sql).toContain('ON CONFLICT (mailbox_id, message_id) DO NOTHING');
    expect(result.inserted).toBe(0);
    expect(state.labelAssignments).toEqual([]);
    // Найденная спам-папка возвращается, чтобы её запомнили (L9).
    expect(result.spamFolder).toBe('Junk');
  });
});
