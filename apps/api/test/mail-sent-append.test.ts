import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Readable } from 'node:stream';
import { SMTPServer } from 'smtp-server';
import type { ImapSyncRow } from '../src/email/imap-accounts.js';

/**
 * #60721: письмо из ERP и его копия на почтовом сервере — одно письмо.
 *
 * 1. Message-ID, который ERP сохраняет у отправленного, — ровно тот, что ушёл
 *    по SMTP: иначе копия из «Отправленных» сервера легла бы вторым письмом.
 * 2. Копия для «Отправленных» сервера (IMAP APPEND) несёт тот же Message-ID
 *    и кладётся, только если у ящика это включено.
 */
const imap = vi.hoisted(() => ({
  row: null as ImapSyncRow | null,
  connects: 0,
  appended: [] as Array<{ path: string; raw: string; flags: string[] }>,
}));

vi.mock('imapflow', () => ({
  ImapFlow: class {
    on() { return this; }
    async connect() { imap.connects += 1; }
    async logout() {}
    async list() {
      return [{ path: 'INBOX', flags: new Set() }, { path: 'INBOX.Sent', specialUse: '\\Sent', flags: new Set() }];
    }
    async append(path: string, raw: Buffer, flags: string[]) {
      imap.appended.push({ path, raw: raw.toString('utf8'), flags });
      return { destination: path };
    }
  },
}));
vi.mock('../src/email/imap-accounts.js', () => ({ syncRowById: async () => imap.row }));
vi.mock('../src/email/mail-oauth.js', () => ({ accessTokenFor: async () => 'token', graphAccessTokenFor: async () => 'graph-token' }));

import { appendToServerSent, composeSentCopy } from '../src/email/sent-append.js';
import { newMessageId, smtpProviderFromConfig } from '../src/email/provider.js';

const box = (over: Partial<ImapSyncRow> = {}): ImapSyncRow => ({
  id: 4, accountId: 1, userId: 10, mailboxId: 7,
  imapHost: 'imap.test.invalid', imapPort: 993, imapUser: 'owner@beget.test',
  imapPass: 'synthetic', useSsl: true, folder: 'INBOX', spamFolder: '',
  spamLastUid: 0, spamUidValidity: null, deleteOnFetch: false,
  lastUid: 0, uidValidity: null, authType: 'password', lastSyncAt: null,
  supportLine: false, supportTeamId: null,
  sentFolder: null, sentLastUid: 0, sentUidValidity: null, appendSent: true,
  ...over,
});

const mail = {
  from: 'Владелец <owner@beget.test>', to: ['client@client.test'], bcc: ['archive@beget.test'],
  subject: 'Счёт', text: 'Добрый день',
};

beforeEach(() => {
  imap.row = box();
  imap.connects = 0;
  imap.appended.length = 0;
});

describe('Message-ID отправленного', () => {
  let server: SMTPServer;
  let port = 0;
  const received: string[] = [];

  beforeAll(async () => {
    server = new SMTPServer({
      authOptional: true, hideSTARTTLS: true,
      onData(stream: Readable, _session: unknown, cb: (err?: Error | null) => void) {
        let data = '';
        stream.on('data', (c: Buffer) => { data += c.toString(); });
        stream.on('end', () => { received.push(data); cb(); });
      },
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.server.address() as { port: number }).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('уходит по SMTP тот же Message-ID, что ERP сохранит у письма', async () => {
    const id = newMessageId('owner@beget.test');
    expect(id).toMatch(/^<[^<>@\s]+@beget\.test>$/);
    const provider = smtpProviderFromConfig({ host: '127.0.0.1', port, secure: false, user: '', pass: '', insecure: true });
    const sent = await provider.send({ ...mail, messageId: id });
    expect(sent.messageId).toBe(id);
    expect(received.at(-1)).toContain(`Message-ID: ${id}`);
  });

  it('копия для сервера — с тем же Message-ID и со скрытой копией', async () => {
    const raw = (await composeSentCopy({ ...mail, messageId: '<copy-1@beget.test>' })).toString('utf8');
    expect(raw).toContain('Message-ID: <copy-1@beget.test>');
    expect(raw).toContain('Bcc: archive@beget.test');
  });
});

describe('копия в «Отправленные» сервера', () => {
  it('включено — копия ложится в найденную папку \\Sent прочитанной', async () => {
    expect(await appendToServerSent(4, { ...mail, messageId: '<copy-2@beget.test>' })).toBe(true);
    expect(imap.appended).toHaveLength(1);
    expect(imap.appended[0]).toMatchObject({ path: 'INBOX.Sent', flags: ['\\Seen'] });
    expect(imap.appended[0]?.raw).toContain('Message-ID: <copy-2@beget.test>');
  });

  it('выбранная вручную папка важнее найденной', async () => {
    imap.row = box({ sentFolder: 'Отправленные' });
    await appendToServerSent(4, { ...mail, messageId: '<copy-3@beget.test>' });
    expect(imap.appended[0]?.path).toBe('Отправленные');
  });

  it('выключено (по умолчанию) или «не забирать» — к серверу не ходим', async () => {
    imap.row = box({ appendSent: false });
    expect(await appendToServerSent(4, { ...mail, messageId: '<copy-4@beget.test>' })).toBe(false);
    imap.row = box({ sentFolder: '' });
    expect(await appendToServerSent(4, { ...mail, messageId: '<copy-5@beget.test>' })).toBe(false);
    imap.row = null;
    expect(await appendToServerSent(4, { ...mail, messageId: '<copy-6@beget.test>' })).toBe(false);
    expect(imap.connects).toBe(0);
    expect(imap.appended).toHaveLength(0);
  });
});
