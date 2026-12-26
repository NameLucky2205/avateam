import { beforeEach, describe, expect, it, vi } from 'vitest';
const { query, state, audit } = vi.hoisted(() => ({ query: vi.fn(), state: { roleId: null as number | null, role: 'admin', active: true, staff: true }, audit: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query }, tx: (fn: (db: unknown) => unknown) => fn({ query }), currentAccountId: () => 1, runWithAccount: (_id: number, fn: () => unknown) => fn() }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('./mailbox-audit.js', () => ({ auditMailboxAccess: audit }));
import { addMailboxMirror, assertMirrorAdmin, listMailboxMirrors, listMirrorSources, mirrorAttachment, mirrorMessage, mirrorMessages, removeMailboxMirror, setMirrorRead } from './mailbox-mirrors.js';
const viewer = { userId: 1, role: 'admin' as const, isStaff: true };
beforeEach(() => {
  vi.resetAllMocks(); state.roleId = null; state.role = 'admin'; state.active = true; state.staff = true;
  query.mockImplementation(async (sql: string) => {
    if (sql.includes('u.permission_role_id')) return { rows: [{ roleId: state.roleId, active: state.active, status: 'active' }] };
    if (sql.startsWith('SELECT role,')) return { rows: [{ role: state.role, isStaff: state.staff }] };
    return { rows: [] };
  });
});
describe('доступ к зеркалам почты с ограничивающей ролью', () => {
  it('отказывает профилированному администратору во всех путях до чтения почты или записи', async () => {
    state.roleId = 10;
    const calls = [() => listMirrorSources(viewer), () => listMailboxMirrors(viewer), () => addMailboxMirror(viewer, 2),
      () => removeMailboxMirror(viewer, 2), () => mirrorMessages(viewer, 2, { folder: 'inbox' }),
      () => mirrorMessage(viewer, 2, 3), () => setMirrorRead(viewer, 2, 3, true), () => mirrorAttachment(viewer, 2, 3, 4)];
    for (const call of calls) await expect(call()).rejects.toMatchObject({ status: 403 });
    expect(query.mock.calls.every(([sql]) => !sql.includes('email_'))).toBe(true);
    expect(audit).not.toHaveBeenCalled();
  });
  it('разрешает владельца и администратора без профиля, но учитывает актуальную базовую роль', async () => {
    await expect(assertMirrorAdmin(viewer)).resolves.toBeUndefined();
    state.role = 'member';
    await expect(assertMirrorAdmin(viewer)).rejects.toMatchObject({ status: 403 });
    state.role = 'owner'; state.roleId = 5;
    await expect(assertMirrorAdmin({ ...viewer, role: 'owner' })).resolves.toBeUndefined();
  });
  it('ошибка чтения роли, выключенный профиль и внешний пользователь не открывают доступ', async () => {
    query.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(assertMirrorAdmin(viewer)).rejects.toThrow('database unavailable');
    state.roleId = 10; state.active = false;
    await expect(assertMirrorAdmin(viewer)).rejects.toMatchObject({ status: 403 });
    state.roleId = null; state.staff = false;
    await expect(assertMirrorAdmin(viewer)).rejects.toMatchObject({ status: 403 });
  });
});
