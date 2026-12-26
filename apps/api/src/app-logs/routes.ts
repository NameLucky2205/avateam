// «Настройки → Журнал приложения»: чтение базы логов для владельца и
// администратора.
//
// Права проверяются здесь же, а не только при монтировании: журнал содержит
// адреса запросов, номера пользователей и тексты ошибок, и роутер, случайно
// смонтированный без гейта, не должен раздавать его всем.
//
// Аккаунты. База логов общая на процесс, а аккаунтов на сервере несколько.
// Администратор основного аккаунта — оператор системы: видит всё, включая
// записи фоновых задач без аккаунта. Администратор любого другого — только
// записи своего аккаунта.

import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireRole } from '../auth/middleware.js';
import { LOG_LEVELS, isLogLevelName } from './config.js';
import type { BatcherStats } from './batcher.js';
import { listLogModules, queryAppLogs, type LogsDb } from './store.js';
import { t } from '@avateam/shared';

export interface AppLogsRouterDeps {
  /** Пул базы логов; null — журнал в базе не подключён. */
  db: () => LogsDb | null;
  primaryAccountId: () => Promise<number>;
  retentionDays: () => number;
  minLevel: () => string;
  stats: () => BatcherStats | null;
  warn: (message: string) => void;
}

export const MAX_PAGE = 200;
const DEFAULT_PAGE = 100;
const MODULES_WINDOW_DAYS = 30;

const NOT_CONFIGURED = 'Журнал приложения не подключён: на сервере не задан DATABASE_URL_LOGS';
const UNAVAILABLE = 'База журнала сейчас недоступна, попробуйте позже';

/** Курсор наружу — непрозрачная строка: base64url от «время|id». */
export function encodeCursor(cursor: { ts: string; id: number }): string {
  return Buffer.from(`${cursor.ts}|${cursor.id}`, 'utf8').toString('base64url');
}

export function decodeCursor(raw: string): { ts: string; id: number } | null {
  const text = Buffer.from(raw, 'base64url').toString('utf8');
  const sep = text.lastIndexOf('|');
  if (sep < 0) return null;
  const ts = text.slice(0, sep);
  const id = Number(text.slice(sep + 1));
  if (Number.isNaN(Date.parse(ts)) || !Number.isSafeInteger(id) || id <= 0) return null;
  return { ts: new Date(ts).toISOString(), id };
}

const dateParam = z.string().trim().max(40)
  .refine((s) => !Number.isNaN(Date.parse(s)), 'Неверная дата')
  .transform((s) => new Date(s));

const listQuerySchema = z.object({
  level: z.string().trim().toLowerCase()
    .refine(isLogLevelName, 'Неизвестный уровень: допустимы trace, debug, info, warn, error, fatal')
    .optional(),
  module: z.string().trim().max(100).optional(),
  q: z.string().trim().max(200).optional(),
  reqId: z.string().trim().max(100).optional(),
  from: dateParam.optional(),
  to: dateParam.optional(),
  cursor: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE).default(DEFAULT_PAGE),
}).strict();

type ListQuery = z.infer<typeof listQuerySchema>;

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

/** Пустые параметры (`?module=`) — то же, что их отсутствие. */
function withoutEmpty(query: Request['query']): Record<string, unknown> {
  return Object.fromEntries(Object.entries(query).filter(([, v]) => v !== '' && v !== undefined));
}

function firstIssue(err: z.ZodError): string {
  const issue = err.issues[0];
  if (!issue) return 'Неверные параметры';
  if (issue.code === 'unrecognized_keys') return `Неизвестный параметр: ${issue.keys.join(', ')}`;
  const field = issue.path.join('.');
  return field ? `${field}: ${issue.message}` : issue.message;
}

/** Чей журнал смотрит человек: undefined — весь (основной аккаунт). */
async function scopeAccount(req: Request, deps: AppLogsRouterDeps): Promise<number | undefined> {
  const own = req.auth!.accountId;
  return own === (await deps.primaryAccountId()) ? undefined : own;
}

export function createAppLogsRouter(deps: AppLogsRouterDeps): express.Router {
  const router = express.Router();
  router.use(requireRole('owner', 'admin'));

  router.get('/status', (_req, res) => {
    const stats = deps.stats();
    res.json({
      configured: deps.db() !== null,
      minLevel: deps.minLevel(),
      retentionDays: deps.retentionDays(),
      queued: stats?.queued ?? 0,
      dropped: stats?.dropped ?? 0,
      failing: stats?.failing ?? false,
    });
  });

  router.get('/modules', wrap(async (req, res) => {
    const db = deps.db();
    if (!db) { res.status(503).json({ error: NOT_CONFIGURED }); return; }
    const accountId = await scopeAccount(req, deps);
    try {
      res.json(await listLogModules(db, MODULES_WINDOW_DAYS, accountId));
    } catch (err) {
      deps.warn(`журнал приложения: не удалось прочитать модули: ${err instanceof Error ? err.message : String(err)}`);
      res.status(503).json({ error: UNAVAILABLE });
    }
  }));

  router.get('/', wrap(async (req, res) => {
    const parsed = listQuerySchema.safeParse(withoutEmpty(req.query));
    if (!parsed.success) { res.status(400).json({ error: firstIssue(parsed.error) }); return; }
    const query: ListQuery = parsed.data;
    const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
    if (cursor === null) { res.status(400).json({ error: t('cursor: неверный курсор, откройте журнал заново') }); return; }
    if (query.from && query.to && query.from >= query.to) {
      res.status(400).json({ error: t('Начало периода должно быть раньше конца') });
      return;
    }

    const db = deps.db();
    if (!db) { res.status(503).json({ error: NOT_CONFIGURED }); return; }
    const accountId = await scopeAccount(req, deps);
    try {
      const page = await queryAppLogs(db, {
        minLevel: query.level && isLogLevelName(query.level) ? LOG_LEVELS[query.level] : undefined,
        module: query.module,
        text: query.q,
        reqId: query.reqId,
        from: query.from,
        to: query.to,
        accountId,
        cursor,
        limit: query.limit,
      });
      res.json({ items: page.items, nextCursor: page.nextCursor ? encodeCursor(page.nextCursor) : null });
    } catch (err) {
      deps.warn(`журнал приложения: не удалось прочитать журнал: ${err instanceof Error ? err.message : String(err)}`);
      res.status(503).json({ error: UNAVAILABLE });
    }
  }));

  return router;
}
