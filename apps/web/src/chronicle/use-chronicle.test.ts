// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChronicleItem, ChronicleResult, ObjectTypeLite } from '../api';
import type { ChronicleUser } from './use-chronicle';

vi.mock('../auth', async () => {
  const { ref } = await import('vue');
  return {
    token: ref<string | null>('session-a'),
    currentUser: ref<{ id: number } | null>({ id: 1 }),
  };
});

const mocks = vi.hoisted(() => ({
  chronicle: vi.fn(),
  users: vi.fn(),
  objectTypes: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    chronicle: mocks.chronicle,
    users: mocks.users,
    objectTypes: mocks.objectTypes,
  },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeItem(actionId: number, text: string): ChronicleItem {
  return {
    actionId,
    recordId: actionId * 10,
    recordTitle: `Запись ${actionId}`,
    objectTypeKey: 'task',
    type: 'comment',
    direction: null,
    channel: null,
    text,
    authorId: 1,
    authorName: 'Пользователь A',
    createdAt: '2026-12-01T10:00:00Z',
  };
}

function makeResult(items: ChronicleItem[]): ChronicleResult {
  return {
    items,
    total: items.length,
    truncated: false,
    typeCounts: { comment: items.length },
    objectTypeCounts: { task: items.length },
  };
}

beforeEach(async () => {
  vi.useRealTimers();
  vi.resetModules();
  mocks.chronicle.mockReset();
  mocks.users.mockReset();
  mocks.objectTypes.mockReset();
  const auth = await import('../auth');
  auth.token.value = 'session-a';
  auth.currentUser.value = { id: 1 } as never;
});

describe('#509 useChronicle: синхронный сброс состояния при выходе и смене пользователя', () => {
  it('сбрасывает ленту, фильтры, период, счётчики и справочники (refsLoaded) при выходе и перечитывает их для нового пользователя', async () => {
    const auth = await import('../auth');
    const { useChronicle } = await import('./use-chronicle');
    const store = useChronicle();

    const usersA: ChronicleUser[] = [{ id: 1, name: 'Алиса', type: 'user' }];
    const typesA: ObjectTypeLite[] = [{ id: 1, key: 'task', name: 'Задача' } as ObjectTypeLite];
    mocks.users.mockResolvedValueOnce(usersA);
    mocks.objectTypes.mockResolvedValueOnce(typesA);
    mocks.chronicle.mockResolvedValue(makeResult([makeItem(1, 'Секрет A')]));

    await store.init();
    await store.setPeriod(7);
    store.toggleEventType('comment');
    store.toggleObjectType('task');
    store.setAuthor(1);
    store.toggleOnlyMine();
    store.setQuery('секретный запрос');

    expect(store.items.value).toHaveLength(1);
    expect(store.users.value).toEqual(usersA);
    expect(store.objectTypes.value).toEqual(typesA);
    expect(store.hasActiveFilters.value).toBe(true);

    // Выход из аккаунта: синхронный сброс до любых тиков Vue.
    vi.useFakeTimers();
    mocks.chronicle.mockClear();
    auth.token.value = null;
    auth.currentUser.value = null;

    expect(store.items.value).toEqual([]);
    expect(store.total.value).toBe(0);
    expect(store.truncated.value).toBe(false);
    expect(store.periodDays.value).toBe(30);
    expect(store.filters.q).toBe('');
    expect(store.filters.authorId).toBeNull();
    expect(store.filters.onlyMine).toBe(false);
    expect(store.filters.eventTypes.size).toBe(0);
    expect(store.filters.objectTypes.size).toBe(0);
    expect(store.users.value).toEqual([]);
    expect(store.objectTypes.value).toEqual([]);
    expect(store.eventTypeCounts.value.size).toBe(0);
    expect(store.objectTypeCounts.value.size).toBe(0);

    // Отложенный debounce поиска старой сессии отменён и не стреляет после выхода.
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.chronicle).not.toHaveBeenCalled();
    vi.useRealTimers();

    // Вход пользователя B: refsLoaded сброшен, справочники и лента запрашиваются заново.
    const usersB: ChronicleUser[] = [{ id: 2, name: 'Боб', type: 'user' }];
    const typesB: ObjectTypeLite[] = [{ id: 2, key: 'deal', name: 'Сделка' } as ObjectTypeLite];
    mocks.users.mockResolvedValueOnce(usersB);
    mocks.objectTypes.mockResolvedValueOnce(typesB);
    mocks.chronicle.mockResolvedValueOnce(makeResult([makeItem(2, 'Событие B')]));

    auth.token.value = 'session-b';
    auth.currentUser.value = { id: 2 } as never;
    await store.init();

    expect(mocks.users).toHaveBeenCalledTimes(2);
    expect(mocks.objectTypes).toHaveBeenCalledTimes(2);
    expect(store.users.value).toEqual(usersB);
    expect(store.objectTypes.value).toEqual(typesB);
    expect(store.items.value.map((it) => it.text)).toEqual(['Событие B']);
  });

  it('отбрасывает in-flight ответы load() и loadRefs() старой сессии после смены пользователя', async () => {
    const auth = await import('../auth');
    const { useChronicle } = await import('./use-chronicle');
    const store = useChronicle();

    const pendingFeed = deferred<ChronicleResult>();
    const pendingUsers = deferred<ChronicleUser[]>();
    const pendingTypes = deferred<ObjectTypeLite[]>();
    mocks.chronicle.mockReturnValueOnce(pendingFeed.promise);
    mocks.users.mockReturnValueOnce(pendingUsers.promise);
    mocks.objectTypes.mockReturnValueOnce(pendingTypes.promise);

    const initA = store.init();

    // Смена пользователя пока запросы A ещё в полёте.
    auth.token.value = 'session-b';
    auth.currentUser.value = { id: 2 } as never;

    pendingFeed.resolve(makeResult([makeItem(99, 'Утечка A')]));
    pendingUsers.resolve([{ id: 1, name: 'Алиса', type: 'user' }]);
    pendingTypes.resolve([{ id: 1, key: 'task', name: 'Задача' } as ObjectTypeLite]);
    await initA;

    expect(store.items.value).toEqual([]);
    expect(store.users.value).toEqual([]);
    expect(store.objectTypes.value).toEqual([]);
    expect(store.loading.value).toBe(false);
  });
});
