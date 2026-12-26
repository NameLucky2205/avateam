// HTTP-маршруты «Входящие разработки» (intake/triage, GitLab #354, #157).

import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import {
  acceptIntakeRecord,
  listDevIntake,
  listIntakeDuplicates,
  mergeDuplicateIntakeRecord,
  rejectableIntakeIds,
  rejectIntakeRecord,
  restoreIntakeRecord,
  snoozeIntakeRecord,
} from '../dev/intake.js';
import { getIntakeDuty, saveIntakeDuty } from '../dev/intake-duty.js';
import { boundedArray } from '../security/bounded-array.js';
import { devBacklogRouter } from './dev-backlog-routes.js';
import { createApiRouter, wrap } from './shared.js';

export const devIntakeRouter = createApiRouter();
// «Бэклог» — следующий шаг после «Разбора» (GitLab #380).
devIntakeRouter.use(devBacklogRouter);

const positiveId = z.coerce.number().int().positive();
const dutyUserIdsSchema = boundedArray(z.number().int().positive(), 100);

const listQuerySchema = z.object({
  tab: z.enum(['open', 'snoozed', 'rejected']).optional(),
  projectId: z.coerce.number().int().positive().optional(),
  // Проекты выбранного продукта через запятую; «0» — продукт без проектов (пустой ответ).
  projectIds: z.string().max(8000).regex(/^\d+(,\d+)*$/).optional()
    .transform((v) => v?.split(',').map(Number).filter((id) => id > 0)),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  hasWaitingTickets: z.enum(['1', 'true', '0', 'false']).optional()
    .transform((v) => v === '1' || v === 'true'),
});

const dutyQuerySchema = z.object({
  projectId: z.coerce.number().int().min(0).optional(),
});

const dutyBodySchema = z.object({
  projectId: z.coerce.number().int().min(0).nullable().optional(),
  userIds: dutyUserIdsSchema,
}).strict();

const acceptBodySchema = z.object({
  boardId: z.coerce.number().int().positive().optional(),
  columnId: z.coerce.number().int().positive().optional(),
  priority: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  severity: z.string().trim().min(1).max(40).optional(),
  area: z.string().trim().min(1).max(120).optional(),
  module: z.string().trim().min(1).max(120).optional(),
  assigneeId: z.coerce.number().int().positive().optional(),
  reason: z.string().max(4000).optional(),
}).strict();

const snoozeBodySchema = z.object({
  snoozedUntil: z.string().trim().max(64).nullable().optional(),
  waitAuthorReply: z.boolean().optional(),
  reason: z.string().max(4000).optional(),
}).strict();

const rejectCheckQuerySchema = z.object({
  ids: z.string().max(4000).regex(/^\d+(,\d+)*$/).transform((v) => v.split(',').map(Number))
    .refine((ids) => ids.length <= 200 && ids.every((id) => id > 0 && Number.isSafeInteger(id)), 'Не больше 200 задач за раз'),
});

const mergeBodySchema = z.object({
  targetRecordId: z.coerce.number().int().positive(),
  reason: z.string().max(4000).optional(),
}).strict();

// Статический маршрут /dev/intake/duty регистрируем до параметрических /dev/intake/:id/*.
devIntakeRouter.get('/dev/intake/duty', wrap(async (req, res) => {
  const query = dutyQuerySchema.parse(req.query);
  res.json(await getIntakeDuty(query.projectId ?? 0, viewerOf(req)));
}));

devIntakeRouter.put('/dev/intake/duty', wrap(async (req, res) => {
  const body = dutyBodySchema.parse(req.body ?? {});
  res.json(await saveIntakeDuty(body, viewerOf(req)));
}));

// На какие из остальных задач прогона у человека есть право: окно отклонения обещает только их.
devIntakeRouter.get('/dev/intake/reject-check', wrap(async (req, res) => {
  const { ids } = rejectCheckQuerySchema.parse(req.query);
  res.json({ allowedIds: await rejectableIntakeIds(ids, viewerOf(req)) });
}));

devIntakeRouter.get('/dev/intake', wrap(async (req, res) => {
  const query = listQuerySchema.parse(req.query);
  res.json(await listDevIntake(query, viewerOf(req)));
}));

devIntakeRouter.get('/dev/intake/:id/duplicates', wrap(async (req, res) => {
  const id = positiveId.parse(req.params.id);
  const candidates = await listIntakeDuplicates(id, viewerOf(req));
  res.json({ recordId: id, candidates });
}));

devIntakeRouter.post('/dev/intake/:id/accept', wrap(async (req, res) => {
  const id = positiveId.parse(req.params.id);
  const body = acceptBodySchema.parse(req.body ?? {});
  res.json(await acceptIntakeRecord(id, body, viewerOf(req)));
}));

devIntakeRouter.post('/dev/intake/:id/snooze', wrap(async (req, res) => {
  const id = positiveId.parse(req.params.id);
  const body = snoozeBodySchema.parse(req.body ?? {});
  res.json(await snoozeIntakeRecord(id, body, viewerOf(req)));
}));

devIntakeRouter.post('/dev/intake/:id/reject', wrap(async (req, res) => {
  const id = positiveId.parse(req.params.id);
  // Поля разбирает сервис — после видимости и права: чужой задаче отвечаем 404, а не ошибкой ввода.
  res.json(await rejectIntakeRecord(id, req.body ?? {}, viewerOf(req)));
}));

devIntakeRouter.post('/dev/intake/:id/restore', wrap(async (req, res) => {
  res.json(await restoreIntakeRecord(positiveId.parse(req.params.id), viewerOf(req)));
}));

devIntakeRouter.post('/dev/intake/:id/merge-duplicate', wrap(async (req, res) => {
  const id = positiveId.parse(req.params.id);
  const body = mergeBodySchema.parse(req.body ?? {});
  res.json(await mergeDuplicateIntakeRecord(id, body, viewerOf(req)));
}));
