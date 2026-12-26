// @vitest-environment happy-dom
import { afterAll, afterEach, expect, it, vi } from 'vitest';

const { owner } = vi.hoisted(() => {
  const owner = { id: 1, name: 'Владелец', login: 'admin', role: 'owner', canFinance: true };
  const values = new Map([
    ['avateam.token', 'old'],
    ['avateam.user', JSON.stringify(owner)],
  ]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  return { owner };
});

vi.mock('./api', () => ({ api: {} }));
vi.mock('./profile/user-avatar-state', () => ({ rememberUserAvatar: vi.fn(), resetUserAvatars: vi.fn() }));
import { clearAuth, currentUser, login, refreshMe, sectionOpen, token } from './auth';

const fetchMock = vi.fn<typeof fetch>();
vi.stubGlobal('fetch', fetchMock);
const response = (data: unknown) => new Response(JSON.stringify(data));
const initialAccess = sectionOpen('finance');
afterEach(() => { clearAuth(); fetchMock.mockReset(); });
afterAll(() => vi.unstubAllGlobals());

it('не принимает сохранённый доступ из старого профиля до подтверждения сервера', () => {
  expect(initialAccess).toBe(false);
});

it('даёт доступ по ответу текущей сессии и закрывает при потере подтверждения', async () => {
  token.value = 'active';
  currentUser.value = { ...owner, role: 'owner', canFinance: undefined };
  expect(sectionOpen('finance')).toBe(false);
  fetchMock.mockResolvedValueOnce(response(owner));
  await refreshMe();
  expect(sectionOpen('finance')).toBe(true);
  expect(JSON.parse(localStorage.getItem('avateam.user')!)).not.toHaveProperty('canFinance');
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }));
  await refreshMe();
  expect(sectionOpen('finance')).toBe(false);
  expect(sectionOpen('mail')).toBe(true);
});

it('учитывает персональное решение и обычную видимость разделов после входа', async () => {
  for (const [user, allowed] of [
    [{ ...owner, sections: ['mail'] }, false],
    [{ ...owner, sections: ['finance'], canFinance: false }, false],
    [{ ...owner, canFinance: 'true' }, false],
    [{ ...owner, sections: ['finance'] }, true],
  ] as const) {
    fetchMock.mockResolvedValueOnce(response({ token: 'test', user }));
    await login('admin', 'test');
    expect(sectionOpen('finance')).toBe(allowed);
    clearAuth();
    expect(sectionOpen('finance')).toBe(false);
  }
});

it('не переносит запоздавшее разрешение на нового пользователя', async () => {
  token.value = 'first';
  let answer!: (result: Response) => void;
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { answer = resolve; }));
  const pending = refreshMe();
  fetchMock.mockResolvedValueOnce(response({ token: 'second', user: { ...owner, id: 2, login: 'second', canFinance: false } }));
  await login('second', 'test');
  answer(response(owner));
  await pending;
  expect(sectionOpen('finance')).toBe(false);
});
