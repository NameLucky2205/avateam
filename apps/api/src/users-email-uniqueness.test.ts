import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from './db.js';
import { hashPassword } from './auth/password.js';

const dbMocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  bypassQuery: vi.fn(),
  txQuery: vi.fn(),
  recordAuthEvent: vi.fn(),
}));

vi.mock('./db.js', () => ({
  pool: { query: dbMocks.poolQuery },
  bypassQuery: dbMocks.bypassQuery,
  tx: async <T>(fn: (c: { query: typeof dbMocks.txQuery }) => Promise<T>): Promise<T> => fn({ query: dbMocks.txQuery }),
  runWithAccount: <T>(_acc: number, fn: () => T): T => fn(),
}));
vi.mock('./metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('./permission-context.js', () => ({ auditPermissionChange: vi.fn() }));
vi.mock('./account-settings-audit.js', () => ({ changedSettingKeys: () => [] }));
vi.mock('./security/login-guard.js', () => ({ recordAuthEvent: dbMocks.recordAuthEvent }));
vi.mock('./email/mailbox-claim.js', () => ({ claimMailbox: vi.fn(async () => ({ address: 'x@avateam.ru' })) }));

import { createUser, createUserWithHash, resetPassword, updateUser } from './users.js';
import { patchOwnProfile } from './user-profile.js';

const userRow = (id: number, email: string | null) => ({
  id, login: `user${id}`, name: 'Имя', surname: 'Фамилия', email,
  role: 'member', kind: 'staff', isStaff: true, status: 'active',
  mailbox: null, sections: null, description: '', phone: '', jobTitle: '', department: '',
  agentOwnerId: null, agentOwnerName: null, agentHost: '', agentModel: '',
});

describe('уникальность e-mail/логина в админке и профиле (#650)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('createUserWithHash отклоняет занятый e-mail без учёта регистра с 409 и ставит advisory lock', async () => {
    dbMocks.poolQuery.mockResolvedValueOnce({ rows: [] }); // account-scoped login dup check
    dbMocks.txQuery.mockResolvedValue({ rows: [] });
    dbMocks.bypassQuery
      .mockResolvedValueOnce({ rows: [{ taken: false }] }) // login 'qa-test-b'
      .mockResolvedValueOnce({ rows: [{ taken: true }] }); // email 'qa-test-shared@example.com'

    await expect(createUserWithHash({
      login: 'qa-test-b',
      passwordHash: 'hash',
      name: 'User B',
      email: ' QA-TEST-SHARED@EXAMPLE.COM ',
      createMailbox: false,
    })).rejects.toMatchObject({
      status: 409,
      message: 'Этот e-mail уже используется для входа. Укажите другой адрес',
    });

    // Блокировки берутся в детерминированном отсортированном порядке до INSERT.
    expect(dbMocks.txQuery).toHaveBeenNthCalledWith(
      1,
      'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
      ['user-profile-email:qa-test-b'],
    );
    expect(dbMocks.txQuery).toHaveBeenNthCalledWith(
      2,
      'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
      ['user-profile-email:qa-test-shared@example.com'],
    );
    expect(dbMocks.txQuery.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO users'))).toBe(false);
  });

  it('createUserWithHash отклоняет логин, совпадающий с чужим e-mail, с 409', async () => {
    dbMocks.poolQuery.mockResolvedValueOnce({ rows: [] });
    dbMocks.txQuery.mockResolvedValue({ rows: [] });
    dbMocks.bypassQuery.mockResolvedValueOnce({ rows: [{ taken: true }] });

    await expect(createUserWithHash({
      login: 'alice@example.com',
      passwordHash: 'hash',
      name: 'Fake',
      createMailbox: false,
    })).rejects.toMatchObject({
      status: 409,
      message: 'Этот логин уже используется для входа. Укажите другой логин',
    });
  });

  it('createUserWithHash разрешает совпадение собственного login и email и нормализует email к lower()', async () => {
    dbMocks.poolQuery
      .mockResolvedValueOnce({ rows: [] }) // login dup check
      .mockResolvedValueOnce({ rows: [userRow(15, 'same@example.com')] }); // fetchUser
    dbMocks.txQuery
      .mockResolvedValueOnce({ rows: [] }) // single advisory lock
      .mockResolvedValueOnce({ rows: [{ id: 15 }] }); // INSERT INTO users
    dbMocks.bypassQuery.mockResolvedValueOnce({ rows: [{ taken: false }] });

    const created = await createUserWithHash({
      login: 'same@example.com',
      passwordHash: 'hash',
      name: 'Same',
      email: 'SAME@EXAMPLE.COM',
      createMailbox: false,
    });

    expect(created.email).toBe('same@example.com');
    // Ровно один lock и одна глобальная проверка (дедупликация login === email).
    expect(dbMocks.bypassQuery).toHaveBeenCalledTimes(1);
    const insertCall = dbMocks.txQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO users'));
    expect(insertCall?.[1]?.[2]).toBe('same@example.com');
  });

  it('updateUser отклоняет занятый e-mail с 409 (без учёта регистра), но позволяет сохранить прежний адрес или очистить его', async () => {
    // 1. Попытка назначить чужой e-mail → 409 до UPDATE.
    dbMocks.poolQuery.mockResolvedValueOnce({ rows: [{ id: 8, role: 'member', kind: 'staff', email: 'old@example.com' }] });
    dbMocks.txQuery
      .mockResolvedValueOnce({ rows: [{ role: 'member', kind: 'staff', status: 'active', sections: null, email: 'old@example.com', login: 'user8' }] })
      .mockResolvedValueOnce({ rows: [] }); // advisory lock
    dbMocks.bypassQuery.mockResolvedValueOnce({ rows: [{ taken: true }] });

    await expect(updateUser(8, { email: ' SHARED@EXAMPLE.COM ' }, 'admin')).rejects.toMatchObject({
      status: 409,
      message: 'Этот e-mail уже используется для входа. Укажите другой адрес',
    });
    expect(dbMocks.bypassQuery).toHaveBeenCalledWith(
      expect.stringContaining('AND NOT (account_id=$2 AND id=$3)'),
      ['shared@example.com', 1, 8],
    );
    expect(dbMocks.txQuery.mock.calls.some(([sql]) => String(sql).includes('UPDATE users'))).toBe(false);

    // 2. Тот же e-mail в другом регистре не запускает блокировку/конфликт (безопасно для правки других полей).
    vi.clearAllMocks();
    dbMocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ id: 8, role: 'member', kind: 'staff', email: 'old@example.com' }] })
      .mockResolvedValueOnce({ rows: [userRow(8, 'old@example.com')] });
    dbMocks.txQuery
      .mockResolvedValueOnce({ rows: [{ role: 'member', kind: 'staff', status: 'active', sections: null, email: 'old@example.com', login: 'user8' }] })
      .mockResolvedValueOnce({ rows: [{ role: 'member', kind: 'staff', status: 'active', sections: null }] });

    const unchanged = await updateUser(8, { email: 'OLD@EXAMPLE.COM' }, 'admin');
    expect(unchanged.email).toBe('old@example.com');
    expect(dbMocks.bypassQuery).not.toHaveBeenCalled();
    expect(dbMocks.txQuery.mock.calls.some(([sql]) => String(sql).includes('DELETE FROM sessions'))).toBe(false);
    expect(dbMocks.recordAuthEvent).not.toHaveBeenCalled();

    // 3. Очистка e-mail (null / '') проходит без глобальной проверки.
    vi.clearAllMocks();
    dbMocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ id: 8, role: 'member', kind: 'staff', email: 'old@example.com' }] })
      .mockResolvedValueOnce({ rows: [userRow(8, null)] });
    dbMocks.txQuery
      .mockResolvedValueOnce({ rows: [{ role: 'member', kind: 'staff', status: 'active', sections: null, email: 'old@example.com', login: 'user8' }] })
      .mockResolvedValueOnce({ rows: [{ role: 'member', kind: 'staff', status: 'active', sections: null }] });

    const cleared = await updateUser(8, { email: '' }, 'admin');
    expect(cleared.email).toBeNull();
    expect(dbMocks.bypassQuery).not.toHaveBeenCalled();
  });

  it('updateUser вычисляет emailChanged по FOR UPDATE (защита от TOCTOU), отзывает сессии и пишет email_changed', async () => {
    // Пре-tx снимок current.email === 'target@example.com', но под FOR UPDATE выясняется,
    // что параллельный запрос уже изменил email на 'concurrent@example.com'.
    dbMocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ id: 8, role: 'member', kind: 'staff', email: 'target@example.com' }] })
      .mockResolvedValueOnce({ rows: [userRow(8, 'target@example.com')] });
    dbMocks.txQuery
      .mockResolvedValueOnce({ rows: [{ role: 'member', kind: 'staff', status: 'active', sections: null, email: 'concurrent@example.com', login: 'user8' }] })
      .mockResolvedValueOnce({ rows: [] }) // pg_advisory_xact_lock
      .mockResolvedValueOnce({ rows: [{ role: 'member', kind: 'staff', status: 'active', sections: null }] }) // UPDATE users
      .mockResolvedValueOnce({ rows: [], rowCount: 3 }); // DELETE FROM sessions
    dbMocks.bypassQuery.mockResolvedValueOnce({ rows: [{ taken: false }] });

    const updated = await updateUser(
      8,
      { email: 'TARGET@EXAMPLE.COM' },
      'admin',
      { login: 'admin1', ip: '10.0.0.1', userAgent: 'UA' },
    );

    expect(updated.email).toBe('target@example.com');
    // Запрос FOR UPDATE обязан читать email и login.
    expect(String(dbMocks.txQuery.mock.calls[0]?.[0])).toMatch(/SELECT.*email.*FOR UPDATE/s);
    // Advisory lock и проверка глобальной уникальности сработали несмотря на устаревший pre-tx current.email.
    expect(dbMocks.txQuery).toHaveBeenNthCalledWith(
      2,
      'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
      ['user-profile-email:target@example.com'],
    );
    expect(dbMocks.bypassQuery).toHaveBeenCalledTimes(1);
    // Сессии отозваны внутри транзакции.
    expect(dbMocks.txQuery).toHaveBeenCalledWith(
      'DELETE FROM sessions WHERE account_id = $1 AND user_id = $2',
      [1, 8],
    );
    // Событие email_changed записано в журнал безопасности с замаскированными адресами.
    expect(dbMocks.recordAuthEvent).toHaveBeenCalledWith(
      'email_changed',
      expect.objectContaining({
        login: 'user8',
        ip: '10.0.0.1',
        accountId: 1,
        userAgent: 'UA',
        details: expect.objectContaining({
          userId: 8,
          from: 'co***@example.com',
          to: 'ta***@example.com',
          revokedSessions: 3,
          by: 'admin1',
        }),
      }),
    );
  });

  it('updateUser перепроверяет роль, kind+role и ownerCount по FOR UPDATE внутри транзакции (TOCTOU)', async () => {
    // 1. Пользователя повысили до owner между pre-check и FOR UPDATE → админ получает 403.
    dbMocks.poolQuery.mockResolvedValueOnce({ rows: [{ id: 8, role: 'member', kind: 'staff', email: null }] });
    dbMocks.txQuery.mockResolvedValueOnce({
      rows: [{ role: 'owner', kind: 'staff', status: 'active', sections: null, email: null, login: 'user8' }],
    });
    await expect(updateUser(8, { name: 'Новый' }, 'admin')).rejects.toMatchObject({ status: 403 });
    expect(dbMocks.txQuery.mock.calls.some(([sql]) => String(sql).includes('UPDATE users'))).toBe(false);

    // 2. Пользователю успели выдать роль admin, а патч переводит его в client → 400.
    vi.clearAllMocks();
    dbMocks.poolQuery.mockResolvedValueOnce({ rows: [{ id: 8, role: 'member', kind: 'staff', email: null }] });
    dbMocks.txQuery.mockResolvedValueOnce({
      rows: [{ role: 'admin', kind: 'staff', status: 'active', sections: null, email: null, login: 'user8' }],
    });
    await expect(updateUser(8, { kind: 'client' }, 'owner')).rejects.toMatchObject({ status: 400 });
    expect(dbMocks.txQuery.mock.calls.some(([sql]) => String(sql).includes('UPDATE users'))).toBe(false);

    // 3. Другой owner был понижен между pre-check (ownerCount=2) и FOR UPDATE (ownerCount=1) → 400.
    vi.clearAllMocks();
    dbMocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ id: 8, role: 'owner', kind: 'staff', email: null }] })
      .mockResolvedValueOnce({ rows: [{ n: 2 }] }); // pre-check ownerCount
    dbMocks.txQuery
      .mockResolvedValueOnce({ rows: [{ role: 'owner', kind: 'staff', status: 'active', sections: null, email: null, login: 'user8' }] })
      .mockResolvedValueOnce({ rows: [{ n: 1 }] }); // in-tx ownerCount(acc, db)
    await expect(updateUser(8, { role: 'admin' }, 'owner')).rejects.toMatchObject({ status: 400 });
    expect(dbMocks.txQuery.mock.calls.some(([sql]) => String(sql).includes('UPDATE users'))).toBe(false);
  });

  it('createUser, updateUser и resetPassword отклоняют пароль длиннее 256 символов до scrypt', async () => {
    const huge = 'x'.repeat(257);
    await expect(createUser({ login: 'u', password: huge, name: 'N' })).rejects.toMatchObject({ status: 400 });
    await expect(resetPassword(8, huge)).rejects.toMatchObject({ status: 400 });
    dbMocks.poolQuery.mockResolvedValueOnce({ rows: [{ id: 8, role: 'member', kind: 'staff', email: null }] });
    await expect(updateUser(8, { password: huge }, 'admin')).rejects.toMatchObject({ status: 400 });
  });

  it('updateUser и patchOwnProfile переводят PostgreSQL 23505 на users.email в 409', async () => {
    dbMocks.poolQuery.mockResolvedValueOnce({ rows: [{ id: 8, role: 'member', kind: 'staff', email: null }] });
    dbMocks.txQuery
      .mockResolvedValueOnce({ rows: [{ role: 'member', kind: 'staff', status: 'active', sections: null, email: null, login: 'user8' }] })
      .mockResolvedValueOnce({ rows: [] }) // lock
      .mockRejectedValueOnce(Object.assign(new Error('dup'), { code: '23505', constraint: 'uq_users_type_user_lower_email' }));
    dbMocks.bypassQuery.mockResolvedValueOnce({ rows: [{ taken: false }] });

    await expect(updateUser(8, { email: 'race@example.com' }, 'admin')).rejects.toMatchObject({ status: 409 });

    const pwd = 'valid-password-10';
    const hash = await hashPassword(pwd);
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{ name: 'A', surname: 'B', email: null, login: 'u8', password_hash: hash }] })
      .mockResolvedValueOnce({ rows: [] }) // lock
      .mockRejectedValueOnce(Object.assign(new Error('dup'), { code: '23505' }));
    const identity = { query: vi.fn().mockResolvedValueOnce({ rows: [{ taken: false }] }) } as unknown as Db;

    await expect(
      patchOwnProfile({ accountId: 1, userId: 8, login: 'u8' }, { email: 'race@example.com', currentPassword: pwd }, { query } as unknown as Db, identity)
    ).rejects.toMatchObject({ status: 409 });
  });

  it('auth/routes.ts отдаёт приоритет точному совпадению login и активной учётной записи при входе (#650)', () => {
    const src = readFileSync(new URL('./auth/routes.ts', import.meta.url), 'utf8');
    expect(src).toContain("ORDER BY (lower(u.login) = lower($1)) DESC, (u.status = 'active') DESC, u.id LIMIT 1");
  });
});
