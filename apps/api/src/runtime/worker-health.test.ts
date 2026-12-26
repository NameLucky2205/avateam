import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../db.js';
import {
  WORKER_STALE_THRESHOLD_MS,
  createHeartbeatWriter,
  readWorkerHeartbeat,
  getWorkerHealth,
  markWorkerStarted,
  queryOutboxHealth,
  recordTickError,
  recordTickSuccess,
  resetWorkerHealth,
  sanitizeWorkerError,
} from './worker-health.js';

describe('worker-health', () => {
  beforeEach(() => {
    resetWorkerHealth();
  });

  it('публикует только завершённые тики, ограничивает частоту и не передаёт текст ошибки', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const publish = createHeartbeatWriter({ query });
    markWorkerStarted(1_000);
    await publish(getWorkerHealth(1_000));
    expect(query).not.toHaveBeenCalled();
    for (const t of [2_000, 3_000, 12_000]) {
      recordTickSuccess(t);
      await publish(getWorkerHealth(t));
    }
    expect(query).toHaveBeenCalledTimes(2);
    recordTickError(new Error('не публиковать'), 13_000);
    await publish(getWorkerHealth(13_000));
    recordTickSuccess(14_000);
    await publish(getWorkerHealth(14_000));
    expect(query).toHaveBeenCalledTimes(4);
    expect(query.mock.calls[2]![1]).toEqual([new Date(1_000).toISOString(), new Date(13_000).toISOString(), false, 4]);
  });

  it('без данных и при сбое чтения не показывает обработчик исправным', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [] }).mockRejectedValueOnce(new Error('private data'));
    await expect(readWorkerHeartbeat({ query })).resolves.toMatchObject({ stale: true, lastTickAt: null });
    await expect(readWorkerHeartbeat({ query })).resolves.toMatchObject({
      stale: true, lastTickOk: null, lastError: 'Не удалось прочитать состояние обработчика',
    });
  });

  it('отдельный API видит последний тик и отмечает его устаревшим через минуту', async () => {
    const row = { started_at: new Date(1000), last_tick_at: new Date(2000), last_tick_ok: true, ticks_total: '12' };
    const query = vi.fn().mockResolvedValue({ rows: [row] });
    await expect(readWorkerHeartbeat({ query }, 62_000)).resolves.toMatchObject({
      startedAt: row.started_at.toISOString(), lastTickAt: row.last_tick_at.toISOString(),
      lastTickOk: true, ticksTotal: 12, stale: false,
    });
    await expect(readWorkerHeartbeat({ query }, 62_001)).resolves.toMatchObject({ stale: true });
  });

  it('возвращает пустое не-stale состояние до запуска воркера', () => {
    expect(getWorkerHealth(100_000)).toEqual({
      startedAt: null,
      lastTickAt: null,
      lastTickOk: null,
      lastError: null,
      ticksTotal: 0,
      stale: false,
    });
  });

  it('отслеживает запуск, успешные тики, сбои и восстановление', () => {
    const t0 = Date.UTC(2026, 11, 10, 14, 0, 0);
    markWorkerStarted(t0);

    expect(getWorkerHealth(t0 + 5_000)).toEqual({
      startedAt: new Date(t0).toISOString(),
      lastTickAt: null,
      lastTickOk: null,
      lastError: null,
      ticksTotal: 0,
      stale: false,
    });

    recordTickSuccess(t0 + 10_000);
    expect(getWorkerHealth(t0 + 15_000)).toEqual({
      startedAt: new Date(t0).toISOString(),
      lastTickAt: new Date(t0 + 10_000).toISOString(),
      lastTickOk: true,
      lastError: null,
      ticksTotal: 1,
      stale: false,
    });

    recordTickError(new Error('database connection terminated'), t0 + 20_000);
    expect(getWorkerHealth(t0 + 25_000)).toEqual({
      startedAt: new Date(t0).toISOString(),
      lastTickAt: new Date(t0 + 20_000).toISOString(),
      lastTickOk: false,
      lastError: 'database connection terminated',
      ticksTotal: 2,
      stale: false,
    });

    // После успешного тика прежняя ошибка очищается.
    recordTickSuccess(t0 + 30_000);
    expect(getWorkerHealth(t0 + 35_000)).toEqual({
      startedAt: new Date(t0).toISOString(),
      lastTickAt: new Date(t0 + 30_000).toISOString(),
      lastTickOk: true,
      lastError: null,
      ticksTotal: 3,
      stale: false,
    });
  });

  it('помечает воркер как stale, если после запуска или последнего тика прошло больше порога', () => {
    const t0 = Date.UTC(2026, 11, 10, 14, 0, 0);
    markWorkerStarted(t0);

    // Ровно на границе порога — ещё не stale.
    expect(getWorkerHealth(t0 + WORKER_STALE_THRESHOLD_MS).stale).toBe(false);
    // Без единого тика дольше порога — stale.
    expect(getWorkerHealth(t0 + WORKER_STALE_THRESHOLD_MS + 1).stale).toBe(true);

    // Тик сбрасывает отсчёт свежести.
    recordTickSuccess(t0 + 70_000);
    expect(getWorkerHealth(t0 + 70_000 + WORKER_STALE_THRESHOLD_MS).stale).toBe(false);
    expect(getWorkerHealth(t0 + 70_000 + WORKER_STALE_THRESHOLD_MS + 1).stale).toBe(true);
  });

  it('вырезает секреты, переводы строк и обрезает длинные ошибки', () => {
    const leaked = new Error(
      'connect failed postgres://avateam:SuperSecret123@db.internal:5432/avateam ' +
      'Authorization: Bearer eyJhbGciOi.secret.jwt https://hook.local?secret=topsecret&ok=1 ' +
      'password=my-pass\nat pool.connect (db.ts:10:5)',
    );
    const sanitized = sanitizeWorkerError(leaked);
    expect(sanitized).not.toContain('SuperSecret123');
    expect(sanitized).not.toContain('eyJhbGciOi');
    expect(sanitized).not.toContain('topsecret');
    expect(sanitized).not.toContain('my-pass');
    expect(sanitized).not.toContain('\n');
    expect(sanitized).toContain('[REDACTED]');

    const longMsg = 'E'.repeat(500);
    const truncated = sanitizeWorkerError(new Error(longMsg));
    expect(truncated.length).toBeLessThanOrEqual(200);
    expect(truncated.endsWith('…')).toBe(true);
  });

  it('queryOutboxHealth возвращает метрики очереди и null при ошибке БД', async () => {
    const okDb: Db = {
      query: vi.fn().mockResolvedValue({
        rows: [{ pending: 4, failed: 1, oldestPendingSec: 17 }],
      }),
    };
    await expect(queryOutboxHealth(okDb)).resolves.toEqual({
      pending: 4,
      failed: 1,
      oldestPendingSec: 17,
    });

    const emptyDb: Db = {
      query: vi.fn().mockResolvedValue({
        rows: [{ pending: 0, failed: 0, oldestPendingSec: null }],
      }),
    };
    await expect(queryOutboxHealth(emptyDb)).resolves.toEqual({
      pending: 0,
      failed: 0,
      oldestPendingSec: null,
    });

    const failingDb: Db = {
      query: vi.fn().mockRejectedValue(new Error('connection refused')),
    };
    await expect(queryOutboxHealth(failingDb)).resolves.toBeNull();
  });
});
