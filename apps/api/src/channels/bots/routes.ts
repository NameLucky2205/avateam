/**
 * HTTP-поверхность ботов: управление (только владелец и администратор) и ответ
 * клиенту из карточки обращения. Монтируется под /api после requireAuth и после
 * защиты наблюдателя записи (app.use('/api/records/:id') в server.ts).
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireRole, viewerOf } from '../../auth/middleware.js';
import { log } from '../../logger.js';
import { can } from '../../permissions.js';
import { recordVisibleTo } from '../../records.js';
import { assertMayHandleTicket } from '../../helpdesk/rights.js';
import { recordTypeKey, replyToClient } from './reply.js';
import { addBot, changeToken, connectBot, disconnectBot, removeBot } from './service.js';
import { assertRouting, getBot, listBots, restoreTokenSnapshot, tokenSnapshotOf, updateBot } from './store.js';
import { channelBotAssigneeIdsSchema } from '../../security/bounded-array.js';
import { t } from '@avateam/shared';

export const channelBotsRouter: express.Router = express.Router();
const lg = log('channel-bots');

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction): void => { fn(req, res).catch(next); };
const admin = requireRole('owner', 'admin');

/**
 * Публичный адрес сервера, который платформа запомнит как адрес доставки.
 *
 * В бою — только из настройки: адрес из заголовка Host запроса подставил бы
 * в Telegram чужой хост, и туда ушла бы вся переписка клиентов вместе с
 * секретом. Без настройки — отказ (fail-closed), в разработке — адрес запроса.
 */
function baseUrl(req: Request): string {
  const configured = (process.env.APP_PUBLIC_URL || process.env.MAIL_OAUTH_REDIRECT_BASE || '').trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === 'production') {
    throw Object.assign(new Error('Не задан публичный адрес сервера: укажите APP_PUBLIC_URL в настройках сервера'), { status: 422 });
  }
  return `${req.protocol}://${req.get('host')}`;
}

const idOf = (req: Request): number => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw Object.assign(new Error('Некорректный номер'), { status: 400 });
  return id;
};

const greeting = z.string().trim().max(2000, 'Приветствие длиннее 2000 символов');
// Только символы, из которых состоят токены Telegram и MAX: перевод строки или
// пробел внутри ломает заголовок запроса, и текст такой ошибки содержал бы токен.
const tokenSchema = z.string().trim().min(20, 'Токен слишком короткий — скопируйте его целиком').max(400)
  .regex(/^[A-Za-z0-9:_.-]+$/, 'В токене лишние символы: скопируйте его целиком, без пробелов и переносов строк');
const refId = z.number().int().positive().nullable();
const createSchema = z.object({
  channel: z.enum(['telegram', 'max', 'whatsapp']),
  token: tokenSchema,
  teamId: refId.optional(),
  projectId: refId.optional(),
  assigneeIds: channelBotAssigneeIdsSchema.optional(),
  greeting: greeting.optional(),
});
const patchSchema = z.object({
  teamId: refId.optional(), projectId: refId.optional(), assigneeIds: channelBotAssigneeIdsSchema.optional(),
  greeting: greeting.optional(), isActive: z.boolean().optional(),
  /** Новый токен того же бота (после отзыва старого). */
  token: tokenSchema.optional(),
})
  .refine((p) => Object.keys(p).length > 0, 'Нечего менять');
const connectSchema = z.object({ force: z.boolean().optional() });
const replySchema = z.object({
  operationId: z.string().uuid().optional(),
  sourceActionId: z.number().int().positive().safe().optional(),
  text: z.string().trim().min(1, 'Пустой ответ').max(8000, 'Ответ длиннее 8000 символов'),
});

channelBotsRouter.get('/channel-bots', admin, wrap(async (_req, res) => res.json(await listBots())));

