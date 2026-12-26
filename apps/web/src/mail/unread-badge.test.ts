import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const accountStats = vi.fn();
vi.mock('../api', () => ({ api: { mail: { accountStats: () => accountStats() } } }));
vi.mock('../auth', async () => {
  const { ref } = await import('vue');
  return { token: ref('t') };
});

import { mailUnread, startMailUnread, stopMailUnread } from './unread-badge';

describe('startMailUnread', () => {
  beforeEach(() => {
    vi.useFakeTimers();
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
});
