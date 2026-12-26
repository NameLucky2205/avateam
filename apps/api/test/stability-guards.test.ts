import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchWithTimeout } from '../src/http/fetch-timeout.js';
import { singleFlight } from '../src/single-flight.js';
import { drainQueue, failJob, FAIL_JOB_SQL, type JobClient } from '../src/outbox-drain.js';
import { DEFAULT_CONNECT_TIMEOUT_MS, DEFAULT_STATEMENT_TIMEOUT_MS, poolLimitsFromEnv } from '../src/db-pool-options.js';
import { installProcessGuards, type GuardProcess } from '../src/process-guards.js';

// P0 «вечные зависания и падения процесса» (перенос 823046b3 из origin/main).
// Всё здесь — без базы: проверяется поведение сети безопасности, а не SQL.

let server: Server | undefined;
afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = undefined;
});

/** Сервер, который принимает соединение и молчит. */
async function silentServer(): Promise<string> {
  server = createServer(() => { /* ответа не будет */ });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

describe('fetchWithTimeout', () => {
  it('молчащий сервис даёт понятную ошибку 504, а не вечное ожидание', async () => {
    const url = await silentServer();
    const started = Date.now();
    const err = await fetchWithTimeout(url, {}, { timeoutMs: 200, what: 'Microsoft Graph' }).catch((e: unknown) => e);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('Microsoft Graph: превышено время ожидания');
    expect((err as { status?: number }).status).toBe(504);
  });

  it('отмена вызывающим прерывает запрос и не выдаётся за таймаут', async () => {
    const url = await silentServer();
    const ctrl = new AbortController();
    const pending = fetchWithTimeout(url, { signal: ctrl.signal }, { timeoutMs: 10_000 });
    ctrl.abort();
    const err = await pending.catch((e: unknown) => e);
    expect((err as Error).name).toBe('AbortError');
    expect((err as { status?: number }).status).toBeUndefined();
  });

  it('прочие сетевые ошибки пробрасываются как есть', async () => {
    const err = await fetchWithTimeout('http://127.0.0.1:1/', {}, { timeoutMs: 2_000 }).catch((e: unknown) => e);
    expect((err as { status?: number }).status).toBeUndefined();
  });
});

describe('singleFlight', () => {
  it('повторный вызов во время прогона не запускает второй', async () => {
    let release!: () => void;
    const task = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    const tick = singleFlight(task);
    const first = tick();
    await tick();
    await tick();
    expect(task).toHaveBeenCalledTimes(1);
    release();
    await first;
    void tick();
    expect(task).toHaveBeenCalledTimes(2);
    release();
  });

  it('флаг снимается и после ошибки задачи', async () => {
    const task = vi.fn().mockRejectedValueOnce(new Error('сбой')).mockResolvedValue(undefined);
    const tick = singleFlight(task);
    await expect(tick()).rejects.toThrow('сбой');
    await tick();
    expect(task).toHaveBeenCalledTimes(2);
  });
});

describe('outbox: аварийный путь и предел прогона', () => {
  it('сначала ROLLBACK, затем инкремент попыток отдельной командой', async () => {
    const calls: string[] = [];
    const client: JobClient = { query: async (sql) => { calls.push(sql); return {}; } };
    await failJob(client, 7);
    expect(calls).toEqual(['ROLLBACK', FAIL_JOB_SQL]);
  });

  it('упавший ROLLBACK не мешает отметить попытку', async () => {
    const query = vi.fn()
      .mockRejectedValueOnce(new Error('connection terminated'))
      .mockResolvedValueOnce({});
    await failJob({ query }, 9);
    expect(query).toHaveBeenLastCalledWith(FAIL_JOB_SQL, [9]);
  });

  it('политика повторов прежняя: 30 с, после пяти попыток — dead', () => {
    expect(FAIL_JOB_SQL).toContain("interval '30 seconds'");
    expect(FAIL_JOB_SQL).toContain("attempts+1>=5 THEN 'dead'");
  });

  it('очередь разбирается циклом до пустой и не дольше предела', async () => {
    let left = 3;
    expect(await drainQueue(async () => left-- > 0, 10)).toEqual({ processed: 3, hitLimit: false });
    const endless = vi.fn(async () => true);
    expect(await drainQueue(endless, 5)).toEqual({ processed: 5, hitLimit: true });
    expect(endless).toHaveBeenCalledTimes(5);
  });
});

describe('пределы пулов БД', () => {
  it('по умолчанию — ожидание соединения и запроса ограничено', () => {
    expect(poolLimitsFromEnv({})).toEqual({
      connectionTimeoutMillis: DEFAULT_CONNECT_TIMEOUT_MS,
      statement_timeout: DEFAULT_STATEMENT_TIMEOUT_MS,
    });
  });

  it('env поднимает предел, 0 выключает, мусор не ломает', () => {
    expect(poolLimitsFromEnv({ PG_STATEMENT_TIMEOUT_MS: '600000', PG_CONNECT_TIMEOUT_MS: '0' }))
      .toEqual({ statement_timeout: 600_000 });
    expect(poolLimitsFromEnv({ PG_STATEMENT_TIMEOUT_MS: 'abc', PG_CONNECT_TIMEOUT_MS: '-5' })).toEqual({
      connectionTimeoutMillis: DEFAULT_CONNECT_TIMEOUT_MS,
      statement_timeout: DEFAULT_STATEMENT_TIMEOUT_MS,
    });
    expect(poolLimitsFromEnv({ PG_STATEMENT_TIMEOUT_MS: '5' }).statement_timeout).toBe(1_000);
  });
});

describe('страховочная сеть процесса', () => {
  function fakeProcess() {
    const handlers = new Map<string, (arg: never) => void>();
    const proc = {
      on: (event: string, fn: (arg: never) => void) => { handlers.set(event, fn); return proc; },
      exit: vi.fn(),
    };
    return { proc: proc as unknown as GuardProcess & { exit: ReturnType<typeof vi.fn> }, handlers };
  }

  it('необработанный отказ промиса пишется в журнал, процесс живёт', () => {
    const { proc, handlers } = fakeProcess();
    const logger = { error: vi.fn(), fatal: vi.fn() };
    installProcessGuards(logger, proc);
    handlers.get('unhandledRejection')!('строка вместо Error' as never);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect((logger.error.mock.calls[0]![0] as { err: Error }).err).toBeInstanceOf(Error);
    expect(proc.exit).not.toHaveBeenCalled();
  });

  it('необработанное исключение — журнал и выход с ненулевым кодом', () => {
    vi.useFakeTimers();
    try {
      const { proc, handlers } = fakeProcess();
      const logger = { error: vi.fn(), fatal: vi.fn() };
      installProcessGuards(logger, proc);
      handlers.get('uncaughtException')!(new Error('сломалось') as never);
      expect(logger.fatal).toHaveBeenCalledTimes(1);
      vi.runAllTimers();
      expect(proc.exit).toHaveBeenCalledWith(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
