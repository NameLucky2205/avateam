import { describe, expect, it, vi } from 'vitest';

// Приём почты применяет правила человека с действиями: папка, «прочитано»,
// полка, условие по получателю и List-Id, привязка к ящику (0286).

const state = vi.hoisted(() => ({
  rules: [] as Array<Record<string, unknown>>,
  inserts: [] as Array<{ sql: string; args: unknown[] }>,
  labels: [] as unknown[][],
}));

vi.mock('imapflow', () => ({
  ImapFlow: class {
    on() { return this; }
    async connect() {}
    async logout() {}
    async list() { return [{ path: 'INBOX', specialUse: '\\Inbox', flags: new Set() }]; }
    async status() { return { uidNext: 2, uidValidity: 99 }; }
    async getMailboxLock() { return { release() {} }; }
    async *fetch() { yield { uid: 1, source: Buffer.from('synthetic message') }; }
  },
}));

vi.mock('mailparser', () => ({ simpleParser: async () => ({
  messageId: '<rule-1@test>', from: { value: [{ address: 'news@shop.example', name: 'Shop' }] },
  to: { value: [{ address: 'owner@test.invalid' }] },
  cc: { value: [{ address: 'sales@test.invalid' }] },
  subject: 'Скидки недели', text: 'body',
  // Так mailparser отдаёт List-Id: все List-* — под ключом list.
  headers: new Map<string, unknown>([['list', { id: { id: 'promo.shop.example', name: 'Promo' } }]]),
  attachments: [],
}) }));

vi.mock('../src/db.js', () => {
  const query = async (sql: string, args: unknown[]) => {
    if (sql.includes('FROM mail_rules')) return { rows: state.rules, rowCount: state.rules.length };
    if (sql.includes('INSERT INTO email_messages')) {
      state.inserts.push({ sql, args });
      return { rows: [{ id: 501 }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO email_message_labels')) state.labels.push(args);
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
vi.mock('../src/email/contact-link.js', () => ({ linkMessageToContact: async () => null, linkMessageToRecordContact: async () => {} }));
vi.mock('../src/files/storage.js', () => ({ putFile: async () => ({}) }));

import { syncAccount } from '../src/email/imap-ingest.js';

const ROW = {
  id: 3, accountId: 1, userId: 10, mailboxId: 7,
  imapHost: 'imap.test', imapPort: 993, imapUser: 'owner@test.invalid',
  imapPass: 'synthetic', useSsl: true, folder: 'INBOX', spamFolder: null,
  spamLastUid: 0, spamUidValidity: null, deleteOnFetch: false,
  lastUid: 0, uidValidity: null, authType: 'password' as const, lastSyncAt: null,
};

const rule = (p: Record<string, unknown>): Record<string, unknown> => ({
  id: 1, matchType: 'from_email', pattern: 'x', category: null, labelId: null, folder: null,
  markRead: false, priority: 100, stopProcessing: false, enabled: true, imapAccountId: null, ...p,
});

async function ingest(rules: Array<Record<string, unknown>>): Promise<{ args: unknown[] }> {
  state.rules = rules;
  state.inserts.length = 0;
  state.labels.length = 0;
  await syncAccount(ROW);
  expect(state.inserts).toHaveLength(1);
  return { args: state.inserts[0]!.args };
}

// Индексы параметров INSERT: 14 — полка, 15 — папка, 16 — полка по правилу,
// 17 — прочитано, 18 — List-Id.
describe('правила с действиями при приёме письма', () => {
  it('по List-Id кладёт в архив, помечает прочитанным и сохраняет List-Id', async () => {
    const { args } = await ingest([rule({ matchType: 'list_id', pattern: 'promo.shop.example', folder: 'archive', markRead: true, category: 'newsletter' })]);
    expect(args[15]).toBe('archive');
    expect(args[17]).toBe(true);
    expect(args[14]).toBe('newsletter');
    expect(args[16]).toBe(true);
    expect(args[18]).toBe('promo.shop.example');
  });

  it('условие по получателю (Cc) срабатывает, правило в корзину', async () => {
    const { args } = await ingest([rule({ matchType: 'to_email', pattern: 'sales@test.invalid', folder: 'trash' })]);
    expect(args[15]).toBe('trash');
    expect(args[17]).toBe(false);
  });

  it('правило другого ящика и выключенное правило не срабатывают', async () => {
    const { args } = await ingest([
      rule({ id: 1, matchType: 'from_domain', pattern: 'shop.example', folder: 'spam', imapAccountId: 999 }),
      rule({ id: 2, matchType: 'from_domain', pattern: 'shop.example', folder: 'trash', enabled: false }),
    ]);
    expect(args[15]).toBe('inbox');
    expect(args[16]).toBe(false);
  });

  it('stop_processing обрывает разбор: личная полка следующего правила не ставится', async () => {
    await ingest([
      rule({ id: 1, priority: 10, matchType: 'subject', pattern: 'скидки', folder: 'spam', stopProcessing: true }),
      rule({ id: 2, priority: 20, matchType: 'from_domain', pattern: 'shop.example', labelId: 42 }),
    ]);
    expect(state.inserts[0]!.args[15]).toBe('spam');
    expect(state.labels).toEqual([]);
  });

  it('без stop_processing личные полки накапливаются, папку задаёт первое правило', async () => {
    const { args } = await ingest([
      rule({ id: 1, priority: 10, matchType: 'subject', pattern: 'скидки', folder: 'archive', labelId: 41 }),
      rule({ id: 2, priority: 20, matchType: 'from_domain', pattern: 'shop.example', folder: 'trash', labelId: 42 }),
    ]);
    expect(args[15]).toBe('archive');
    expect(state.labels).toEqual([[501, 41], [501, 42]]);
  });
});
