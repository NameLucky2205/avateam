// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const { storage } = vi.hoisted(() => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, String(value)); },
    removeItem: (key: string) => { values.delete(key); },
    clear: () => values.clear(),
  };
  // Node с включённым Web Storage может предоставить пустую заглушку вместо
  // браузерного localStorage. Для проверки сессии задаём хранилище явно.
  vi.stubGlobal('localStorage', storage);
  return { storage };
});
vi.mock('./api', () => ({ api: { signupRequest: vi.fn() } }));
vi.mock('./browser-timezone', () => ({ browserTimeZone: () => 'UTC' }));
vi.mock('./profile/user-avatar-state', () => ({ rememberUserAvatar: vi.fn(), resetUserAvatars: vi.fn() }));
import { applyAvatarChange, applyOwnProfileChange, clearAuth, currentUser, login, refreshMe, token, type AuthUser } from './auth';
import type { OwnProfile } from './profile/user-profile-api';
import { rememberUserAvatar, resetUserAvatars } from './profile/user-avatar-state';

const fetchMock = vi.fn<typeof fetch>();
const original: AuthUser = { id: 1, login: 'anna', name: 'Анна', role: 'member', avatarUrl: '/api/users/1/avatar?old', avatarVersion: 1 };
const photo = { userId: 1, avatarUrl: '/api/users/1/avatar?new', avatarVersion: 2 };
const profile: OwnProfile = {
  id: 1, login: 'anna', name: 'Мария', surname: 'Иванова', email: null, description: '',
  phone: '', jobTitle: '', department: '', avatarDisplaySize: 'large', avatarUrl: null, avatarVersion: 1,
};
function response(data: unknown): Response { return { ok: true, json: async () => data } as Response; }
function savedUser(): AuthUser { return JSON.parse(localStorage.getItem('avateam.user')!) as AuthUser; }
beforeEach(() => {
  vi.stubGlobal('localStorage', storage); storage.clear();
  clearAuth(); vi.clearAllMocks(); fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock);
  currentUser.value = { ...original }; token.value = 'session-one';
  localStorage.setItem('avateam.token', 'session-one');
  localStorage.setItem('avateam.user', JSON.stringify(original));
});

describe('имя после сохранения собственного профиля', () => {
  it('обновляет отображаемое имя и хранилище, сохраняя роль и настройки доступа', () => {
    expect(applyOwnProfileChange({ ...profile, role: 'owner' } as OwnProfile, 'session-one')).toBe(true);
    expect(currentUser.value?.name).toBe('Мария Иванова');
    expect(currentUser.value?.role).toBe('member');
    expect(currentUser.value?.avatarDisplaySize).toBe('large');
    expect(savedUser()).toEqual(currentUser.value);
  });

  it('поздняя перечитка не возвращает прежнее имя, но получает свежие права с сервера', async () => {
    let resolve!: (value: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const pending = refreshMe();
    applyOwnProfileChange(profile, 'session-one');
    resolve(response({ ...original, role: 'admin', sections: ['dev'] })); await pending;
    expect(currentUser.value?.name).toBe('Мария Иванова');
    expect(currentUser.value?.role).toBe('admin');
    expect(currentUser.value?.sections).toEqual(['dev']);
    expect(currentUser.value?.avatarDisplaySize).toBe('large');
    expect(savedUser()).toEqual(currentUser.value);
  });

  it('ответ другой учётной записи или прежней сессии не подменяет имя', () => {
    expect(applyOwnProfileChange({ ...profile, id: 2 }, 'session-one')).toBe(false);
    expect(applyOwnProfileChange(profile, 'session-old')).toBe(false);
    expect(currentUser.value).toEqual(original);
    expect(rememberUserAvatar).not.toHaveBeenCalled();
  });

  it('сохранение полей со старой фотографией сохраняет её более новую версию', () => {
    applyAvatarChange({ ...photo, avatarVersion: 5 });
    applyOwnProfileChange(profile, 'session-one');
    expect(currentUser.value?.name).toBe('Мария Иванова');
    expect(currentUser.value?.avatarVersion).toBe(5);
    expect(currentUser.value?.avatarUrl).toBe(photo.avatarUrl);
    expect(savedUser()).toEqual(currentUser.value);
  });
});
afterEach(() => { clearAuth(); vi.unstubAllGlobals(); });

describe('фото текущего пользователя и сессия', () => {
  it('сохранение своего фото сразу обновляет меню, сохранённый профиль и общий список аватаров', () => {
    applyAvatarChange(photo);
    expect(currentUser.value).toEqual({ ...original, avatarUrl: photo.avatarUrl, avatarVersion: 2 });
    expect(savedUser()).toEqual(currentUser.value);
    expect(rememberUserAvatar).toHaveBeenCalledWith(photo);
  });

  it('изменение фото другого пользователя не подменяет собственный профиль', () => {
    const other = { userId: 2, avatarUrl: '/api/users/2/avatar', avatarVersion: 3 };
    applyAvatarChange(other);
    expect(rememberUserAvatar).toHaveBeenCalledWith(other);
    expect(currentUser.value).toEqual(original);
    expect(savedUser()).toEqual(original);
  });

  it('запоздавшее изменение с меньшей версией не возвращает старое фото в профиль', () => {
    applyAvatarChange({ ...photo, avatarVersion: 5 });
    applyAvatarChange({ userId: 1, avatarUrl: null, avatarVersion: 4 });
    expect(currentUser.value?.avatarVersion).toBe(5);
    expect(currentUser.value?.avatarUrl).toBe(photo.avatarUrl);
    expect(savedUser().avatarVersion).toBe(5);
  });

  it('перечитка профиля, начатая до смены фото, сохраняет новое фото и обновляет остальные данные', async () => {
    let resolve!: (value: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const pending = refreshMe();
    applyAvatarChange(photo);
    resolve(response({ ...original, name: 'Анна Петрова' })); await pending;
    expect(currentUser.value?.name).toBe('Анна Петрова');
    expect(currentUser.value?.avatarVersion).toBe(2);
    expect(currentUser.value?.avatarUrl).toBe(photo.avatarUrl);
    expect(savedUser()).toEqual(currentUser.value);
    expect(rememberUserAvatar).toHaveBeenLastCalledWith(photo);
  });

  it('выход очищает профиль, токен и общий кэш аватаров', () => {
    clearAuth();
    expect(resetUserAvatars).toHaveBeenCalledTimes(1);
    expect(currentUser.value).toBeNull(); expect(token.value).toBeNull();
    expect(localStorage.getItem('avateam.user')).toBeNull();
    expect(localStorage.getItem('avateam.token')).toBeNull();
  });

  it('поздняя перечитка прежней сессии не возвращает её аватар после входа другим пользователем', async () => {
    let resolve!: (value: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const pending = refreshMe();
    const other: AuthUser = { id: 2, login: 'oleg', name: 'Олег', role: 'member', avatarUrl: '/api/users/2/avatar', avatarVersion: 8 };
    fetchMock.mockResolvedValueOnce(response({ token: 'session-two', user: other }));
    await login('oleg', 'password');
    expect(resetUserAvatars).toHaveBeenCalledTimes(1);
    resolve(response(original)); await pending;
    expect(token.value).toBe('session-two'); expect(currentUser.value).toEqual(other);
    expect(savedUser()).toEqual(other);
    expect(rememberUserAvatar).toHaveBeenLastCalledWith({ userId: 2, avatarUrl: other.avatarUrl, avatarVersion: 8 });
  });
});
