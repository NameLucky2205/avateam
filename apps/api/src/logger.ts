import { AsyncLocalStorage } from 'node:async_hooks';
import { destination, multistream, pino, type Logger, type LoggerOptions } from 'pino';
import { readAppLogsConfig } from './app-logs/config.js';
import { flushOnShutdown, initAppLogs } from './app-logs/runtime.js';

// Структурированный логгер приложения на pino. Заменяет прямые вызовы логирования
// в stdout — один общий инстанс + дочерние логгеры по модулям (поле `module` в записи).

/** Кто и в каком запросе: попадает в каждую запись, сделанную внутри запроса. */
export interface LogContext {
  reqId?: string;
  userId?: number;
  accountId?: number;
}

const logContext = new AsyncLocalStorage<LogContext>();

/** Выполнить fn так, чтобы все записи журнала внутри несли этот контекст. */
export function runWithLogContext<T>(ctx: LogContext, fn: () => T): T {
  return logContext.run(ctx, fn);
}

/*
 * Новый объект на каждую запись: pino сливает в результат mixin поля самой
 * записи (Object.assign), и отдай мы хранилище контекста как есть, оно
 * обрастало бы полями чужих записей.
 */
export const logMixin = (): LogContext => ({ ...logContext.getStore() });

const level = process.env.LOG_LEVEL || 'info';

/*
 * Журнал в отдельной базе (задача #60722): stdout контейнера пропадает при
 * каждой выкладке. Без DATABASE_URL_LOGS всё как раньше — только stdout.
 * С ним — копия от LOG_DB_LEVEL (по умолчанию info) уходит пачками в
 * avateam_logs; stdout не меняется и остаётся основным выводом.
 */
const appLogs = initAppLogs(readAppLogsConfig(process.env));
const detachStandaloneShutdown = appLogs ? flushOnShutdown(appLogs) : () => undefined;

/** Entrypoints with a graceful lifecycle close logs last; scripts keep legacy signals. */
export function takeLogShutdownOwnership(): (timeoutMs: number) => Promise<void> {
  detachStandaloneShutdown();
  return (timeoutMs) => appLogs?.close(timeoutMs) ?? Promise.resolve();
}

/**
 * Журнал в базе включён. Контекст запроса (mixin) и UUID-номера запросов
 * включаются только вместе с ним: без DATABASE_URL_LOGS вывод в stdout
 * остаётся байт в байт прежним.
 */
export const appLogsEnabled = appLogs !== null;
const options: LoggerOptions = appLogsEnabled ? { level, mixin: logMixin } : { level };

/**
 * Базовый логгер. Уровень берётся из переменной окружения LOG_LEVEL
 * (по умолчанию 'info'). Вывод — JSON без transport/pino-pretty: так мы не тянем
 * лишних зависимостей и одинаково работаем в dev и production. Человекочитаемое
 * форматирование при желании включается пайпом `| pino-pretty` в dev-скрипте.
 */
export const logger: Logger = appLogs
  ? pino(options, multistream([
    { level, stream: destination({ dest: process.stdout.fd || 1 }) },
    { level: appLogs.config.minLevel, stream: appLogs.stream },
  ]))
  : pino(options);

/**
 * Фабрика дочерних логгеров, привязанных к модулю-источнику. Поле `module`
 * попадает в каждую запись и заменяет прежние строковые префиксы вида `[worker]`.
 *
 * @param module имя модуля (например, 'worker', 'sla', 'webhook', 'scenario')
 */
export function log(module: string): Logger {
  return logger.child({ module });
}
