import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireRole, viewerOf } from '../auth/middleware.js';
import {
  listWebhooks, createWebhook, updateWebhook, deleteWebhook, getWebhookSecret,
} from './model.js';
import { deliverWebhook } from './delivery.js';
import { listWebhookDeliveries, resetWebhookFailures } from './deliveries.js';
import { webhookEventsSchema } from '../security/bounded-array.js';
import { t } from '@avateam/shared';

// HTTP-поверхность управления исходящими вебхуками. Монтируется в server.ts ПОД
// общим requireAuth-гейтом; сам роутер дополнительно требует роль owner/admin
// (настройка интеграций — административное действие). Viewer берётся из req.auth.

export const webhooksRouter: express.Router = express.Router();

/** Пробрасывает ошибки async-обработчика в Express `next`. */
const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };


// Все управляющие роуты требуют owner/admin.
webhooksRouter.use('/webhooks', requireRole('owner', 'admin'));

const createSchema = z.object({
  name: z.string().min(1).max(200),
  url: z.string().min(1).max(2048),
  events: webhookEventsSchema.default([]),
});

const updateSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    url: z.string().min(1).max(2048).optional(),
    events: webhookEventsSchema.optional(),
    active: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'Нужно хотя бы одно поле для обновления' });

/** Распарсить и провалидировать :id из пути. Бросает 400 при мусоре. */
function parseId(raw: string | undefined): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw Object.assign(new Error('Некорректный id'), { status: 400 });
  }
  return id;
}

// GET /webhooks — список вебхуков аккаунта (без секретов).
webhooksRouter.get('/webhooks', wrap(async (req, res) => {
  res.json(await listWebhooks(viewerOf(req)));
}));

// GET /webhooks/:id/deliveries — журнал последних доставок вебхука (account-scoped).
webhooksRouter.get('/webhooks/:id/deliveries', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  res.json(await listWebhookDeliveries(viewerOf(req), id));
}));

// POST /webhooks — создать вебхук. Секрет возвращается ОДИН раз в ответе.
webhooksRouter.post('/webhooks', wrap(async (req, res) => {
  const input = createSchema.parse(req.body ?? {});
  res.status(201).json(await createWebhook(viewerOf(req), input));
}));

// PATCH /webhooks/:id — частичное обновление (имя/url/события/active).
webhooksRouter.patch('/webhooks/:id', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const patch = updateSchema.parse(req.body ?? {});
  res.json(await updateWebhook(viewerOf(req), id, patch));
}));

// DELETE /webhooks/:id — удалить вебхук.
webhooksRouter.delete('/webhooks/:id', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  await deleteWebhook(viewerOf(req), id);
  res.json({ ok: true });
}));

// POST /webhooks/:id/test — отправить тестовое событие 'ping' на этот вебхук
// (синхронно, чтобы вернуть результат доставки в UI). При успешной доставке
// снимает авто-отключение и обнуляет счётчик сбоев (#490).
webhooksRouter.post('/webhooks/:id/test', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const webhook = await getWebhookSecret(viewerOf(req), id);
  if (!webhook) return res.status(404).json({ error: t('Вебхук не найден') });
  const delivered = await deliverWebhook(webhook, 'ping', {
    message: 'Team ERP webhook test',
    sentAt: new Date().toISOString(),
  });
  if (delivered) {
    await resetWebhookFailures(id, req.auth?.accountId);
  }
  res.json({ delivered });
}));
