// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => {
  const data = new Map<string, string>();
  const s = {
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, String(v)); },
    removeItem: (k: string) => { data.delete(k); },
    clear: () => { data.clear(); },
  };
  vi.stubGlobal('localStorage', s);
  return s;
});

vi.mock('./api', () => ({ api: { signupRequest: vi.fn() } }));
vi.mock('./browser-timezone', () => ({ browserTimeZone: () => 'UTC' }));
vi.mock('./profile/user-avatar-state', () => ({ rememberUserAvatar: vi.fn(), resetUserAvatars: vi.fn() }));

import {
  LEGACY_RECENT_STORAGE_KEY,
  addRecent,
  addRecentWiki,
  clearRecent,
  recent,
  recentStorageKey,
  removeRecent,
  setRecentScope,
} from './recent';
import { clearAuth, currentUser, login, logout, refreshMe, token } from './auth';

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  vi.stubGlobal('localStorage', storage);
  storage.clear();
  clearAuth();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  clearAuth();
  storage.clear();
  vi.unstubAllGlobals();
});

describe('recent.ts — изоляция по (accountId, userId) и очистка при выходе (#508)', () => {
  it('не читает и не пишет общий ключ avateam.recent и игнорирует добавление без активной сессии', () => {
    storage.setItem(
      LEGACY_RECENT_STORAGE_KEY,
      JSON.stringify([{ id: 1, title: 'Секретная сделка', typeKey: 'deal', at: Date.now() }]),
    );

    addRecent({ id: 2, title: 'До входа', typeKey: 'task' });
    expect(recent.value).toEqual([]);

    setRecentScope({ accountId: 1, userId: 10 });
    expect(recent.value).toEqual([]);
    expect(storage.getItem(LEGACY_RECENT_STORAGE_KEY)).toBeNull();
  });

  it('разделяет списки недавних строго по паре (accountId, userId)', () => {
    const keyA = recentStorageKey({ accountId: 1, userId: 10 })!;
    const keyB = recentStorageKey({ accountId: 1, userId: 20 })!;
    const keyAcc2 = recentStorageKey({ accountId: 2, userId: 10 })!;
    expect(keyA).toBe('avateam.recent:1:10');
    expect(keyB).toBe('avateam.recent:1:20');
    expect(keyAcc2).toBe('avateam.recent:2:10');

    setRecentScope({ accountId: 1, userId: 10 });
    addRecent({ id: 101, title: 'Конфиденциальный договор', typeKey: 'contract', typeName: 'Договор' });
    addRecentWiki({ id: 55, title: 'Финансовый регламент', kind: 'page' });
    expect(recent.value.map((r) => r.id)).toEqual([55, 101]);
    expect(storage.getItem(keyA)).not.toBeNull();
    expect(storage.getItem(LEGACY_RECENT_STORAGE_KEY)).toBeNull();

    // Другой пользователь в том же аккаунте не видит чужие недавние
    setRecentScope({ accountId: 1, userId: 20 });
    expect(recent.value).toEqual([]);
    addRecent({ id: 202, title: 'Задача B', typeKey: 'task' });
    expect(recent.value.map((r) => r.id)).toEqual([202]);

    // Пользователь с тем же id в другом аккаунте полностью изолирован
    setRecentScope({ accountId: 2, userId: 10 });
    expect(recent.value).toEqual([]);

    // Возврат к первому пользователю возвращает только его записи
    setRecentScope({ accountId: 1, userId: 10 });
    expect(recent.value.map((r) => r.id)).toEqual([55, 101]);

    // Удаление записи затрагивает только активную область
    removeRecent(101);
    expect(recent.value.map((r) => r.id)).toEqual([55]);
    setRecentScope({ accountId: 1, userId: 20 });
    expect(recent.value.map((r) => r.id)).toEqual([202]);
  });

  it('очищает память и localStorage при clearAuth() и logout(), не оставляя утечки следующему пользователю', async () => {
    const admin = { id: 1, accountId: 3, login: 'admin', name: 'Админ', role: 'admin' as const, canFinance: true };
    const member = { id: 2, accountId: 3, login: 'member', name: 'Сотрудник', role: 'member' as const, canFinance: false };

    fetchMock.mockResolvedValueOnce(jsonResponse({ token: 'tok-admin', user: admin }));
    await login('admin', 'secret');
    addRecent({ id: 700, title: 'Закрытая сделка на 10М', typeKey: 'deal', typeName: 'Сделка' });
    addRecentWiki({ id: 88, title: 'Зарплатная ведомость', kind: 'page' });
    expect(recent.value).toHaveLength(2);
    expect(storage.getItem('avateam.recent:3:1')).not.toBeNull();

    // Имитируем также остаток старого общего ключа
    storage.setItem(LEGACY_RECENT_STORAGE_KEY, '[{"id":999,"title":"legacy","typeKey":"deal","at":1}]');

    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    await logout();

    expect(recent.value).toEqual([]);
    expect(storage.getItem(LEGACY_RECENT_STORAGE_KEY)).toBeNull();
    expect(storage.getItem('avateam.recent:3:1')).toBeNull();

    // После входа пользователь B не видит ничего из сессии A
    fetchMock.mockResolvedValueOnce(jsonResponse({ token: 'tok-member', user: member }));
    await login('member', 'secret');
    expect(recent.value).toEqual([]);
  });

  it('очищает данные предыдущего пользователя при прямой смене сессии/аккаунта без явного logout', async () => {
    const userA = { id: 5, accountId: 1, login: 'a', name: 'A', role: 'owner' as const, canFinance: true };
    const userSameIdOtherAccount = { id: 5, accountId: 2, login: 'a2', name: 'A2', role: 'member' as const, canFinance: false };

    fetchMock.mockResolvedValueOnce(jsonResponse({ token: 'tok-1', user: userA }));
    await login('a', 'pw');
    addRecent({ id: 11, title: 'Секрет аккаунта 1', typeKey: 'deal' });
    expect(storage.getItem('avateam.recent:1:5')).not.toBeNull();

    // Прямой вход в другой аккаунт с тем же userId
    fetchMock.mockResolvedValueOnce(jsonResponse({ token: 'tok-2', user: userSameIdOtherAccount }));
    await login('a2', 'pw');

    expect(recent.value).toEqual([]);
    expect(storage.getItem('avateam.recent:1:5')).toBeNull();

    // Повторный refreshMe с изменившимся accountId тоже сбрасывает прежнюю область
    addRecent({ id: 22, title: 'Запись аккаунта 2', typeKey: 'task' });
    fetchMock.mockResolvedValueOnce(jsonResponse({ ...userSameIdOtherAccount, accountId: 9 }));
    await refreshMe();
    expect(recent.value).toEqual([]);
    expect(storage.getItem('avateam.recent:2:5')).toBeNull();

    clearRecent();
    expect(recent.value).toEqual([]);
  });

  it('при смене пользователя/аккаунта в setSession очищает ВСЕ чужие и осиротевшие ключи avateam.recent:*', async () => {
    const userA = { id: 5, accountId: 1, login: 'a', name: 'A', role: 'owner' as const, canFinance: true };
    const userB = { id: 8, accountId: 2, login: 'b', name: 'B', role: 'member' as const, canFinance: false };

    fetchMock.mockResolvedValueOnce(jsonResponse({ token: 'tok-a', user: userA }));
    await login('a', 'pw');
    addRecent({ id: 101, title: 'Секрет A', typeKey: 'deal' });

    // Имитируем осиротевшие ключи от прошлых незавершённых сессий и устаревший общий ключ.
    storage.setItem(LEGACY_RECENT_STORAGE_KEY, JSON.stringify([{ id: 1, title: 'Legacy', typeKey: 'deal', at: 1 }]));
    storage.setItem('avateam.recent:1:99', JSON.stringify([{ id: 99, title: 'Осиротевший C', typeKey: 'deal', at: 2 }]));
    storage.setItem('avateam.recent:7:42', JSON.stringify([{ id: 42, title: 'Осиротевший D', typeKey: 'contract', at: 3 }]));
    storage.setItem('avateam.recent:2:8', JSON.stringify([{ id: 800, title: 'Своя запись B', typeKey: 'task', at: 4 }]));

    fetchMock.mockResolvedValueOnce(jsonResponse({ token: 'tok-b', user: userB }));
    await login('b', 'pw');

    expect(storage.getItem(LEGACY_RECENT_STORAGE_KEY)).toBeNull();
    expect(storage.getItem('avateam.recent:1:5')).toBeNull();
    expect(storage.getItem('avateam.recent:1:99')).toBeNull();
    expect(storage.getItem('avateam.recent:7:42')).toBeNull();
    expect(storage.getItem('avateam.recent:2:8')).not.toBeNull();
    expect(recent.value.map((r) => r.id)).toEqual([800]);
  });

  it('синхронизирует выход и смену пользователя между вкладками по событию storage и не пишет в устаревший ключ', async () => {
    const userA = { id: 10, accountId: 1, login: 'alice', name: 'Алиса', role: 'admin' as const, canFinance: true };
    const userB = { id: 20, accountId: 1, login: 'bob', name: 'Боб', role: 'member' as const, canFinance: false };

    fetchMock.mockResolvedValueOnce(jsonResponse({ token: 'tok-alice', user: userA }));
    await login('alice', 'pw');
    addRecent({ id: 501, title: 'Сделка Алисы', typeKey: 'deal' });
    expect(recent.value.map((r) => r.id)).toEqual([501]);

    // 1. Вкладка 1 вышла из аккаунта: удалила токен/пользователя и прислала storage-событие во вкладку 2.
    storage.removeItem('avateam.token');
    storage.removeItem('avateam.user');
    window.dispatchEvent(new StorageEvent('storage', { key: 'avateam.token', oldValue: 'tok-alice', newValue: null }));

    expect(token.value).toBeNull();
    expect(currentUser.value).toBeNull();
    expect(recent.value).toEqual([]);
    expect(storage.getItem('avateam.recent:1:10')).toBeNull();

    // Попытка добавить запись во вкладке 2 после выхода в другой вкладке не должна писать в старый ключ.
    addRecent({ id: 502, title: 'Утечка после выхода', typeKey: 'deal' });
    expect(recent.value).toEqual([]);
    expect(storage.getItem('avateam.recent:1:10')).toBeNull();

    // 2. Вкладка 1 вошла как Алиса, затем переключилась на Боба (у Боба уже есть своя недавняя запись).
    fetchMock.mockResolvedValueOnce(jsonResponse({ token: 'tok-alice-2', user: userA }));
    await login('alice', 'pw');
    addRecent({ id: 601, title: 'Договор Алисы', typeKey: 'contract' });
    expect(recent.value.map((r) => r.id)).toEqual([601]);

    storage.setItem('avateam.recent:1:20', JSON.stringify([{ id: 701, title: 'Задача Боба', typeKey: 'task', at: 10 }]));
    storage.setItem('avateam.user', JSON.stringify(userB));
    storage.setItem('avateam.token', 'tok-bob');
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'avateam.user',
      oldValue: JSON.stringify(userA),
      newValue: JSON.stringify(userB),
    }));

    expect(currentUser.value?.id).toBe(20);
    expect(token.value).toBe('tok-bob');
    expect(recent.value.map((r) => r.id)).toEqual([701]);
    expect(storage.getItem('avateam.recent:1:10')).toBeNull();

    // Запись во вкладке 2 теперь идёт строго в область Боба, не затрагивая ключ Алисы.
    addRecent({ id: 702, title: 'Новая задача Боба', typeKey: 'task' });
    expect(recent.value.map((r) => r.id)).toEqual([702, 701]);
    expect(storage.getItem('avateam.recent:1:10')).toBeNull();
    expect(storage.getItem('avateam.recent:1:20')).toContain('Новая задача Боба');
  });
});
