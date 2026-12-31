import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImapSyncRow } from '../src/email/imap-accounts.js';

/**
 * #60721 (16.10.2026): письмо, отправленное из Outlook или с телефона, должно
 * попасть в «Отправленные» ERP и встать в ту же переписку. Здесь — без базы и
 * без почтового сервера: проход по ящику, где новое письмо есть только в
 * «Отправленных».
 */
const state = vi.hoisted(() => ({
  folder: '',
  inserts: [] as Array<{ sql: string; args: unknown[] }>,
  duplicate: false,
  failSent: false,
  parent: { id: 5, threadId: '<root@client.test>' } as { id: number; threadId: string } | null,
  rulesQueried: 0,
  links: [] as unknown[][],
  autoReply: vi.fn(),
  route: vi.fn(),
  sentStatusAsked: 0,
  sentHeaders: new Map<string, unknown>(),
}));

vi.mock('imapflow', () => ({
  ImapFlow: class {
    on() { return this; }
    async connect() {}
    async logout() {}
    async list() {
      return [
        { path: 'INBOX', specialUse: '\\Inbox', flags: new Set() },
        { path: 'Junk', specialUse: '\\Junk', flags: new Set() },
        { path: 'Sent Items', specialUse: '\\Sent', flags: new Set() },
      ];
    }
    async status(folder: string) {
      if (folder === 'Sent Items') state.sentStatusAsked += 1;
      return { uidNext: folder === 'Sent Items' ? 8 : 1, uidValidity: 99 };
    }
    async getMailboxLock(folder: string) { state.folder = folder; return { release() {} }; }
    async *fetch() {
      if (state.folder !== 'Sent Items') return;
      if (state.failSent) throw new Error('обрыв связи');
      yield { uid: 7, source: Buffer.from('synthetic sent message') };
    }
  },
}));

vi.mock('mailparser', () => ({ simpleParser: async () => ({
  messageId: '<reply-from-outlook@owner.test>',
  inReplyTo: '<question@client.test>',
  references: ['<root@client.test>', '<question@client.test>'],
  from: { value: [{ address: 'Owner@Owner.test', name: 'Владелец' }] },
  to: { value: [{ address: 'client@client.test', name: 'Клиент' }] },
  cc: { value: [{ address: 'boss@client.test', name: '' }] },
  bcc: { value: [{ address: 'archive@owner.test', name: '' }] },
  subject: 'Re: Вопрос по счёту', text: 'Ответ из Outlook', html: false,
  date: new Date(), headers: state.sentHeaders, attachments: [],
}) }));

