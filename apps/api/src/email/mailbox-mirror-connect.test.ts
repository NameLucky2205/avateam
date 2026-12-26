import { beforeEach, describe, expect, it, vi } from 'vitest';

// Подключение ящика администратором (31.10.2026): «должна быть функциональность
// любого ящика добавления». База, IMAP и просмотр — заглушки: проверяем, что
// заводится, на кого и в каком порядке.
const m = vi.hoisted(() => ({
  query: vi.fn(),
  assertMirrorAdmin: vi.fn(),
  addMailboxMirror: vi.fn(),
  createImapAccount: vi.fn(),
  syncRowById: vi.fn(),
  syncAccountLocked: vi.fn(),
  verifyImap: vi.fn(),
  audit: vi.fn(),
}));
vi.mock('../db.js', () => ({ pool: { query: m.query } }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 7 }));
vi.mock('./mailbox-mirrors.js', () => ({ assertMirrorAdmin: m.assertMirrorAdmin, addMailboxMirror: m.addMailboxMirror }));
vi.mock('./imap-accounts.js', () => ({ createImapAccount: m.createImapAccount, syncRowById: m.syncRowById }));
vi.mock('./imap-ingest.js', () => ({ syncAccountLocked: m.syncAccountLocked, verifyImap: m.verifyImap }));
vi.mock('./mailbox-audit.js', () => ({ auditMailboxAccess: m.audit }));

import { connectMailboxForViewing, imapServerHint } from './mailbox-mirror-connect.js';

const admin = { userId: 1, role: 'admin' as const, isStaff: true };
const HINT = { imapHost: 'imap.example.com', imapPort: 993, useSsl: true };

/** Ответы базы по смыслу запроса: сотрудник, уже подключённый адрес, сервер домена. */
function db({ owner = true, existing = null as number | null, hint = HINT as typeof HINT | null } = {}): void {
  m.query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM users')) return { rows: owner ? [{ id: 108 }] : [] };
    if (sql.includes('lower(imap_user)')) return { rows: existing ? [{ id: existing }] : [] };
    if (sql.includes('split_part')) return { rows: hint ? [hint] : [] };
    return { rows: [] };
  });
}

beforeEach(() => {
  for (const fn of Object.values(m)) fn.mockReset();
  m.assertMirrorAdmin.mockResolvedValue(undefined);
  m.addMailboxMirror.mockResolvedValue({ id: 5 });
  m.createImapAccount.mockResolvedValue({ id: 30 });
  m.verifyImap.mockResolvedValue(undefined);
  m.syncRowById.mockResolvedValue({ id: 30 });
  m.syncAccountLocked.mockResolvedValue({ inserted: 0 });
});

describe('администратор подключает ящик сотрудника', () => {
  it('новый адрес: сервер берётся по домену, ящик заводится на сотрудника, просмотр добавлен', async () => {
    db();
    const out = await connectMailboxForViewing(admin, { ownerId: 108, email: ' XXX@example.com ', password: 'p' });
    expect(m.verifyImap).toHaveBeenCalledWith({ host: 'imap.example.com', port: 993, secure: true, user: 'xxx@example.com', pass: 'p' });
    // Владелец — сотрудник, а не администратор: письма лягут в его почту.
    expect(m.createImapAccount).toHaveBeenCalledWith({ userId: 108, role: 'member' },
      expect.objectContaining({ imapUser: 'xxx@example.com', imapPass: 'p', imapHost: 'imap.example.com' }));
    expect(m.audit).toHaveBeenCalledWith(1, 'mailbox_mirror_connected', { sourceId: 30 }, undefined);
    expect(m.addMailboxMirror).toHaveBeenCalledWith(admin, 30, undefined);
    expect(out).toEqual({ mirrorId: 5, sourceId: 30, created: true });
    await vi.waitFor(() => expect(m.syncAccountLocked).toHaveBeenCalled());
  });

  it('уже подключённый адрес второй раз не заводится — только просмотр', async () => {
    db({ existing: 20 });
    const out = await connectMailboxForViewing(admin, { ownerId: 108, email: 'xxx@example.com', password: 'p' });
    expect(out).toEqual({ mirrorId: 5, sourceId: 20, created: false });
    expect(m.verifyImap).not.toHaveBeenCalled();
    expect(m.createImapAccount).not.toHaveBeenCalled();
  });

  it('указанный сервер важнее подсказки по домену', async () => {
    db();
    await connectMailboxForViewing(admin, { ownerId: 108, email: 'a@mail.example', password: 'p', imapHost: 'imap.example', imapPort: 143, useSsl: false });
    expect(m.verifyImap).toHaveBeenCalledWith(expect.objectContaining({ host: 'imap.example', port: 143, secure: false }));
  });

  it('домен без подключённых ящиков и без сервера — понятная ошибка, ничего не заведено', async () => {
    db({ hint: null });
    await expect(connectMailboxForViewing(admin, { ownerId: 108, email: 'a@new.example', password: 'p' }))
      .rejects.toMatchObject({ status: 400, message: expect.stringContaining('new.example') });
    expect(m.createImapAccount).not.toHaveBeenCalled();
  });

  it('неверный пароль — 400, подключение не заводится', async () => {
    db();
    m.verifyImap.mockRejectedValue(new Error('Authentication failed'));
    await expect(connectMailboxForViewing(admin, { ownerId: 108, email: 'xxx@example.com', password: 'bad' }))
      .rejects.toMatchObject({ status: 400, message: 'IMAP: Authentication failed' });
    expect(m.createImapAccount).not.toHaveBeenCalled();
    expect(m.addMailboxMirror).not.toHaveBeenCalled();
  });

  it('сотрудник другого аккаунта — 404', async () => {
    db({ owner: false });
    await expect(connectMailboxForViewing(admin, { ownerId: 999, email: 'xxx@example.com', password: 'p' }))
      .rejects.toMatchObject({ status: 404 });
    expect(m.createImapAccount).not.toHaveBeenCalled();
  });

  it('не администратор — отказ до любых запросов', async () => {
    m.assertMirrorAdmin.mockRejectedValue(Object.assign(new Error('нет'), { status: 403 }));
    const member = { userId: 2, role: 'member' as const, isStaff: true };
    await expect(connectMailboxForViewing(member, { ownerId: 108, email: 'xxx@example.com', password: 'p' }))
      .rejects.toMatchObject({ status: 403 });
    await expect(imapServerHint(member, 'xxx@example.com')).rejects.toMatchObject({ status: 403 });
    expect(m.query).not.toHaveBeenCalled();
  });
});
