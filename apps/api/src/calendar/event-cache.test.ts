import { describe, expect, it, vi } from 'vitest';
import { CalendarEventCache } from './event-cache.js';
import type { CalendarAccountRef, ProviderEvent } from './provider.js';
const account: CalendarAccountRef = { id: 3, provider: 'ics', color: '#000', config: { url: 'https://example.com/a.ics' } };
const from = new Date('2026-11-01T00:00:00Z');
const to = new Date('2026-12-01T00:00:00Z');

describe('внешний календарь: короткий кэш и объединение чтений', () => {
  it('одновременные запросы используют одно чтение, TTL начинается после ответа', async () => {
    let now = 0;
    const cache = new CalendarEventCache(() => now);
    let finish!: (events: ProviderEvent[]) => void;
    const read = vi.fn(() => new Promise<ProviderEvent[]>(resolve => { finish = resolve; }));
    const a = cache.get(1, 2, account, from, to, read);
    const b = cache.get(1, 2, account, from, to, read);
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(1);
    now = 20_000;
    finish([]);
    await Promise.all([a, b]);
    now = 49_999;
    await cache.get(1, 2, account, from, to, read);
    expect(read).toHaveBeenCalledTimes(1);
    now = 50_000;
    const next = cache.get(1, 2, account, from, to, read);
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(2);
    finish([]);
    await next;
  });

  it('не смешивает аккаунты, пользователей, окна и изменённые настройки', async () => {
    const cache = new CalendarEventCache();
    const read = vi.fn(async () => []);
    await cache.get(1, 2, account, from, to, read);
    await cache.get(2, 2, account, from, to, read);
    await cache.get(1, 4, account, from, to, read);
    await cache.get(1, 2, account, from, new Date(+to + 86400000), read);
    await cache.get(1, 2, { ...account, config: { url: 'https://example.com/b.ics' } }, from, to, read);
    expect(read).toHaveBeenCalledTimes(5);
  });

  it('ошибка не кэшируется и следующая попытка может восстановиться', async () => {
    const cache = new CalendarEventCache();
    const read = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue([]);
    await expect(cache.get(1, 2, account, from, to, read)).rejects.toThrow('offline');
    await expect(cache.get(1, 2, account, from, to, read)).resolves.toEqual([]);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