vi.mock('../src/db.js', () => {
  const query = async (sql: string, args: unknown[]) => {
    if (sql.includes('FROM mail_rules')) { state.rulesQueried += 1; return { rows: [], rowCount: 0 }; }
    if (sql.includes('unnest($2::text[])')) return { rows: state.parent ? [state.parent] : [], rowCount: 1 };
    if (sql.includes('INSERT INTO email_messages')) {
      state.inserts.push({ sql, args });
      return state.duplicate ? { rows: [], rowCount: 0 } : { rows: [{ id: 99 }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };
  return {
    pool: { query: async () => ({ rows: [] }) },
    bypassQuery: query,
    runWithAccount: (_id: number, fn: () => unknown) => fn(),
    tx: (fn: (db: { query: typeof query }) => unknown) => fn({ query }),
  };
});
vi.mock('../src/metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../src/email/contact-link.js', () => ({
  linkMessageToContact: async () => null,
  linkMessageToRecordContact: async () => null,
  linkOutgoingMessageToContact: async (...args: unknown[]) => { state.links.push(args); return 42; },
}));
vi.mock('../src/email/personal-auto-reply.js', () => ({ maybeAutoReply: state.autoReply }));
vi.mock('../src/email/support-inbox.js', () => ({ routeSupportInTransaction: state.route }));
vi.mock('../src/files/storage.js', () => ({ putFile: async () => ({}) }));

import { syncAccount } from '../src/email/imap-ingest.js';

// Ящик поддержки и не первая синхронизация: будь письмо входящим, оно бы
// получило и автоответ, и обращение. Отправленное не должно ни того, ни другого.
const row = (over: Partial<ImapSyncRow> = {}): ImapSyncRow => ({
  id: 1, accountId: 1, userId: 10, mailboxId: 7,
  imapHost: 'imap.test.invalid', imapPort: 993, imapUser: 'owner@owner.test',
  imapPass: 'synthetic', useSsl: true, folder: 'INBOX', spamFolder: '',
  spamLastUid: 0, spamUidValidity: null, deleteOnFetch: false,
  lastUid: 0, uidValidity: null, authType: 'password', lastSyncAt: '2026-10-01T00:00:00Z',
  supportLine: true, supportTeamId: null,
  sentFolder: null, sentLastUid: 0, sentUidValidity: null, appendSent: false,
  ...over,
});

beforeEach(() => {
  state.inserts.length = 0;
  state.links.length = 0;
  state.duplicate = false;
  state.failSent = false;
  state.parent = { id: 5, threadId: '<root@client.test>' };
  state.rulesQueried = 0;
  state.sentStatusAsked = 0;
  state.sentHeaders = new Map();
  state.autoReply.mockClear();
  state.route.mockClear();
});

describe('«Отправленные» сервера → «Отправленные» ERP', () => {
  it('письмо из Outlook ложится в sent/out прочитанным и встаёт в переписку клиента', async () => {
    const result = await syncAccount(row());

    expect(state.inserts).toHaveLength(1);
    const { sql, args } = state.inserts[0]!;
    expect(sql).toContain(`'sent','out'`);
    expect(sql).toContain('TRUE');
    expect(sql).toContain('ON CONFLICT (mailbox_id, message_id) DO NOTHING');
    // [account, mailbox, fromName, fromEmail, to, cc, bcc, subject, text, html, thread, inReplyTo, messageId, ...]
    expect(args[3]).toBe('owner@owner.test');
    expect(JSON.parse(String(args[4]))).toEqual([{ name: 'Клиент', email: 'client@client.test' }]);
    expect(JSON.parse(String(args[6]))).toEqual([{ name: null, email: 'archive@owner.test' }]);
    expect(args[10]).toBe('<root@client.test>');
    expect(args[11]).toBe(5);
    expect(args[12]).toBe('<reply-from-outlook@owner.test>');
    expect(args[14]).toBe(1); // imap_account_id — ящик, из которого письмо

    expect(result.inserted).toBe(0); // «принято новых» — только входящие
    expect(result.sent).toMatchObject({
      status: 'ok', inserted: 1, lastUid: 7, uidValidity: 99, discoveredFolder: 'Sent Items', error: null,
    });
  });

  it('без автоответа, обращения и правил «Входящих»; контакт — по получателям', async () => {
    await syncAccount(row());
    expect(state.autoReply).not.toHaveBeenCalled();
    expect(state.route).not.toHaveBeenCalled();
    expect(state.rulesQueried).toBe(0);
    expect(state.links).toHaveLength(1);
    expect(state.links[0]?.slice(0, 3)).toEqual([1, 99, ['client@client.test', 'boss@client.test']]);
  });

  it('не нашли родителя — письмо начинает свою ветку', async () => {
    state.parent = null;
    await syncAccount(row());
    expect(state.inserts[0]?.args[10]).toBe('<reply-from-outlook@owner.test>');
    expect(state.inserts[0]?.args[11]).toBeNull();
  });

  it('письмо уже есть (отправлено из ERP) — второй строки и связывания нет', async () => {
    state.duplicate = true;
    const result = await syncAccount(row());
    expect(result.sent).toMatchObject({ status: 'ok', inserted: 0, lastUid: 7 });
    expect(state.links).toHaveLength(0);
  });

  it('свой курсор папки: уже забранное письмо повторно не принимается', async () => {
    await syncAccount(row({ sentFolder: 'Sent Items', sentLastUid: 7, sentUidValidity: 99 }));
    expect(state.sentStatusAsked).toBe(1);
    // UID 7 уже забран: fetch отдаёт его снова (так ведут себя серверы на «8:*»), письмо не вставляется.
    expect(state.inserts).toHaveLength(0);
  });

  it('«не забирать» — папку не трогаем', async () => {
    const result = await syncAccount(row({ sentFolder: '' }));
    expect(state.sentStatusAsked).toBe(0);
    expect(result.sent).toMatchObject({ status: 'skipped', error: null });
  });

  it('сбой «Отправленных» не валит приём «Входящих» и не двигает курсор', async () => {
    state.failSent = true;
    const result = await syncAccount(row({ sentLastUid: 3, sentUidValidity: 99 }));
    expect(result.lastUid).toBe(0);
    expect(result.sent).toMatchObject({ status: 'error', lastUid: 3, discoveredFolder: null });
    expect(result.sent?.error).toContain('обрыв связи');
  });

  it('помечает auto_submitted=true для автоответов из серверной папки «Отправленные» (#568)', async () => {
    await syncAccount(row());
    expect(state.inserts[0]?.args[16]).toBe(false);

    state.inserts.length = 0;
    state.sentHeaders = new Map([['auto-submitted', 'auto-replied']]);
    await syncAccount(row());
    expect(state.inserts[0]?.args[16]).toBe(true);
  });
});
