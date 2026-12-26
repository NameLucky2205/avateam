// Сборка журнала в базе: очередь + пул + поток для pino. Один экземпляр на
// процесс; создаёт его logger.ts при загрузке, остальные берут через
// appLogsRuntime().
//
// Как и store.ts, этот модуль не импортирует логгер — см. объяснение там.

import type pg from 'pg';
import { LogBatcher, isPermanentPgError, type BatcherStats } from './batcher.js';
import type { AppLogsConfig } from './config.js';
import { toLogRow, type LogRow } from './log-row.js';
import { createLogsPool, insertLogRows } from './store.js';

export interface AppLogsRuntime {
  config: AppLogsConfig;
  pool: pg.Pool;
  /** Поток для pino.multistream: принимает готовую строку журнала. */
  stream: { write(line: string): void };
  stats(): BatcherStats;
  /** Дописать очередь (не дольше timeoutMs) и закрыть пул. */
  close(timeoutMs: number): Promise<void>;
}

const POOL_END_TIMEOUT_MS = 1_000;

let runtime: AppLogsRuntime | null = null;

/**
 * Предупреждение о самом журнале — строкой pino в stderr, мимо логгера. В
 * `docker logs` оно видно, в базу логов не попадает: ошибка записи в базу,
 * записанная в ту же базу, — это бесконечный круг.
 */
export function warnToStderr(message: string): void {
  try {
    process.stderr.write(`${JSON.stringify({ level: 40, time: Date.now(), module: 'app-logs', msg: message })}\n`);
  } catch {
    // stderr закрыт — сообщить некуда, и ронять из-за этого процесс нельзя.
  }
}

/** Строка журнала → очередь. Разбор и всё остальное не бросают наружу. */
export function makeLineSink(push: (row: LogRow) => void): { write(line: string): void } {
  return {
    write(line: string): void {
      try {
        const row = toLogRow(JSON.parse(line));
        if (row) push(row);
      } catch {
        // Строка не JSON — такую pino не пишет; потеря одной записи лучше падения.
      }
    },
  };
}

/** Поднять журнал в базе. Без DATABASE_URL_LOGS — null, всё остаётся в stdout. */
export function initAppLogs(config: AppLogsConfig): AppLogsRuntime | null {
  if (runtime) return runtime;
  if (!config.url) return null;

  const pool = createLogsPool(config.url, warnToStderr);
  const batcher = new LogBatcher<LogRow>({
    write: (rows) => insertLogRows(pool, rows),
    warn: warnToStderr,
    batchSize: config.batchSize,
    flushIntervalMs: config.flushIntervalMs,
    queueMax: config.queueMax,
    isPermanentError: isPermanentPgError,
  });
  batcher.start();

  runtime = {
    config,
    pool,
    stream: makeLineSink((row) => batcher.push(row)),
    stats: () => batcher.stats(),
    close: async (timeoutMs) => {
      await batcher.close(timeoutMs);
      // Зависший запрос не должен держать остановку дольше обещанного.
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        pool.end().catch(() => undefined),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, POOL_END_TIMEOUT_MS); timer.unref(); }),
      ]);
      if (timer) clearTimeout(timer);
    },
  };
  return runtime;
}

export function appLogsRuntime(): AppLogsRuntime | null {
  return runtime;
}

/**
 * Перед остановкой дописать очередь. Выкладка пересоздаёт контейнер, и без
 * этого пропадали бы как раз последние записи перед остановкой — те самые, ради
 * которых журнал и заводили. Сигнал потом повторяется, и процесс завершается
 * так же, как завершался без нас.
 */
export function flushOnShutdown(rt: AppLogsRuntime, timeoutMs = 2_000): () => void {
  const listeners: [NodeJS.Signals, () => void][] = [];
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    const listener = () => {
      void rt.close(timeoutMs)
        .catch(() => warnToStderr('failed to flush logs during shutdown'))
        .finally(() => process.kill(process.pid, signal));
    };
    listeners.push([signal, listener]);
    process.once(signal, listener);
  }
  return () => {
    for (const [signal, listener] of listeners) process.removeListener(signal, listener);
  };
}
