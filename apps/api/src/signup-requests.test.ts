import { afterEach, expect, it, vi } from 'vitest';
import { createSignupRequest } from './signup-requests.js';

const query = vi.hoisted(() => vi.fn());
vi.mock('./db.js', () => ({ bypassQuery: query }));
vi.mock('./users.js', () => ({}));
vi.mock('./notifications.js', () => ({}));
vi.mock('./auth/password.js', () => ({ hashPassword: async () => 'digest' }));
vi.mock('./metamodel.js', () => ({ accountId: () => { throw new Error('В форме до входа нет текущего аккаунта'); } }));

const input = { name: 'Тест', login: 'test123', password: 'unit-test-10' };
afterEach(() => {
  vi.unstubAllEnvs();
  query.mockReset();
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
