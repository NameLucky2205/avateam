import { afterEach, expect, it, vi } from 'vitest';
import { approveSignupRequest, createSignupRequest, rejectSignupRequest } from './signup-requests.js';

const query = vi.hoisted(() => vi.fn());
const poolQuery = vi.hoisted(() => vi.fn());
const txQuery = vi.hoisted(() => vi.fn());
const createUserWithHash = vi.hoisted(() => vi.fn());
vi.mock('./db.js', () => ({
  bypassQuery: query,
  pool: { query: poolQuery },
  tx: async <T>(fn: (c: { query: typeof txQuery }) => Promise<T>): Promise<T> => fn({ query: txQuery }),
}));
vi.mock('./users.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./users.js')>();
  return { assertMayCreateWithRole: actual.assertMayCreateWithRole, createUserWithHash };
});
vi.mock('./notifications.js', () => ({}));
vi.mock('./auth/password.js', () => ({ hashPassword: async () => 'digest' }));
vi.mock('./metamodel.js', () => ({ accountId: async () => 1 }));

const input = { name: 'Тест', login: 'test123', password: 'unit-test-10' };
afterEach(() => {
  vi.unstubAllEnvs();
  query.mockReset();
  poolQuery.mockReset();
  txQuery.mockReset();
  createUserWithHash.mockReset();
});

it('направляет заявку в единственную организацию вне сессии даже при id, отличном от 1', async () => {
  vi.stubEnv('SIGNUP_ACCOUNT_ID', '');
  query.mockResolvedValueOnce({ rowCount: 0 }).mockResolvedValueOnce({ rows: [{ id: '18' }] })
    .mockResolvedValueOnce({ rowCount: 1 }).mockResolvedValueOnce({ rows: [] });
  await createSignupRequest(input);
  expect(query).toHaveBeenNthCalledWith(2, expect.stringContaining('LIMIT 2'));
  expect(query).toHaveBeenNthCalledWith(3, expect.stringContaining('INSERT INTO signup_requests'),
    [18, 'test123', 'digest', 'Тест', '', null, null]);
});

it('при настроенном получателе проверяет его существование, без выбора по полям формы', async () => {
  vi.stubEnv('SIGNUP_ACCOUNT_ID', '56');
  query.mockResolvedValueOnce({ rowCount: 0 }).mockResolvedValueOnce({ rows: [{ id: 56 }] })
    .mockResolvedValueOnce({ rowCount: 1 }).mockResolvedValueOnce({ rows: [] });
  await createSignupRequest(input);
  expect(query).toHaveBeenNthCalledWith(2, expect.stringContaining('WHERE id=$1'), ['56']);
  expect(query).toHaveBeenNthCalledWith(3, expect.stringContaining('INSERT INTO signup_requests'),
    [56, 'test123', 'digest', 'Тест', '', null, null]);
});

it.each([
  { configured: '', ids: [] }, { configured: '', ids: [7, 9] },
  { configured: '8', ids: [] }, { configured: '-1', ids: [1] }, { configured: 'abc', ids: [2] },
])('не записывает заявку при неоднозначном получателе $configured и $ids', async ({ configured, ids }) => {
  vi.stubEnv('SIGNUP_ACCOUNT_ID', configured);
  query.mockResolvedValueOnce({ rowCount: 0 }).mockResolvedValueOnce({ rows: ids.map(id => ({ id })) });
  await expect(createSignupRequest(input)).rejects.toMatchObject({ status: 503 });
  expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO'))).toBe(false);
});

it('не позволяет admin одобрить заявку с ролью owner (#649)', async () => {
  await expect(
    approveSignupRequest(12, { role: 'owner', kind: 'staff' }, 2, 'admin')
  ).rejects.toMatchObject({ status: 403 });
  expect(txQuery).not.toHaveBeenCalled();
  expect(createUserWithHash).not.toHaveBeenCalled();
});

