import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * «Проверить соединение» у ящика, подключённого через «Войти через Microsoft»
 * (жалоба владельца 03.11.2026: кнопка ничего не показывала). Проверка шла с
 * пустым паролем по IMAP и по SMTP-порту 587, который хостинг закрыл, — и
 * висела до тайм-аута. У OAuth-ящика проверяем IMAP ключом входа, а отправку —
 * ключом Graph, через который она и идёт.
 */
const m = vi.hoisted(() => ({
  query: vi.fn(),
  verifyImap: vi.fn(),
  verifySmtp: vi.fn(),
  accessTokenFor: vi.fn(),
  graphAccessTokenFor: vi.fn(),
}));
vi.mock('../db.js', () => ({ pool: { query: m.query }, tx: vi.fn() }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../email/imap-ingest.js', () => ({ verifyImap: m.verifyImap }));
vi.mock('../email/provider.js', () => ({ verifySmtp: m.verifySmtp }));
vi.mock('../email/mail-oauth.js', () => ({
  accessTokenFor: m.accessTokenFor,
  graphAccessTokenFor: m.graphAccessTokenFor,
}));
vi.mock('../security/crypto.js', () => ({ encryptSecret: (s: string) => s, decryptSecret: (s: string) => s }));

import { testMailbox } from '../email/mail-account.js';

const viewer = { userId: 1, role: 'owner' } as Parameters<typeof testMailbox>[0];
const outlookBox = {
  email: 'user@outlook.example',
  incomingHost: 'outlook.office365.com', incomingPort: 993, incomingSsl: true, folder: 'INBOX',
  outgoingHost: 'smtp.office365.com', outgoingPort: 587, outgoingSsl: false, smtpUseIncoming: true,
} as Parameters<typeof testMailbox>[1];

beforeEach(() => {
  for (const fn of Object.values(m)) fn.mockReset();
  m.query.mockResolvedValue({ rows: [{
    authType: 'oauth', oauthProvider: 'microsoft',
    imapHost: 'outlook.office365.com', imapPort: 993, imapUser: 'user@outlook.example', imapSsl: true,
  }] });
  m.accessTokenFor.mockResolvedValue('imap-token');
  m.graphAccessTokenFor.mockResolvedValue('graph-token');
  m.verifyImap.mockResolvedValue(undefined);
});

describe('проверка соединения у ящика «Войти через Microsoft»', () => {
  it('IMAP проверяется ключом входа, отправка — ключом Graph, SMTP 587 не трогаем', async () => {
    await expect(testMailbox(viewer, outlookBox, 42)).resolves.toEqual({ ok: true });
    expect(m.verifyImap).toHaveBeenCalledWith(expect.objectContaining({ user: 'user@outlook.example', accessToken: 'imap-token' }));
    expect(m.graphAccessTokenFor).toHaveBeenCalledWith(42);
    expect(m.verifySmtp).not.toHaveBeenCalled();
  });

  it('ящик без согласия на Graph — проверка говорит, что его надо переподключить', async () => {
    m.graphAccessTokenFor.mockRejectedValue(new Error('Ящик Microsoft подключён без права отправки через Microsoft Graph — переподключите ящик'));
    await expect(testMailbox(viewer, outlookBox, 42)).rejects.toMatchObject({
      status: 400, message: expect.stringMatching(/^Отправка: .*переподключите ящик/),
    });
  });

  it('ящик с паролем проверяется по-прежнему: IMAP и SMTP паролем', async () => {
    m.query.mockResolvedValue({ rows: [passwordBox] });
    m.verifySmtp.mockResolvedValue(undefined);
    await testMailbox(viewer, passwordInput, 7);
    expect(m.verifySmtp).toHaveBeenCalled();
    expect(m.graphAccessTokenFor).not.toHaveBeenCalled();
  });

  it('ключ входа уходит только на сохранённый сервер, а не на хост из запроса (#285)', async () => {
    await testMailbox(viewer, { ...outlookBox, incomingHost: 'evil.example', incomingPort: 9993, email: 'x@evil.example' }, 42);
    expect(m.verifyImap).toHaveBeenCalledWith(expect.objectContaining({
      host: 'outlook.office365.com', port: 993, user: 'user@outlook.example', accessToken: 'imap-token',
    }));
  });
});

const passwordBox = {
  authType: 'password', oauthProvider: null, imapPass: 'p', smtpPass: 's',
  imapHost: 'imap.beget.com', imapPort: 993, imapUser: 'a@example.com', imapSsl: true,
  smtpHost: 'smtp.beget.com', smtpPort: 465, smtpUser: 'a@example.com',
};
const passwordInput = {
  ...outlookBox, email: 'a@example.com', incomingHost: 'imap.beget.com',
  outgoingHost: 'smtp.beget.com', outgoingPort: 465,
} as Parameters<typeof testMailbox>[1];

describe('сохранённый пароль не уходит на чужой сервер (#285)', () => {
  beforeEach(() => {
    m.query.mockResolvedValue({ rows: [passwordBox] });
    m.verifySmtp.mockResolvedValue(undefined);
  });

  it('те же сервер и логин — подставляется сохранённый пароль', async () => {
    await testMailbox(viewer, passwordInput, 7);
    expect(m.verifyImap).toHaveBeenCalledWith(expect.objectContaining({ host: 'imap.beget.com', pass: 'p' }));
    expect(m.verifySmtp).toHaveBeenCalledWith(expect.objectContaining({ host: 'smtp.beget.com', pass: 's' }));
  });

  it.each([
    ['хост', { incomingHost: 'evil.example' }],
    ['порт', { incomingPort: 9993 }],
    ['логин', { email: 'x@evil.example' }],
  ])('изменён входящий %s и пароль пуст — 400 «введите пароль», соединения нет', async (_n, patch) => {
    await expect(testMailbox(viewer, { ...passwordInput, ...patch }, 7)).rejects.toMatchObject({
      status: 400, message: expect.stringMatching(/введите пароль/i),
    });
    expect(m.verifyImap).not.toHaveBeenCalled();
    expect(m.verifySmtp).not.toHaveBeenCalled();
  });

  it('изменён сервер отправки и пароль пуст — 400, SMTP-пароль никуда не уходит', async () => {
    await expect(testMailbox(viewer, { ...passwordInput, outgoingHost: 'evil.example' }, 7)).rejects.toMatchObject({
      status: 400, message: expect.stringMatching(/введите пароль/i),
    });
    expect(m.verifyImap).not.toHaveBeenCalled();
    expect(m.verifySmtp).not.toHaveBeenCalled();
  });

  it('новый пароль введён — проверяем на новом сервере этим паролем', async () => {
    await testMailbox(viewer, { ...passwordInput, incomingHost: 'imap.new.example', outgoingHost: 'smtp.new.example', password: 'new' }, 7);
    expect(m.verifyImap).toHaveBeenCalledWith(expect.objectContaining({ host: 'imap.new.example', pass: 'new' }));
    expect(m.verifySmtp).toHaveBeenCalledWith(expect.objectContaining({ host: 'smtp.new.example', pass: 'new' }));
  });

  it('проверка из списка без отдельного логина SMTP берёт сохранённый логин, а не отказывает', async () => {
    m.query.mockResolvedValue({ rows: [{ ...passwordBox, smtpUser: 'robot@example.com' }] });
    await testMailbox(viewer, { ...passwordInput, smtpUseIncoming: false }, 7);
    expect(m.verifySmtp).toHaveBeenCalledWith(expect.objectContaining({ user: 'robot@example.com', pass: 's' }));
  });

  it('legacy-ящик с smtp_use_incoming=true подставляет saved.imapPass и saved.imapUser при совпадении smtpHost/Port и TLS (#687)', async () => {
    m.query.mockResolvedValue({
      rows: [{
        ...passwordBox,
        smtpUseIncoming: true,
        imapPass: 'incoming-secret',
        smtpPass: 'stale-separate-pass',
        smtpUser: 'old-relay@example.com',
        smtpUseSsl: true,
        smtpUseTls: false,
      }],
    });
    await testMailbox(viewer, { ...passwordInput, outgoingSsl: true, smtpUseIncoming: true }, 7);
    expect(m.verifySmtp).toHaveBeenCalledWith(expect.objectContaining({
      host: 'smtp.beget.com',
      port: 465,
      user: 'a@example.com',
      pass: 'incoming-secret',
    }));
  });

  it('отклоняет понижение TLS (incomingSsl/outgoingSsl) без повторного ввода пароля (#285)', async () => {
    m.query.mockResolvedValue({
      rows: [{ ...passwordBox, smtpUseIncoming: true, smtpUseSsl: true, smtpUseTls: false }],
    });
    await expect(
      testMailbox(viewer, { ...passwordInput, incomingSsl: false, outgoingSsl: true }, 7),
    ).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/введите пароль/i) });
    await expect(
      testMailbox(viewer, { ...passwordInput, incomingSsl: true, outgoingSsl: false }, 7),
    ).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/введите пароль/i) });
    expect(m.verifyImap).not.toHaveBeenCalled();
    expect(m.verifySmtp).not.toHaveBeenCalled();
  });

  it('не подставляет saved.imapPass при smtp_use_incoming=false и пустом smtp_pass (#285)', async () => {
    m.query.mockResolvedValue({
      rows: [{ ...passwordBox, smtpUseIncoming: false, smtpPass: '', smtpUseSsl: true, smtpUseTls: false }],
    });
    await testMailbox(viewer, { ...passwordInput, outgoingSsl: true, smtpUseIncoming: true }, 7);
    expect(m.verifySmtp).toHaveBeenCalledWith(expect.objectContaining({ pass: '' }));
  });
});
