import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OUTBOX_POLL_MS, OUTBOX_WATCH_MS, createOutboxWatch } from './outbox-watch';

// Жалоба 10.11.2026: письмо ушло через 17 секунд, а в открытых «Исходящих»
// висело и дальше — папку никто не перечитывал, и казалось, что оно не уходит.

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('слежение за «Исходящими»', () => {
  it('перечитывает папку, пока письмо не уйдёт, и затихает', async () => {
    const left = [1, 1, 0];
    const refresh = vi.fn(async () => left.shift() ?? 0);
    createOutboxWatch(refresh).touch();

    await vi.advanceTimersByTimeAsync(OUTBOX_POLL_MS - 1);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(OUTBOX_POLL_MS * 2);
    expect(refresh).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(OUTBOX_POLL_MS * 10);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('письмо, которое не уходит (ошибка отправки), не держит опрос вечно', async () => {
    const refresh = vi.fn(async () => 1);
    createOutboxWatch(refresh).touch();
    await vi.advanceTimersByTimeAsync(OUTBOX_WATCH_MS + OUTBOX_POLL_MS * 3);
    const calls = refresh.mock.calls.length;
    expect(calls).toBeLessThanOrEqual(Math.ceil(OUTBOX_WATCH_MS / OUTBOX_POLL_MS) + 1);
    await vi.advanceTimersByTimeAsync(OUTBOX_WATCH_MS);
    expect(refresh).toHaveBeenCalledTimes(calls);
  });

  it('повторная отправка продлевает слежение, но не запускает второй опрос', async () => {
    const refresh = vi.fn(async () => 1);
    const watch = createOutboxWatch(refresh);
    watch.touch();
    watch.touch();
    await vi.advanceTimersByTimeAsync(OUTBOX_POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('сбой сети не обрывает слежение', async () => {
    const refresh = vi.fn()
      .mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockResolvedValue(0);
    createOutboxWatch(refresh).touch();
    await vi.advanceTimersByTimeAsync(OUTBOX_POLL_MS * 2);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('stop гасит опрос', async () => {
    const refresh = vi.fn(async () => 1);
    const watch = createOutboxWatch(refresh);
    watch.touch();
    watch.stop();
    await vi.advanceTimersByTimeAsync(OUTBOX_POLL_MS * 3);
    expect(refresh).not.toHaveBeenCalled();
  });
});
