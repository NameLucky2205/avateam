import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  CHANNELS,
  ingestInbound,
  isChannel,
  type Channel,
  type InboundMessage,
} from './inbound.js';
import { channelStatuses } from './status.js';
import { collectChannelHealth } from './health.js';
import { requireAuth, requireRole, viewerOf } from '../auth/middleware.js';
import { communicationQueueDetail, listCommunicationQueue } from './communication-queue.js';
import { handleCommunication } from './communication-handling.js';
import { callRecordingFor, processDueCallRecordings, retryCallRecording } from './call-recordings.js';
import { callBackAvailability, startCallBack } from './call-back.js';
import { makeLimiter } from '../security/rate-limit.js';
import { clientIp, recordAuthEvent } from '../security/login-guard.js';
import { sendStoredFile } from '../files/send-stored.js';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { isRecordAuditor } from '../records.js';
import { log } from '../logger.js';
import { t } from '@avateam/shared';

const lgAudit = log('audit');

/**
 * HTTP-поверхность омниканального inbound-роутера.
 * Монтируется в server.ts через `app.use('/api', channelsRouter)`.
 */

export const channelsRouter: express.Router = express.Router();

/** Пробрасывает ошибки async-обработчика в Express `next`. */
const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };

// --- Схемы валидации ----------------------------------------------------

const fromSchema = z.object({
  name: z.string().min(1).optional(),
  email: z.string().email().optional(),
  phone: z.string().min(1).max(100).optional(),
  handle: z.string().min(1).optional(),
});

const channelSchema = z.enum(CHANNELS as unknown as [Channel, ...Channel[]]);

/** Тело для POST /inbound/:channel — канал берётся из пути. */
const inboundBodySchema = z.object({
  externalId: z.string().min(1),
  from: fromSchema,
  subject: z.string().optional(),
  text: z.string().min(1),
});

/** Тело для POST /inbound/simulate — полное InboundMessage. */
const simulateSchema = inboundBodySchema.extend({
  channel: channelSchema,
});

// --- Маршруты -----------------------------------------------------------

/**
 * GET /channels/status — подключён ли каждый канал, последнее входящее и ошибка.
 *
 * Доступен только сотрудникам (GitLab #298): точки состояния у фильтра журнала
 * нужны оператору, а внешним клиентам портала внутренние статусы каналов не
 * показываем. Значений переменных окружения и токенов тут нет и быть не может:
 * только факт настройки, имена переменных, адрес приёма и текст ошибки платформы без секретов.
 */
channelsRouter.get(
  '/channels/status',
  requireAuth,
  wrap(async (req, res) => {
    if (!viewerOf(req).isStaff) {
      res.status(403).json({ error: t('Доступно сотрудникам') });
      return;
    }
    res.json(channelStatuses(await collectChannelHealth()));
  })
);

/*
 * Ручной приём «от клиента» — только владельцу и администратору.
 *
 * Было: оба маршрута ниже были открыты любой роли после входа, и рядовой
 * сотрудник мог дописать сообщение «от клиента» в чужое обращение — от имени
 * любого контакта и в любом канале. Настоящие сообщения приходят вебхуками
 * (server.ts: /api/inbound/<канал>/webhook и /api/inbound/bot/:id), а не сюда.
 */
const onlyAdmins = requireRole('owner', 'admin');

