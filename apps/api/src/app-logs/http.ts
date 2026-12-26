// Связка журнала с HTTP-слоем (server.ts).
//
// Номер запроса. pino-http по умолчанию нумерует запросы 1, 2, 3… с нуля на
// каждый запуск, и после выкладки номера повторяются — в журнале за месяц
// «запрос 17» встречался бы десятки раз. Берём UUID.
//
// Контекст. Записи модулей внутри обработчика (log('mail') и т. п.) не знали,
// в каком запросе и от чьего имени сделаны. Middleware ниже кладёт номер
// запроса, пользователя и аккаунт в контекст логгера — mixin logger.ts
// добавляет их в каждую запись.

import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import { runWithLogContext } from '../logger.js';
import { primaryAccountId } from '../primary-account.js';
import { createAppLogsRouter } from './routes.js';
import { appLogsRuntime, warnToStderr } from './runtime.js';

export function genReqId(req: IncomingMessage): string {
  const existing = (req as IncomingMessage & { id?: unknown }).id;
  return typeof existing === 'string' && existing ? existing : randomUUID();
}

/** Ставить после attachSession: пользователь уже известен. */
export function logContextMiddleware(req: Request, _res: Response, next: NextFunction): void {
  runWithLogContext({
    reqId: req.id === undefined ? undefined : String(req.id),
    userId: req.auth?.userId,
    accountId: req.auth?.accountId,
  }, next);
}

/** Роутер «Журнала приложения» поверх общего экземпляра журнала. */
export function appLogsRouter(): ReturnType<typeof createAppLogsRouter> {
  return createAppLogsRouter({
    db: () => appLogsRuntime()?.pool ?? null,
    primaryAccountId,
    retentionDays: () => appLogsRuntime()?.config.retentionDays ?? 0,
    minLevel: () => appLogsRuntime()?.config.minLevel ?? 'info',
    stats: () => appLogsRuntime()?.stats() ?? null,
    warn: warnToStderr,
  });
}
