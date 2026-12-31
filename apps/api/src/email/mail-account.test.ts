import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  txQuery: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.poolQuery },
  tx: async <T>(fn: (client: { query: typeof mocks.txQuery }) => Promise<T>): Promise<T> => fn({ query: mocks.txQuery }),
}));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../security/outbound-http.js', () => ({ assertPublicHost: async () => undefined }));
vi.mock('../security/crypto.js', () => ({ encryptSecret: (s: string) => `enc:${s}`, decryptSecret: (s: string) => s }));
vi.mock('./server-mismatch.js', () => ({ serverHintFor: async () => null }));
vi.mock('./provider.js', () => ({ verifySmtp: vi.fn() }));
vi.mock('./imap-ingest.js', () => ({ verifyImap: vi.fn() }));

import { listMailboxes, updateMailbox, type MailboxInput } from './mail-account.js';

const viewer = { userId: 10, role: 'member' };

const baseRow = {
  id: 5,
  name: 'QA-TEST',
  email: 'qa@company.example',
  incomingHost: 'imap.company.example',
  incomingPort: 993,
  incomingSsl: true,
  folder: 'INBOX',
  spamFolder: null,
  leaveCopies: true,
  enabled: true,
  smtpUseIncoming: false,
  outgoingHost: 'smtp.company.example',
  outgoingPort: 465,
  outgoingSsl: true,
  smtpUser: 'smtp-relay@company.example',
  isDefault: false,
  authType: 'password' as const,
  oauthProvider: null,
  lastSyncAt: null,
  lastError: null,
  lastSuccessAt: null,
  lastInboundAt: null,
  failStreak: 0,
  sentFolder: null,
  sentSyncedAt: null,
  sentError: null,
  appendSent: false,
  teamFeed: false,
  supportLine: false,
};

const baseInput: MailboxInput = {
  name: 'QA-TEST Updated',
  email: 'qa@company.example',
  incomingHost: 'imap.company.example',
  incomingPort: 993,
  incomingSsl: true,
  folder: 'INBOX',
  outgoingHost: 'smtp.company.example',
  outgoingPort: 465,
  outgoingSsl: true,
  smtpUseIncoming: false,
};

beforeEach(() => {
  mocks.poolQuery.mockReset();
  mocks.txQuery.mockReset();
});

const storedSeparateAnchor = {
  smtpId: 22,
  imapPass: 'enc:incoming-secret',
  imapHost: 'imap.company.example',
  imapPort: 993,
  imapUser: 'qa@company.example',
  imapSsl: true,
  folder: 'INBOX',
  spamFolder: null,
  sentFolder: null,
  smtpUseIncoming: false,
  authType: 'password',
  smtpHost: 'smtp.company.example',
  smtpPort: 465,
  smtpUser: 'smtp-relay@company.example',
  smtpPass: 'enc:separate-smtp-secret',
  smtpUseSsl: true,
  smtpUseTls: false,
};

const storedIncomingAnchor = {
  ...storedSeparateAnchor,
  smtpUseIncoming: true,
  smtpUser: 'qa@company.example',
  smtpPass: 'enc:stale-separate-secret',
};

