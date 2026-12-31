import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImapSyncRow } from './imap-accounts.js';

const mocks = vi.hoisted(() => ({
  row: null as ImapSyncRow | null,
  lookup: vi.fn(),
  connect: vi.fn(),
  ctorOpts: [] as Array<Record<string, unknown>>,
}));

vi.mock('node:dns/promises', () => ({
  lookup: mocks.lookup,
}));

vi.mock('imapflow', () => ({
  ImapFlow: class {
    constructor(opts: Record<string, unknown>) {
      mocks.ctorOpts.push(opts);
    }
    on() { return this; }
    async connect() { mocks.connect(); }
    async logout() {}
    async list() {
      return [{ path: 'INBOX.Sent', specialUse: '\\Sent', flags: new Set() }];
    }
    async append() {
      return { destination: 'INBOX.Sent' };
    }
  },
}));

vi.mock('./imap-accounts.js', () => ({
  syncRowById: async () => mocks.row,
}));

vi.mock('./mail-oauth.js', () => ({
  accessTokenFor: async () => 'oauth-token',
}));

import { appendToServerSent } from './sent-append.js';

function makeRow(imapHost: string): ImapSyncRow {
  return {
    id: 11,
    accountId: 1,
    userId: 5,
    mailboxId: 9,
    imapHost,
    imapPort: 993,
    imapUser: 'owner@mail.example',
    imapPass: 'synthetic',
    useSsl: true,
    folder: 'INBOX',
    spamFolder: null,
    spamLastUid: 0,
    spamUidValidity: null,
    deleteOnFetch: false,
    lastUid: 0,
    uidValidity: null,
    authType: 'password',
    lastSyncAt: null,
    supportLine: false,
    supportTeamId: null,
    sentFolder: null,
    sentLastUid: 0,
    sentUidValidity: null,
    appendSent: true,
  };
}

const mail = {
  from: 'owner@mail.example',
  to: ['client@client.example'],
  subject: 'Test',
  text: 'Hello',
  messageId: '<sent-append-ssrf@mail.example>',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.ctorOpts.length = 0;
  mocks.row = makeRow('imap.test.invalid');
});

describe('appendToServerSent SSRF & timeout hardening', () => {
  it('отклоняет приватные/loopback/metadata адреса и никогда не вызывает ImapFlow.connect()', async () => {
    for (const host of ['127.0.0.1', 'localhost', '169.254.169.254', '10.0.0.5', '192.168.1.1', '::1']) {
      mocks.row = makeRow(host);
      await expect(appendToServerSent(11, mail)).rejects.toMatchObject({ status: 400 });
    }
    expect(mocks.ctorOpts).toHaveLength(0);
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it('отклоняет DNS-rebinding домен, разрешающийся в приватный IP, до ImapFlow.connect()', async () => {
    mocks.row = makeRow('rebind.attacker.example');
    mocks.lookup.mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
      { address: '169.254.169.254', family: 4 },
    ]);

    await expect(appendToServerSent(11, mail)).rejects.toMatchObject({ status: 400 });
    expect(mocks.lookup).toHaveBeenCalledWith('rebind.attacker.example', { all: true });
    expect(mocks.ctorOpts).toHaveLength(0);
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it('передаёт явные таймауты IMAP при допустимом публичном/тестовом хосте', async () => {
    mocks.row = makeRow('imap.test.invalid');
    const ok = await appendToServerSent(11, mail);
    expect(ok).toBe(true);
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(mocks.ctorOpts[0]).toMatchObject({
      host: 'imap.test.invalid',
      port: 993,
      secure: true,
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 60_000,
    });
  });
});
