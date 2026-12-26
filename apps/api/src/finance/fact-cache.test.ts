import { describe, expect, it, vi } from 'vitest';
import { SnapshotCache } from './fact-cache.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('снимки 1С: одно чтение на аккаунт', () => {
  it('объединяет параллельные промахи, но не разные аккаунты', async () => {
    const cache = new SnapshotCache<number>();
    const gate = deferred<number>();
    const read = vi.fn(() => gate.promise);
    const a = cache.get(1, () => 100, read);
    const b = cache.get(1, () => 100, read);
    const c = cache.get(2, () => 100, read);
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(2);
    gate.resolve(7);
    const results = await Promise.all([a, b, c]);
    expect(results.map(r => r.fresh)).toEqual([true, false, true]);
    expect((await cache.get(1, () => 101, read)).value).toBe(7);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('ошибка снимает блокировку для повторного чтения', async () => {
    const cache = new SnapshotCache<number>();
    const read = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(8);
    await expect(cache.get(1, () => 100, read)).rejects.toThrow('offline');
    expect((await cache.get(1, () => 100, read)).value).toBe(8);
  });

  it('старое чтение после сброса не затирает новый снимок', async () => {
    const cache = new SnapshotCache<number>();
    const gate = deferred<number>();
    const old = cache.get(1, () => 100, () => gate.promise);
    await Promise.resolve();
    cache.drop(1);
    await cache.get(1, () => 100, async () => 2);
    gate.resolve(1);
    await old;
    expect((await cache.get(1, () => 101, async () => 3)).value).toBe(2);
  });
});
