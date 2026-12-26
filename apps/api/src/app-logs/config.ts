// Настройки журнала приложения в отдельной базе (задача #60722).
//
// Логи жили только в stdout контейнера и пропадали при каждой выкладке: она
// пересоздаёт контейнер, а с ним и `docker logs`. Теперь копия от уровня info
// уходит в отдельную базу avateam_logs. Нет DATABASE_URL_LOGS — работаем как
// раньше, только stdout: тесты, CI и локальная разработка ничего не замечают.
//
// Модуль чистый: читает переданный env и не трогает ни сеть, ни логгер.

/** Уровни pino по возрастанию: имя → число в записи. */
export const LOG_LEVELS = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60 } as const;
export type LogLevelName = keyof typeof LOG_LEVELS;

export const DEFAULT_RETENTION_DAYS = 30;
const MAX_RETENTION_DAYS = 365;
const DEFAULT_BATCH_SIZE = 200;
const DEFAULT_FLUSH_MS = 1500;
const DEFAULT_QUEUE_MAX = 5000;

export interface AppLogsConfig {
  /** DSN базы логов. null — запись в базу выключена. */
  url: string | null;
  /** С какого уровня запись идёт в базу (stdout пишет всё, что разрешает LOG_LEVEL). */
  minLevel: LogLevelName;
  retentionDays: number;
  batchSize: number;
  flushIntervalMs: number;
  /** Сколько записей держать в памяти, пока база недоступна; лишние отбрасываются. */
  queueMax: number;
}

export function isLogLevelName(value: unknown): value is LogLevelName {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LOG_LEVELS, value);
}

/** Целое из env в пределах [min, max]; мусор и пустое — значение по умолчанию. */
function intInRange(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function readAppLogsConfig(env: NodeJS.ProcessEnv): AppLogsConfig {
  const url = env.DATABASE_URL_LOGS?.trim() || null;
  const level = env.LOG_DB_LEVEL?.trim().toLowerCase();
  return {
    url,
    minLevel: isLogLevelName(level) ? level : 'info',
    retentionDays: intInRange(env.LOG_DB_RETENTION_DAYS, DEFAULT_RETENTION_DAYS, 1, MAX_RETENTION_DAYS),
    batchSize: intInRange(env.LOG_DB_BATCH_SIZE, DEFAULT_BATCH_SIZE, 1, 1000),
    flushIntervalMs: intInRange(env.LOG_DB_FLUSH_MS, DEFAULT_FLUSH_MS, 200, 60_000),
    queueMax: intInRange(env.LOG_DB_QUEUE_MAX, DEFAULT_QUEUE_MAX, 100, 100_000),
  };
}