it('позволяет owner одобрить заявку с ролью owner в одной транзакции с FOR UPDATE и status = pending (#649, #651)', async () => {
  txQuery
    .mockResolvedValueOnce({
      rows: [{ id: 12, login: 'new-owner', password_hash: 'hash', name: 'Новый', surname: 'Владелец', email: null, status: 'pending' }],
    })
    .mockResolvedValueOnce({ rows: [{ id: 12 }], rowCount: 1 });
  createUserWithHash.mockResolvedValueOnce({ id: 99, login: 'new-owner', role: 'owner' });

  await expect(approveSignupRequest(12, { role: 'owner', kind: 'staff' }, 1, 'owner')).resolves.toMatchObject({ id: 99, role: 'owner' });
  expect(String(txQuery.mock.calls[0]?.[0])).toContain('FOR UPDATE');
  expect(createUserWithHash).toHaveBeenCalledWith(
    expect.objectContaining({ login: 'new-owner', role: 'owner', kind: 'staff' }),
    expect.objectContaining({ client: expect.objectContaining({ query: txQuery }) }),
  );
  expect(String(txQuery.mock.calls[1]?.[0])).toContain("AND status = 'pending'");
});

it('при гонке approve/reject отклоняет второй запрос с 409 и не оставляет пользователя без одобрения (#651)', async () => {
  // Сценарий 1: строка уже переведена в rejected до захвата FOR UPDATE.
  txQuery.mockResolvedValueOnce({
    rows: [{ id: 12, login: 'race', password_hash: 'h', name: 'A', surname: '', email: null, status: 'rejected' }],
  });
  await expect(approveSignupRequest(12, { role: 'member', kind: 'staff' }, 1, 'admin')).rejects.toMatchObject({
    status: 409,
    message: 'Заявка уже рассмотрена',
  });
  expect(createUserWithHash).not.toHaveBeenCalled();

  // Сценарий 2: условный UPDATE вернул 0 строк (защита AND status = 'pending') → 409 (откат tx).
  txQuery
    .mockResolvedValueOnce({
      rows: [{ id: 12, login: 'race', password_hash: 'h', name: 'A', surname: '', email: null, status: 'pending' }],
    })
    .mockResolvedValueOnce({ rows: [], rowCount: 0 });
  createUserWithHash.mockResolvedValueOnce({ id: 100, login: 'race', role: 'member' });
  await expect(approveSignupRequest(12, { role: 'member', kind: 'staff' }, 1, 'admin')).rejects.toMatchObject({
    status: 409,
    message: 'Заявка уже рассмотрена',
  });

  // Сценарий 3: rejectSignupRequest использует FOR UPDATE и AND status = 'pending'; уже одобренная → 409.
  txQuery.mockResolvedValueOnce({
    rows: [{ id: 12, login: 'race', password_hash: 'h', name: 'A', surname: '', email: null, status: 'approved' }],
  });
  await expect(rejectSignupRequest(12, 'поздно', 2)).rejects.toMatchObject({
    status: 409,
    message: 'Заявка уже рассмотрена',
  });

  // Сценарий 4: rejectSignupRequest при 0 строках в UPDATE → 409.
  txQuery
    .mockResolvedValueOnce({
      rows: [{ id: 12, login: 'race', password_hash: 'h', name: 'A', surname: '', email: null, status: 'pending' }],
    })
    .mockResolvedValueOnce({ rows: [], rowCount: 0 });
  await expect(rejectSignupRequest(12, 'причина', 2)).rejects.toMatchObject({
    status: 409,
    message: 'Заявка уже рассмотрена',
  });
  expect(String(txQuery.mock.calls.at(-2)?.[0])).toContain('FOR UPDATE');
  expect(String(txQuery.mock.calls.at(-1)?.[0])).toContain("AND status = 'pending'");
});

it('createSignupRequest отклоняет поля длиннее лимитов (L2: защита от DoS на scrypt и БД)', async () => {
  await expect(createSignupRequest({ ...input, password: 'a'.repeat(257) })).rejects.toMatchObject({ status: 400 });
  await expect(createSignupRequest({ ...input, login: 'a'.repeat(121) })).rejects.toMatchObject({ status: 400 });
  await expect(createSignupRequest({ ...input, name: 'a'.repeat(121) })).rejects.toMatchObject({ status: 400 });
  await expect(createSignupRequest({ ...input, email: `${'a'.repeat(250)}@x.ru` })).rejects.toMatchObject({ status: 400 });
  await expect(createSignupRequest({ ...input, comment: 'a'.repeat(1001) })).rejects.toMatchObject({ status: 400 });
  expect(query).not.toHaveBeenCalled();
});
