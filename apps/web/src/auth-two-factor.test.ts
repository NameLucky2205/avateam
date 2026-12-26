// @vitest-environment happy-dom
import { afterAll, afterEach, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
});
import { clearAuth, currentUser, login, token } from './auth';

afterEach(() => { clearAuth(); });
afterAll(() => vi.unstubAllGlobals());
it('требование второго фактора не сохраняет неполную сессию', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ requiresTwoFactor: true }))));
  expect(await login('person', 'password')).toBe(false);
  expect(token.value).toBeNull();
  expect(currentUser.value).toBeNull();
  expect(localStorage.getItem('avateam.token')).toBeNull();
});
it('сохраняет сессию только после успешного кода и отправляет код в теле', async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ token: 'test-session', user: { id: 10, login: 'person', name: 'Person', role: 'member' } })));
  vi.stubGlobal('fetch', fetchMock);
  expect(await login('person', 'password', '123456')).toBe(true);
  expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ login: 'person', password: 'password', code: '123456' });
  expect(token.value).toBe('test-session');
});
