import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  txQuery: vi.fn(),
  verifySmtp: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.poolQuery },
  tx: async <T>(fn: (client: { query: typeof mocks.txQuery }) => Promise<T>): Promise<T> => fn({ query: mocks.txQuery }),
}));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../security/outbound-http.js', () => ({ assertPublicHost: async () => undefined }));
vi.mock('../security/crypto.js', () => ({
  encryptSecret: (s: string) => `enc:${s}`,
  decryptSecret: (s: string) => (s.startsWith('enc:') ? s.slice(4) : s),
}));
vi.mock('./provider.js', () => ({ verifySmtp: mocks.verifySmtp }));

import {
  defaultExternalSmtp,
  externalSenderByMailbox,
  testExternalAccount,
  updateExternalAccount,
} from './external-accounts.js';

const viewer = { userId: 10, role: 'member' };

beforeEach(() => {
  mocks.poolQuery.mockReset();
  mocks.txQuery.mockReset();
  mocks.verifySmtp.mockReset();
});

describe('external-accounts: использование учётных данных IMAP при smtp_use_incoming=true (#687)', () => {
  it('externalSenderByMailbox берёт imap_user и imap_pass при smtp_use_incoming=true вместо устаревшего smtp_pass', async () => {
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [{
        id: 22,
        fromName: 'QA User',
        fromEmail: 'qa@company.example',
        smtpHost: 'smtp.company.example',
        smtpPort: 465,
        smtpUser: 'qa@company.example',
        smtpPass: 'enc:stale-separate-smtp-pass',
        useSsl: true,
        useTls: false,
        signature: '',
        imapAccountId: 5,
        authType: 'password',
        oauthProvider: null,
        smtpUseIncoming: true,
        imapUser: 'qa@company.example',
        imapPass: 'enc:incoming-imap-pass',
      }],
    });

    const sender = await externalSenderByMailbox(viewer, 5);

    expect(sender).not.toBeNull();
    expect(sender!.config).toMatchObject({
      user: 'qa@company.example',
      pass: 'incoming-imap-pass',
    });
  });

  it('defaultExternalSmtp сохраняет отдельные smtp_user и smtp_pass при smtp_use_incoming=false', async () => {
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [{
        id: 22,
        fromName: 'QA User',
        fromEmail: 'qa@company.example',
        smtpHost: 'smtp.company.example',
        smtpPort: 465,
        smtpUser: 'relay@company.example',
        smtpPass: 'enc:separate-smtp-pass',
        useSsl: true,
        useTls: false,
        signature: '',
        imapAccountId: 5,
        authType: 'password',
        oauthProvider: null,
        smtpUseIncoming: false,
        imapUser: 'qa@company.example',
        imapPass: 'enc:incoming-imap-pass',
      }],
    });

    const sender = await defaultExternalSmtp(viewer);

    expect(sender).not.toBeNull();
    expect(sender!.config).toMatchObject({
      user: 'relay@company.example',
      pass: 'separate-smtp-pass',
    });
  });
});

describe('external-accounts: защита паролей при обновлении и проверке (#285, #687)', () => {
  const storedExt = {
    smtpHost: 'smtp.company.example',
    smtpPort: 465,
    smtpUser: 'relay@company.example',
    smtpPass: 'enc:secret-smtp',
    useSsl: true,
    useTls: false,
    linkedUseIncoming: false,
    linkedOauth: false,
  };

  const returnedExt = {
    id: 22,
    fromName: 'QA User',
    fromEmail: 'qa@company.example',
    smtpHost: 'smtp.company.example',
    smtpPort: 465,
    smtpUser: 'relay@company.example',
    useSsl: true,
    useTls: false,
    replyToSelf: false,
    saveToSent: true,
    isDefault: false,
    signature: 'sig',
  };

  const basePatch = {
    fromName: 'QA User',
    fromEmail: 'qa@company.example',
    smtpHost: 'smtp.company.example',
    smtpPort: 465,
    smtpUser: 'relay@company.example',
    useSsl: true,
    useTls: false,
  };

  it.each([
    ['хост', { smtpHost: 'evil.example' }],
    ['порт', { smtpPort: 2525 }],
    ['логин', { smtpUser: 'other@company.example' }],
    ['отключение SSL', { useSsl: false, useTls: false }],
    ['понижение SSL→STARTTLS', { useSsl: false, useTls: true }],
  ])('updateExternalAccount отклоняет изменение (%s) без smtpPass (400)', async (_label, patch) => {
    mocks.txQuery.mockResolvedValueOnce({ rows: [storedExt] });

    await expect(updateExternalAccount(viewer, 22, { ...basePatch, ...patch })).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/введите пароль/i),
    });
    expect(mocks.txQuery).toHaveBeenCalledTimes(1);
  });

  it('updateExternalAccount разрешает менять несекретные поля без smtpPass при тех же хосте/порте/логине/TLS', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [storedExt] })
      .mockResolvedValueOnce({ rows: [{ ...returnedExt, signature: 'Новая подпись' }] });

    const res = await updateExternalAccount(viewer, 22, { ...basePatch, signature: 'Новая подпись' });
    expect(res.signature).toBe('Новая подпись');
  });

  it('updateExternalAccount запрещает менять хост/порт/TLS без пароля при связанном email_imap_accounts.smtp_use_incoming=true', async () => {
    const linked = { ...storedExt, smtpPass: '', linkedUseIncoming: true };
    for (const patch of [
      { smtpHost: 'evil.example' },
      { smtpPort: 587 },
      { useSsl: false },
      { useTls: true },
    ]) {
      mocks.txQuery.mockReset();
      mocks.txQuery.mockResolvedValueOnce({ rows: [linked] });
      await expect(updateExternalAccount(viewer, 22, { ...basePatch, ...patch })).rejects.toMatchObject({
        status: 400,
        message: expect.stringMatching(/введите пароль/i),
      });
      expect(mocks.txQuery).toHaveBeenCalledTimes(1);
    }
  });

  it('updateExternalAccount при явной передаче нового smtpPass сбрасывает smtp_use_incoming=false на связанном IMAP-ящике (#687)', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ ...storedExt, linkedUseIncoming: true }] })
      .mockResolvedValueOnce({ rows: [{ ...returnedExt, smtpHost: 'smtp.new.example' }] })
      .mockResolvedValueOnce({ rowCount: 1 });

    await updateExternalAccount(viewer, 22, {
      ...basePatch,
      smtpHost: 'smtp.new.example',
      smtpPass: 'brand-new-smtp-secret',
    });

    const unlinkCall = mocks.txQuery.mock.calls.find(
      ([sql]) => typeof sql === 'string' && sql.includes('UPDATE email_imap_accounts SET smtp_use_incoming=false'),
    );
    expect(unlinkCall).toBeDefined();
    expect(unlinkCall![1]).toEqual([1, 10, 22]);
  });

  it('testExternalAccount отклоняет понижение TLS без smtpPass (400)', async () => {
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [{
        smtp_host: 'smtp.company.example',
        smtp_port: 465,
        smtp_user: 'relay@company.example',
        smtp_pass: 'enc:secret-smtp',
        use_ssl: true,
        use_tls: false,
      }],
    });

    await expect(
      testExternalAccount(viewer, { ...basePatch, useSsl: false, useTls: false }, 22),
    ).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/введите пароль/i) });
    expect(mocks.verifySmtp).not.toHaveBeenCalled();
  });
});
