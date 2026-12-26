// HTTP-маршруты экрана «Замыслы» (GitLab #399, Figma 461:5596).
// Монтируется в server.ts за requireAuth + runWithAccount + sectionGate (/dev/*).
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import {
  addDevIdeaComment,
  addDevIdeaOption,
  createDevIdea,
  decideDevIdea,
  listDevIdeas,
  MAX_IDEA_COMMENT_LEN,
  MAX_IDEA_TITLE_LEN,
  toggleDevIdeaVote,
  updateDevIdea,
} from '../dev/ideas.js';
import { createApiRouter, recordIdSchema, wrap } from './shared.js';
import { t } from '@avateam/shared';

export const devIdeasRouter = createApiRouter();

const createIdeaSchema = z.object({
  projectId: recordIdSchema,
  title: z.string().trim().min(1, 'Укажите название замысла').max(MAX_IDEA_TITLE_LEN),
  summary: z.string().trim().max(600).optional(),
  problem: z.string().trim().max(4000).optional(),
  audience: z.string().trim().max(500).optional(),
  audienceNote: z.string().trim().max(300).optional(),
  successCriteria: z.string().trim().max(2000).optional(),
  sourceLabel: z.string().trim().max(200).optional(),
  estimateHint: z.string().trim().max(80).optional(),
  status: z.enum(['draft', 'discussing', 'ready']).optional(),
  options: z.array(z.object({
    title: z.string().trim().min(1).max(240),
    details: z.string().trim().max(600).optional(),
    estimateHint: z.string().trim().max(80).optional(),
  }).strict()).max(12).optional(),
}).strict();

const updateIdeaSchema = z.object({
  title: z.string().trim().min(1).max(MAX_IDEA_TITLE_LEN).optional(),
  summary: z.string().trim().max(600).optional(),
  problem: z.string().trim().max(4000).optional(),
  audience: z.string().trim().max(500).optional(),
  audienceNote: z.string().trim().max(300).optional(),
  successCriteria: z.string().trim().max(2000).optional(),
  sourceLabel: z.string().trim().max(200).optional(),
  estimateHint: z.string().trim().max(80).optional(),
  status: z.enum(['draft', 'discussing', 'ready']).optional(),
}).strict().refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Нечего менять' });

const optionSchema = z.object({
  title: z.string().trim().min(1, 'Укажите название варианта').max(240),
  details: z.string().trim().max(600).optional(),
  estimateHint: z.string().trim().max(80).optional(),
}).strict();

const voteSchema = z.object({
  optionId: recordIdSchema,
}).strict();

const commentSchema = z.object({
  body: z.string().trim().min(1, 'Напишите текст комментария').max(MAX_IDEA_COMMENT_LEN),
}).strict();

const decideSchema = z.object({
  decision: z.enum(['accepted', 'postponed', 'rejected']),
  reason: z.string().trim().max(2000).nullable().optional(),
  releaseBoardId: recordIdSchema.nullable().optional(),
  optionId: recordIdSchema.nullable().optional(),
}).strict();

devIdeasRouter.get('/dev/ideas', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const projectId = recordIdSchema.parse(req.query.projectId);
  res.json(await listDevIdeas(projectId, viewer));
}));

devIdeasRouter.post('/dev/ideas', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const input = createIdeaSchema.parse(req.body ?? {});
  res.status(201).json(await createDevIdea(input, viewer));
}));

devIdeasRouter.patch('/dev/ideas/:id', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const id = recordIdSchema.parse(req.params.id);
  const input = updateIdeaSchema.parse(req.body ?? {});
  res.json(await updateDevIdea(id, input, viewer));
}));

devIdeasRouter.post('/dev/ideas/:id/options', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const id = recordIdSchema.parse(req.params.id);
  const input = optionSchema.parse(req.body ?? {});
  res.status(201).json(await addDevIdeaOption(id, input, viewer));
}));

devIdeasRouter.put('/dev/ideas/:id/vote', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const id = recordIdSchema.parse(req.params.id);
  const { optionId } = voteSchema.parse(req.body ?? {});
  res.json(await toggleDevIdeaVote(id, optionId, viewer));
}));

devIdeasRouter.post('/dev/ideas/:id/comments', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const id = recordIdSchema.parse(req.params.id);
  const { body } = commentSchema.parse(req.body ?? {});
  res.status(201).json({ comment: await addDevIdeaComment(id, body, viewer) });
}));

devIdeasRouter.post('/dev/ideas/:id/decide', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const id = recordIdSchema.parse(req.params.id);
  const input = decideSchema.parse(req.body ?? {});
  res.json(await decideDevIdea(id, input, viewer));
}));