const queueQuerySchema = z.object({
  channel: channelSchema.optional(),
  status: z.enum(['all', 'needs_reply', 'in_progress', 'handled']).default('all'),
  direction: z.enum(['in', 'out']).optional(),
  botId: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  teamId: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  search: z.string().trim().max(200).optional(),
  from: z.string().max(40).refine((v) => Number.isFinite(Date.parse(v)), 'Неверная дата начала').optional(),
  to: z.string().max(40).refine((v) => Number.isFinite(Date.parse(v)), 'Неверная дата окончания').optional(),
  response: z.enum(['answered', 'unanswered', 'unknown', 'queued', 'failed']).optional(),
  outcome: z.enum(['answered', 'missed', 'not_answered', 'unknown']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(1000000).default(0),
});
const queueActionId = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const handlingSchema = z.object({
  state: z.enum(['needs_reply', 'in_progress', 'handled']), note: z.string().max(2000).optional(),
});

channelsRouter.get('/inbound/queue', requireAuth, wrap(async (req, res) => {
  const query = queueQuerySchema.parse(req.query);
  if (query.from && query.to && Date.parse(query.from) > Date.parse(query.to)) {
    res.status(400).json({ error: t('Начало периода должно быть не позже окончания') }); return;
  }
  res.json(await listCommunicationQueue(viewerOf(req), query));
}));
channelsRouter.get('/inbound/queue/:actionId', requireAuth, wrap(async (req, res) => {
  res.json(await communicationQueueDetail(viewerOf(req), queueActionId.parse(req.params.actionId)));
}));
/*
 * Запись разговора (GitLab #289). Файл отдаётся из закрытого хранилища только
 * сотруднику, который видит запись со звонком; ссылки АТС наружу нет.
 */
const RECORDING_REFUSAL = { none: 'Запись разговора не велась', pending: 'Запись разговора ещё не получена из АТС',
  failed: 'Запись разговора не удалось получить из АТС' } as const;
channelsRouter.get('/inbound/calls/:actionId/recording', requireAuth, wrap(async (req, res) => {
  const actionId = queueActionId.parse(req.params.actionId);
  const access = await callRecordingFor(viewerOf(req), actionId);
  if (access.kind === 'missing') { res.status(404).json({ error: t('Звонок не найден') }); return; }
  if (access.kind === 'forbidden') { res.status(403).json({ error: t('Нет доступа к записи разговора') }); return; }
  if (access.kind === 'unavailable') {
    const error = access.status === 'expired'
      ? t('Запись разговора удалена по истечении срока хранения')
      : RECORDING_REFUSAL[access.status];
    res.status(409).json({ error, status: access.status });
    return;
  }
  const ip = clientIp(req);
  const userId = req.auth!.userId;
  const accountId = req.auth!.accountId;
  lgAudit.info({ event: 'call_recording.played', userId, accountId, actionId, ip }, 'прослушана запись разговора');
  await recordAuthEvent('call_recording_played', {
    login: req.auth!.login ?? '',
    ip,
    accountId,
    userAgent: req.headers['user-agent'] ?? null,
    details: { userId, actionId },
  });
  res.setHeader('Content-Type', access.mimeType);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  sendStoredFile(res, access.storageKey);
}));
/*
 * Ручной повтор записи «не удалось получить». Права те же, что на прослушивание,
 * но без роли «аудитор»: повтор тратит запросы к АТС. Частота ограничена.
 */
channelsRouter.post('/inbound/calls/:actionId/recording/retry', requireAuth, makeLimiter(60_000, 10), wrap(async (req, res) => {
  const viewer = viewerOf(req); const actionId = queueActionId.parse(req.params.actionId);
  const access = await callRecordingFor(viewer, actionId);
  if (access.kind === 'missing') { res.status(404).json({ error: t('Звонок не найден') }); return; }
  if (access.kind === 'forbidden') { res.status(403).json({ error: t('Нет доступа к записи разговора') }); return; }
  const actionRow = (await pool.query<{ recordId: number }>(
    `SELECT a.record_id AS "recordId"
       FROM record_actions a JOIN records r ON r.id = a.record_id
      WHERE r.account_id = $1 AND a.id = $2`,
    [await accountId(), actionId],
  )).rows[0];
  if (actionRow && (await isRecordAuditor(Number(actionRow.recordId), viewer.userId))) {
    res.status(403).json({ error: t('Роль «наблюдатель» на этой записи — доступно только чтение') }); return;
  }
  if (access.kind !== 'unavailable' || access.status !== 'failed' || !(await retryCallRecording(actionId))) {
    res.status(409).json({ error: t('Повтор не нужен: запись уже получена, ещё ожидается или не велась') }); return;
  }
  res.status(202).json({ ok: true, status: 'pending' });
  // Скачивание — после ответа: оно идёт до двух минут. Не получится здесь — подхватит фоновый прогон.
  void processDueCallRecordings().catch(() => undefined);
}));

/*
 * Звонок клиенту из карточки (GitLab #290). Номер идёт в теле запроса, не в
 * адресе: адреса попадают в журнал HTTP. Частота ограничена — каждый вызов
 * заставляет звонить настоящий телефон.
 */
const callBackAvailabilityQuery = z.object({
  recordId: queueActionId.optional(),
});
const callBackSchema = z.object({
  recordId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), phone: z.string().trim().min(1).max(60),
});
channelsRouter.get('/inbound/calls/availability', requireAuth, wrap(async (req, res) => {
  const { recordId } = callBackAvailabilityQuery.parse(req.query);
  res.json(await callBackAvailability(viewerOf(req), recordId));
}));
channelsRouter.post('/inbound/calls/callback', requireAuth, makeLimiter(60_000, 10), wrap(async (req, res) => {
  const input = callBackSchema.parse(req.body);
  try {
    const started = await startCallBack(viewerOf(req), input);
    res.status(202).json({ ok: true, extension: started.extension });
  } catch (error) {
    // Общий обработчик прячет текст отказов 5xx; «АТС недоступна» человек должен увидеть.
    if ((error as { status?: number }).status !== 502) throw error;
    res.status(502).json({ error: (error as Error).message });
  }
}));
channelsRouter.post('/inbound/queue/:actionId/handling', requireAuth, wrap(async (req, res) => {
  const input = handlingSchema.parse(req.body);
  res.json(await handleCommunication(viewerOf(req), queueActionId.parse(req.params.actionId), input.state, input.note));
}));

/**
 * Симуляция — инструмент разработки: на боевом её нет (404 любой роли).
 * NODE_ENV читается на каждый запрос, а не при загрузке модуля.
 */
function notInProduction(req: Request, res: Response, next: NextFunction): void {
  if (process.env.NODE_ENV === 'production') {
    res.status(404).json({ error: t('Маршрут не найден: {v0} {v1}', { v0: req.method, v1: req.originalUrl.split('?')[0] }) });
    return;
  }
  next();
}

/**
 * POST /inbound/simulate — принять полное InboundMessage из тела (для тестов).
 * Объявлен ДО /inbound/:channel: иначе тот перехватывал его как «канал simulate»
 * и отвечал 400, и симуляция не работала нигде.
 */
channelsRouter.post(
  '/inbound/simulate',
  notInProduction,
  onlyAdmins,
  wrap(async (req, res) => {
    const msg = simulateSchema.parse(req.body) satisfies InboundMessage;
    const result = await ingestInbound(msg);
    return res.status(201).json(result);
  })
);

/**
 * POST /inbound/:channel — принять входящее сообщение в указанном канале.
 * Канал валидируется по белому списку; тело — externalId/from/subject?/text.
 */
channelsRouter.post(
  '/inbound/:channel',
  onlyAdmins,
  wrap(async (req, res) => {
    const channel = String(req.params.channel);
    if (!isChannel(channel)) {
      return res
        .status(400)
        .json({ error: t('Неизвестный канал «{v0}»', { v0: channel }), allowed: CHANNELS });
    }
    const body = inboundBodySchema.parse(req.body);
    const msg: InboundMessage = { channel, ...body };
    const result = await ingestInbound(msg);
    return res.status(201).json(result);
  })
);