channelBotsRouter.post('/channel-bots', admin, wrap(async (req, res) => {
  const input = createSchema.parse(req.body);
  const bot = await addBot({
    channel: input.channel, token: input.token, greeting: input.greeting ?? '',
    teamId: input.teamId ?? null, projectId: input.projectId ?? null, assigneeIds: input.assigneeIds ?? [],
  });
  lg.info({ actorId: req.auth!.userId, botId: bot.id, channel: bot.channel, username: bot.username }, 'бот добавлен');
  res.status(201).json(bot);
}));

channelBotsRouter.patch('/channel-bots/:id', admin, wrap(async (req, res) => {
  const id = idOf(req);
  const { token, ...patch } = patchSchema.parse(req.body);
  if (!(await getBot(id))) return res.status(404).json({ error: t('Бот не найден') });
  const hasPatch = Object.keys(patch).length > 0;
  // Проверяем все настройки маршрутизации ДО смены токена и переподключения вебхука (#724),
  // чтобы ошибка 400 отклоняла запрос атомарно и не оставляла частично сохранённый токен.
  if (hasPatch) await assertRouting(patch);
  const previousSnapshot = token && hasPatch ? await tokenSnapshotOf(id) : null;
  if (token) {
    await changeToken(id, token, baseUrl(req));
    lg.info({ actorId: req.auth!.userId, botId: id }, 'токен бота заменён');
  }
  if (!hasPatch) return res.json(await getBot(id));
  try {
    const bot = await updateBot(id, patch);
    return res.json(bot);
  } catch (error: unknown) {
    if (previousSnapshot) {
      await restoreTokenSnapshot(id, previousSnapshot)
        .catch((restoreError: unknown) => lg.error({ err: restoreError, botId: id }, 'не удалось откатить токен бота после сбоя обновления'));
    }
    throw error;
  }
}));

channelBotsRouter.post('/channel-bots/:id/connect', admin, wrap(async (req, res) => {
  const { force } = connectSchema.parse(req.body ?? {});
  const id = idOf(req);
  const bot = await connectBot(id, baseUrl(req), force === true);
  // Подключение с подтверждением отрезает другую систему — это должно оставлять след.
  lg.info({ actorId: req.auth!.userId, botId: id, force: force === true }, 'бот подключён к приёму');
  res.json(bot);
}));

channelBotsRouter.post('/channel-bots/:id/disconnect', admin, wrap(async (req, res) => {
  const id = idOf(req);
  const bot = await disconnectBot(id, baseUrl(req));
  lg.info({ actorId: req.auth!.userId, botId: id }, 'приём у бота отключён');
  res.json(bot);
}));

channelBotsRouter.delete('/channel-bots/:id', admin, wrap(async (req, res) => {
  const id = idOf(req);
  if (!(await getBot(id))) return res.status(404).json({ error: t('Бот не найден') });
  await removeBot(id, baseUrl(req));
  lg.info({ actorId: req.auth!.userId, botId: id }, 'бот удалён');
  return res.json({ ok: true });
}));

/**
 * Ответить клиенту в мессенджер: сотрудник с правом правки обращения; у
 * обращения с исполнителем — только он и owner/admin (helpdesk/rights.ts).
 */
channelBotsRouter.post('/records/:id/client-reply', wrap(async (req, res) => {
  const id = idOf(req);
  const viewer = viewerOf(req);
  // Внешняя учётка (клиент с кабинетом) не пишет клиентам от имени бота поддержки.
  if (!viewer.isStaff) return res.status(403).json({ error: t('Отвечать клиентам могут только сотрудники') });
  if (!(await recordVisibleTo(id, viewer))) return res.status(404).json({ error: t('Запись не найдена') });
  const typeKey = await recordTypeKey(id);
  if (!typeKey || !(await can(typeKey, req.auth!.role, 'edit'))) {
    return res.status(403).json({ error: t('Недостаточно прав: отвечать клиенту может тот, кто вправе править обращение') });
  }
  await assertMayHandleTicket(id, { userId: viewer.userId, role: req.auth!.role });
  const { text, operationId, sourceActionId } = replySchema.parse(req.body);
  return res.status(201).json(await replyToClient(id, text, req.auth!.userId, operationId, sourceActionId));
}));
