// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tag } from './api';

vi.mock('./auth', async () => {
  const { ref } = await import('vue');
  return {
    token: ref<string | null>('session-a'),
    currentUser: ref<{ id: number } | null>({ id: 1 }),
  };
});

const mocks = vi.hoisted(() => ({
  tags: vi.fn(),
}));

vi.mock('./api', () => ({
  api: { tags: mocks.tags },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

beforeEach(async () => {
  vi.resetModules();
  mocks.tags.mockReset();
  const auth = await import('./auth');
  auth.token.value = 'session-a';
  auth.currentUser.value = { id: 1 } as never;
});

describe('#509 tags.ts: синхронный сброс кэша тегов при выходе и смене пользователя', () => {
  it('сбрасывает tags.value при выходе и перечитывает справочник для нового пользователя без force', async () => {
    const auth = await import('./auth');
    const { tags, loadTags } = await import('./tags');

    const tagsA: Tag[] = [{ id: 1, name: 'Секрет A', color: '#ff0000' } as Tag];
    const tagsB: Tag[] = [{ id: 2, name: 'Тег B', color: '#00ff00' } as Tag];
    mocks.tags.mockResolvedValueOnce(tagsA).mockResolvedValueOnce(tagsB);

    await loadTags();
    expect(tags.value).toEqual(tagsA);

    // Повторный вызов в той же сессии берёт кэш.
    await loadTags();
    expect(mocks.tags).toHaveBeenCalledTimes(1);

    // Выход синхронно сбрасывает кэш.
    auth.token.value = null;
    auth.currentUser.value = null;
    expect(tags.value).toEqual([]);

    // Вход пользователя B — кэш пустой, справочник загружается заново.
    auth.token.value = 'session-b';
    auth.currentUser.value = { id: 2 } as never;
    await loadTags();
    expect(mocks.tags).toHaveBeenCalledTimes(2);
    expect(tags.value).toEqual(tagsB);
  });

  it('отбрасывает in-flight ответ loadTags() от старой сессии после смены пользователя', async () => {
    const auth = await import('./auth');
    const { tags, loadTags } = await import('./tags');

    const pendingA = deferred<Tag[]>();
    const pendingB = deferred<Tag[]>();
    mocks.tags.mockReturnValueOnce(pendingA.promise).mockReturnValueOnce(pendingB.promise);

    const loadA = loadTags();

    auth.token.value = 'session-b';
    auth.currentUser.value = { id: 2 } as never;
    expect(tags.value).toEqual([]);

    const loadB = loadTags();

    pendingA.resolve([{ id: 1, name: 'Утечка A', color: '#ff0000' } as Tag]);
    await loadA;
    expect(tags.value).toEqual([]);

    const tagsB: Tag[] = [{ id: 2, name: 'Тег B', color: '#00ff00' } as Tag];
    pendingB.resolve(tagsB);
    await loadB;
    expect(tags.value).toEqual(tagsB);
  });
});
