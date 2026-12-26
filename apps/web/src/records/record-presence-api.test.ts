import { afterEach, describe, expect, it, vi } from 'vitest';

const reqMock = vi.hoisted(() => vi.fn());
vi.mock('../http', () => ({ req: reqMock }));

import {
  clearDeletedRecordPresence,
  markRecordPresenceDeleted,
  recordPresenceApi,
} from './record-presence-api';

afterEach(() => {
  clearDeletedRecordPresence();
  vi.clearAllMocks();
});

describe('recordPresenceApi (C3A-6)', () => {
  it('пропускает POST /presence/leave после markRecordPresenceDeleted без сетевого запроса', async () => {
    reqMock.mockResolvedValue({ ok: true });
    markRecordPresenceDeleted(42);

    const res = await recordPresenceApi.leave(42, 'visit-42');
    expect(res).toEqual({ ok: true });
    expect(reqMock).not.toHaveBeenCalled();

    await recordPresenceApi.leave(99, 'visit-99');
    expect(reqMock).toHaveBeenCalledWith(
      '/api/records/99/presence/leave',
      expect.objectContaining({ method: 'POST', keepalive: true }),
      { timeoutMs: 5_000 },
    );
  });

  it('снимает пометку удаления при новом touch (например, после восстановления из корзины)', async () => {
    reqMock.mockResolvedValue({ viewers: [], serverTime: '2026-12-14T00:00:00Z' });
    markRecordPresenceDeleted(42);

    await recordPresenceApi.touch(42, 'visit-restored', new AbortController().signal);
    expect(reqMock).toHaveBeenCalledTimes(1);

    reqMock.mockResolvedValueOnce({ ok: true });
    await recordPresenceApi.leave(42, 'visit-restored');
    expect(reqMock).toHaveBeenCalledTimes(2);
    expect(reqMock).toHaveBeenLastCalledWith(
      '/api/records/42/presence/leave',
      expect.objectContaining({ method: 'POST' }),
      { timeoutMs: 5_000 },
    );
  });
});
