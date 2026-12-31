// HTTP-маршруты базы знаний: «Ознакомлен», наборы новичка (#438) и «Помогло» / «Устарело» (#439).
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import {
  acknowledgePage,
  assignOnboardingPack,
  createOnboardingPack,
  deleteOnboardingPack,
  getKbFeedbackStats,
  getPageAcknowledgements,
  getPageEngagement,
  getPageFeedback,
  KB_FEEDBACK_KINDS,
  listOnboardingPacks,
  MAX_ACK_USERS,
  MAX_NOTE_LEN,
  MAX_PACK_PAGES,
  MAX_PACK_TITLE_LEN,
  MAX_ROLE_KEY_LEN,
  requestPageAcknowledgements,
  resolveArticleFeedback,
  submitArticleFeedback,
  updateOnboardingPack,
} from '../knowledge/engagement.js';
import { createApiRouter, recordIdSchema, wrap } from './shared.js';

export const kbEngagementRouter = createApiRouter();

const requestAckSchema = z.object({
  userIds: z.array(recordIdSchema).min(1, 'Выберите хотя бы одного сотрудника').max(MAX_ACK_USERS),
  note: z.string().trim().max(MAX_NOTE_LEN).optional(),
  mode: z.enum(['add', 'new_revision']).optional(),
}).strict();

const ackBodySchema = z.object({
  requestId: recordIdSchema.optional(),
}).strict();

const feedbackSchema = z.object({
  kind: z.enum(KB_FEEDBACK_KINDS),
  comment: z.string().trim().max(MAX_NOTE_LEN).optional(),
}).strict();

const statsQuerySchema = z.object({
  space: z.enum(['wiki', 'helpdesk', 'all']).default('all'),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const createPackSchema = z.object({
  roleKey: z.string().trim().min(1, 'Укажите роль').max(MAX_ROLE_KEY_LEN),
  title: z.string().trim().min(1, 'Укажите название набора').max(MAX_PACK_TITLE_LEN),
  pageIds: z.array(recordIdSchema).max(MAX_PACK_PAGES).default([]),
}).strict();

const updatePackSchema = z.object({
  roleKey: z.string().trim().min(1).max(MAX_ROLE_KEY_LEN).optional(),
  title: z.string().trim().min(1).max(MAX_PACK_TITLE_LEN).optional(),
  pageIds: z.array(recordIdSchema).max(MAX_PACK_PAGES).optional(),
}).strict().refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Нечего менять' });

const assignPackSchema = z.object({
  userIds: z.array(recordIdSchema).min(1, 'Выберите хотя бы одного сотрудника').max(MAX_ACK_USERS),
  note: z.string().trim().max(MAX_NOTE_LEN).optional(),
}).strict();

kbEngagementRouter.get('/kb/pages/:id/engagement', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await getPageEngagement(id, viewerOf(req)));
}));

kbEngagementRouter.get('/kb/pages/:id/acknowledgements', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await getPageAcknowledgements(id, viewerOf(req)));
}));

kbEngagementRouter.post('/kb/pages/:id/acknowledgements', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const body = requestAckSchema.parse(req.body ?? {});
  res.status(201).json(await requestPageAcknowledgements(id, body, viewerOf(req)));
}));

kbEngagementRouter.post('/kb/pages/:id/acknowledge', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const body = ackBodySchema.parse(req.body ?? {});
  res.json(await acknowledgePage(id, viewerOf(req), body.requestId));
}));

kbEngagementRouter.get('/kb/pages/:id/feedback', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await getPageFeedback(id, viewerOf(req)));
}));

kbEngagementRouter.post('/kb/pages/:id/feedback', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const body = feedbackSchema.parse(req.body ?? {});
  res.status(201).json(await submitArticleFeedback(id, body, viewerOf(req)));
}));

// Статический маршрут stats регистрируем до параметрического :id.
kbEngagementRouter.get('/kb/feedback/stats', wrap(async (req, res) => {
  const q = statsQuerySchema.parse(req.query);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await getKbFeedbackStats(viewerOf(req), q));
}));

kbEngagementRouter.post('/kb/feedback/:id/resolve', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  res.json(await resolveArticleFeedback(id, viewerOf(req)));
}));

kbEngagementRouter.get('/kb/onboarding-packs', wrap(async (req, res) => {
  const roleKey = typeof req.query.roleKey === 'string' ? req.query.roleKey.trim() : undefined;
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await listOnboardingPacks(viewerOf(req), { roleKey: roleKey || undefined }));
}));

kbEngagementRouter.post('/kb/onboarding-packs', wrap(async (req, res) => {
  const body = createPackSchema.parse(req.body ?? {});
  res.status(201).json(await createOnboardingPack(body, viewerOf(req)));
}));

kbEngagementRouter.patch('/kb/onboarding-packs/:id', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const body = updatePackSchema.parse(req.body ?? {});
  res.json(await updateOnboardingPack(id, body, viewerOf(req)));
}));

kbEngagementRouter.delete('/kb/onboarding-packs/:id', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  res.json(await deleteOnboardingPack(id, viewerOf(req)));
}));

kbEngagementRouter.post('/kb/onboarding-packs/:id/assign', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const body = assignPackSchema.parse(req.body ?? {});
  res.status(201).json(await assignOnboardingPack(id, body, viewerOf(req)));
}));
