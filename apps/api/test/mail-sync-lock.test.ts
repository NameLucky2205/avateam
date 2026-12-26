import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImapSyncRow } from '../src/email/imap-accounts.js';

/**
 * Аудит почты 16.10.2026, M4: два прохода по одному ящику разом. Здесь —
 * что второй проход не идёт к почтовому серверу и не трогает курсор, а
 * блокировка снимается и после ошибки.
 */
const state = vi.hoisted(() => ({
  locked: new Set<number>(), lockCalls: [] as string[], connects: 0, saves: [] as unknown[][],
  failFetch: false,
}));

vi.mock('imapflow', () => ({
  ImapFlow: class {
    on() { return this; }
    async connect() { state.connects += 1; }
    async logout() {}
    async list() { return []; }
    async status() { return { uidNext: 1, uidValidity: 7 }; }
    async getMailboxLock() { return { release() {} }; }
    async *fetch() { if (state.failFetch) throw new Error('обрыв'); yield* []; }
  },
}));
vi.mock('../src/db.js', () => ({
  pool: { query: async () => ({ rows: [] }) },
  bypassQuery: async () => ({ rows: [], rowCount: 0 }),
  bypassConnect: async () => ({
    async query(sql: string, args: [number, number]) {
      state.lockCalls.push(sql);
      const id = args[1];
      if (sql.includes('pg_try_advisory_lock')) {
        if (state.locked.has(id)) return { rows: [{ ok: false }] };
        state.locked.add(id);
        return { rows: [{ ok: true }] };
      }
      if (sql.includes('pg_advisory_unlock')) state.locked.delete(id);
      return { rows: [] };
    },
    release() {},
  }),
}));
vi.mock('../src/email/imap-accounts.js', () => ({
  listEnabledSyncRows: async () => [],
  saveSyncResult: async (...args: unknown[]) => { state.saves.push(args); },
}));
vi.mock('../src/email/mail-oauth.js', () => ({ accessTokenFor: async () => 'token', graphAccessTokenFor: async () => 'graph-token' }));

import { syncAccountLocked, MailboxBusyError } from '../src/email/imap-ingest.js';

const row: ImapSyncRow = {
  id: 3, accountId: 1, userId: 10, mailboxId: 7,
  imapHost: 'imap.test.invalid', imapPort: 993, imapUser: 'owner@test.invalid',
  imapPass: 'synthetic', useSsl: true, folder: 'INBOX', spamFolder: '',
  spamLastUid: 0, spamUidValidity: null, deleteOnFetch: false,
  lastUid: 5, uidValidity: 7, authType: 'password', lastSyncAt: '2026-10-01T00:00:00Z',
} as ImapSyncRow;

beforeEach(() => {
  state.locked.clear();
  state.lockCalls.length = 0;
  state.connects = 0;
  state.saves.length = 0;
  state.failFetch = false;
});

describe('syncAccountLocked', () => {
  it('свободный ящик: проход, сохранение курсора, блокировка снята', async () => {
    await syncAccountLocked(row);
    expect(state.connects).toBe(1);
    expect(state.saves).toHaveLength(1);
    expect(state.locked.size).toBe(0);
  });

  it('ящик занят другим проходом: MailboxBusyError, к серверу не ходим, курсор не трогаем', async () => {
    state.locked.add(row.id);
    await expect(syncAccountLocked(row)).rejects.toBeInstanceOf(MailboxBusyError);
    expect(state.connects).toBe(0);
    expect(state.saves).toHaveLength(0);
  });

  it('ошибка прохода не оставляет ящик заблокированным', async () => {
    state.failFetch = true;
    await expect(syncAccountLocked(row)).rejects.toThrow();
    expect(state.locked.size).toBe(0);
    expect(state.lockCalls.some((sql) => sql.includes('pg_advisory_unlock'))).toBe(true);
  });
});
