import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const accountStats = vi.fn();
vi.mock('../api', () => ({ api: { mail: { accountStats: () => accountStats() } } }));
vi.mock('../auth', async () => {
  const { ref } = await import('vue');
  return { token: ref<string | null>('t'), currentUser: ref<{ id: number } | null>({ id: 1 }) };
});

import { currentUser, token } from '../auth';
import { mailUnread, startMailUnread, stopMailUnread } from './unread-badge';

describe('startMailUnread', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    token.value = 't';
    currentUser.value = { id: 1 } as never;
    accountStats.mockReset();
    accountStats.mockResolvedValue({ all: { unread: 3 } });
  });
  afterEach(() => {
    stopMailUnread();
    vi.useRealTimers();
  });

  it('спрашивает сервер один раз, даже если её позвали дважды при загрузке', async () => {
    startMailUnread();
    startMailUnread();
    await vi.advanceTimersByTimeAsync(0);
    expect(accountStats).toHaveBeenCalledTimes(1);
    expect(mailUnread.value).toBe(3);
    // Дальше — обычный опрос раз в минуту, один таймер, а не два.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(accountStats).toHaveBeenCalledTimes(2);
  });

  it('после выхода и нового входа снова обновляет счётчик сразу', async () => {
    startMailUnread();
    stopMailUnread();
    startMailUnread();
    await Promise.resolve();
    expect(accountStats).toHaveBeenCalledTimes(2);
  });

  it('отбрасывает запоздавший ответ accountStats() после stopMailUnread() (#503)', async () => {
    let resolveStale!: (v: { all: { unread: number } }) => void;
    accountStats.mockReturnValueOnce(new Promise((resolve) => { resolveStale = resolve; }));

    startMailUnread();
    stopMailUnread();
    resolveStale({ all: { unread: 42 } });
    await vi.advanceTimersByTimeAsync(0);

    expect(mailUnread.value).toBe(0);
  });

  it('отбрасывает запоздавший ответ accountStats() после смены пользователя/токена (#503)', async () => {
    let resolveOldUser!: (v: { all: { unread: number } }) => void;
    accountStats.mockReturnValueOnce(new Promise((resolve) => { resolveOldUser = resolve; }));

    startMailUnread();
    token.value = 'token-user-2';
    currentUser.value = { id: 2 } as never;

    resolveOldUser({ all: { unread: 99 } });
    await vi.advanceTimersByTimeAsync(0);

    expect(mailUnread.value).toBe(0);
  });
});