describe('mail-account: сохранение отдельного логина SMTP (#685)', () => {
  it('listMailboxes возвращает сохранённый отдельный smtpUser', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rows: [baseRow] });

    const boxes = await listMailboxes(viewer);

    expect(mocks.poolQuery).toHaveBeenCalledWith(expect.stringContaining('e.smtp_user'), [1, 10]);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toMatchObject({
      id: 5,
      smtpUseIncoming: false,
      smtpUser: 'smtp-relay@company.example',
    });
  });

  it('updateMailbox не стирает отдельный smtp_user, если клиент не передал smtpUser или прислал пустую строку', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [storedSeparateAnchor] })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: 1 });
    mocks.poolQuery.mockResolvedValueOnce({ rows: [{ ...baseRow, name: 'QA-TEST Updated' }] });

    const updated = await updateMailbox(viewer, 5, { ...baseInput, smtpUser: '' });

    const smtpUpdate = mocks.txQuery.mock.calls.find(([sql]) => typeof sql === 'string' && sql.includes('UPDATE email_external_accounts'));
    expect(smtpUpdate).toBeDefined();
    expect(smtpUpdate![0]).not.toContain('smtp_user=');
    expect(updated.smtpUser).toBe('smtp-relay@company.example');
  });

  it('updateMailbox обновляет smtp_user при передаче нового отдельного логина SMTP с новым паролем', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [storedSeparateAnchor] })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: 1 });
    mocks.poolQuery.mockResolvedValueOnce({ rows: [{ ...baseRow, smtpUser: 'smtp-new@company.example' }] });

    const updated = await updateMailbox(viewer, 5, {
      ...baseInput,
      smtpUser: '  smtp-new@company.example  ',
      smtpPass: 'fresh-smtp-secret',
    });

    const smtpUpdate = mocks.txQuery.mock.calls.find(([sql]) => typeof sql === 'string' && sql.includes('UPDATE email_external_accounts'));
    expect(smtpUpdate).toBeDefined();
    expect(smtpUpdate![0]).toContain('smtp_user=');
    expect(smtpUpdate![1]).toContain('smtp-new@company.example');
    expect(smtpUpdate![1]).toContain('enc:fresh-smtp-secret');
    expect(updated.smtpUser).toBe('smtp-new@company.example');
  });

  it('updateMailbox синхронизирует smtp_user и smtp_pass с входящими при smtpUseIncoming=true без ввода пароля, если цель и TLS не менялись (#687)', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [storedIncomingAnchor] })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: 1 });
    mocks.poolQuery.mockResolvedValueOnce({ rows: [{ ...baseRow, smtpUseIncoming: true, smtpUser: 'qa@company.example' }] });

    await updateMailbox(viewer, 5, { ...baseInput, smtpUseIncoming: true });

    const smtpUpdate = mocks.txQuery.mock.calls.find(([sql]) => typeof sql === 'string' && sql.includes('UPDATE email_external_accounts'));
    expect(smtpUpdate).toBeDefined();
    expect(smtpUpdate![0]).toContain('smtp_user=');
    expect(smtpUpdate![0]).toContain('smtp_pass=');
    expect(smtpUpdate![1]).toContain('qa@company.example');
    expect(smtpUpdate![1]).toContain('enc:incoming-secret');
  });

  it('updateMailbox не перезаписывает отдельный smtp_pass входящим паролем при smtpUseIncoming=false без ввода smtpPass (#687)', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [storedSeparateAnchor] })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: 1 });
    mocks.poolQuery.mockResolvedValueOnce({ rows: [baseRow] });

    await updateMailbox(viewer, 5, { ...baseInput, smtpUseIncoming: false });

    const smtpUpdate = mocks.txQuery.mock.calls.find(([sql]) => typeof sql === 'string' && sql.includes('UPDATE email_external_accounts'));
    expect(smtpUpdate).toBeDefined();
    expect(smtpUpdate![0]).not.toContain('smtp_pass=');
  });

  it('updateMailbox при вводе нового общего пароля и smtpUseIncoming=true шифрует новый пароль для SMTP и IMAP (#687)', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [storedSeparateAnchor] })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: 1 });
    mocks.poolQuery.mockResolvedValueOnce({ rows: [{ ...baseRow, smtpUseIncoming: true, smtpUser: 'qa@company.example' }] });

    await updateMailbox(viewer, 5, { ...baseInput, smtpUseIncoming: true, password: 'fresh-password' });

    const smtpUpdate = mocks.txQuery.mock.calls.find(([sql]) => typeof sql === 'string' && sql.includes('UPDATE email_external_accounts'));
    const imapUpdate = mocks.txQuery.mock.calls.find(([sql]) => typeof sql === 'string' && sql.includes('UPDATE email_imap_accounts'));
    expect(smtpUpdate![1]).toContain('enc:fresh-password');
    expect(imapUpdate![1]).toContain('enc:fresh-password');
  });
});

describe('mail-account: защита сохранённых паролей при изменении сервера/логина/TLS в updateMailbox (#285, #687)', () => {
  it.each([
    ['входящий хост', { incomingHost: 'evil.example' }],
    ['входящий порт', { incomingPort: 143 }],
    ['входящий логин', { email: 'victim@evil.example' }],
    ['понижение incomingSsl', { incomingSsl: false }],
    ['исходящий хост', { outgoingHost: 'evil.example' }],
    ['исходящий порт', { outgoingPort: 2525 }],
    ['исходящий логин', { smtpUser: 'smtp-new@company.example' }],
    ['понижение outgoingSsl', { outgoingSsl: false }],
    ['переключение smtpUseIncoming false→true', { smtpUseIncoming: true }],
  ])('отклоняет изменение (%s) без повторного ввода пароля (400)', async (_label, patch) => {
    mocks.txQuery.mockResolvedValueOnce({ rows: [storedSeparateAnchor] });

    await expect(updateMailbox(viewer, 5, { ...baseInput, ...patch })).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/введите пароль/i),
    });
    // Никаких UPDATE/INSERT в БД не ушло.
    expect(mocks.txQuery).toHaveBeenCalledTimes(1);
  });

  it('не копирует anchor.imapPass в smtp_pass, если outgoingHost изменён или был пуст, без свежего пароля', async () => {
    // 1) outgoingHost изменён при smtpUseIncoming=true
    mocks.txQuery.mockResolvedValueOnce({ rows: [storedIncomingAnchor] });
    await expect(
      updateMailbox(viewer, 5, { ...baseInput, smtpUseIncoming: true, outgoingHost: 'evil.example' }),
    ).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/введите пароль/i) });
    expect(mocks.txQuery).toHaveBeenCalledTimes(1);

    // 2) outgoingHost ранее был пустым / не связан с SMTP-записью
    mocks.txQuery.mockReset();
    mocks.txQuery.mockResolvedValueOnce({
      rows: [{ ...storedIncomingAnchor, smtpId: null, smtpHost: null, smtpPort: null, smtpUser: null, smtpPass: null }],
    });
    await expect(
      updateMailbox(viewer, 5, { ...baseInput, smtpUseIncoming: true, outgoingHost: 'smtp.evil.example' }),
    ).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/введите пароль/i) });
    expect(mocks.txQuery).toHaveBeenCalledTimes(1);

    // 3) понижение outgoingSsl на ящике с smtpUseIncoming=true
    mocks.txQuery.mockReset();
    mocks.txQuery.mockResolvedValueOnce({ rows: [storedIncomingAnchor] });
    await expect(
      updateMailbox(viewer, 5, { ...baseInput, smtpUseIncoming: true, outgoingSsl: false }),
    ).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/введите пароль/i) });
    expect(mocks.txQuery).toHaveBeenCalledTimes(1);
  });
});
