// HTTP-маршруты объекта и экрана «Прогон агента» (GitLab #382, Figma 422:1813).
// Монтируется в server.ts за requireAuth + runWithAccount + sectionGate (/dev/*).
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import {
  attachAgentRunItems,
  createAgentRun,
  getAgentRun,
  listAgentRuns,
  updateAgentRun,
} from '../dev/agent-runs.js';
import { createApiRouter, recordIdSchema, wrap } from './shared.js';
import { t } from '@avateam/shared';

export const devAgentRunsRouter = createApiRouter();

const MAX_PROJECT_IDS = 200;

const listRunsQuerySchema = z.object({
  projectId: recordIdSchema.optional(),
  projectIds: z.string().max(4000).regex(/^\d+(,\d+)*$/).optional()
    .refine((v) => {
      if (v === undefined) return true;
      const parts = v.split(',');
      if (parts.length > MAX_PROJECT_IDS) return false;
      return parts.every((p) => {
        if (p.length > 16) return false;
        const n = Number(p);
        return Number.isSafeInteger(n) && n >= 0;
      });
    }, { message: 'Некорректный список проектов' })
    .transform((v) => (v === undefined ? undefined : v.split(',').map(Number).filter((id) => id > 0))),
});

const runItemInputSchema = z.object({
  recordId: recordIdSchema,
  stepNumber: z.number().int().min(0).max(100_000).nullable().optional(),
}).strict();

const createRunSchema = z.object({
  projectId: recordIdSchema.nullable().optional(),
  agentUserId: recordIdSchema.nullable().optional(),
  title: z.string().trim().min(1, 'Укажите название прогона').max(240),
  versionLabel: z.string().trim().max(120).optional(),
  scopeSummary: z.string().trim().max(2000).optional(),
  status: z.enum(['running', 'completed', 'failed', 'cancelled']).optional(),
  screensChecked: z.number().int().min(0).max(100_000).optional(),
  actionsCount: z.number().int().min(0).max(1_000_000).optional(),
  duplicatesSkipped: z.number().int().min(0).max(100_000).optional(),
  tokensUsed: z.number().int().min(0).max(1_000_000_000).optional(),
  durationSec: z.number().int().min(0).max(86_400 * 7).nullable().optional(),
  recordingUrl: z.string().trim().max(1000).nullable().optional(),
  startedAt: z.string().datetime({ offset: true }).nullable().optional(),
  finishedAt: z.string().datetime({ offset: true }).nullable().optional(),
  items: z.array(runItemInputSchema).max(300).optional(),
}).strict();

const updateRunSchema = z.object({
  title: z.string().trim().min(1).max(240).optional(),
  versionLabel: z.string().trim().max(120).optional(),
  scopeSummary: z.string().trim().max(2000).optional(),
  status: z.enum(['running', 'completed', 'failed', 'cancelled']).optional(),
  screensChecked: z.number().int().min(0).max(100_000).optional(),
  actionsCount: z.number().int().min(0).max(1_000_000).optional(),
  duplicatesSkipped: z.number().int().min(0).max(100_000).optional(),
  tokensUsed: z.number().int().min(0).max(1_000_000_000).optional(),
  durationSec: z.number().int().min(0).max(86_400 * 7).nullable().optional(),
  recordingUrl: z.string().trim().max(1000).nullable().optional(),
  finishedAt: z.string().datetime({ offset: true }).nullable().optional(),
}).strict().refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Нечего обновлять' });

const attachItemsSchema = z.object({
  items: z.array(runItemInputSchema).min(1).max(300),
}).strict();

devAgentRunsRouter.get('/dev/agent-runs', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const query = listRunsQuerySchema.parse(req.query);
  res.json(await listAgentRuns(viewer, query));
}));

devAgentRunsRouter.get('/dev/agent-runs/:id', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const id = recordIdSchema.parse(req.params.id);
  const run = await getAgentRun(id, viewer);
  if (!run) { res.status(404).json({ error: t('Прогон не найден') }); return; }
  res.json({ run });
}));

devAgentRunsRouter.post('/dev/agent-runs', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const input = createRunSchema.parse(req.body ?? {});
  res.status(201).json(await createAgentRun(input, viewer));
}));

devAgentRunsRouter.patch('/dev/agent-runs/:id', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const id = recordIdSchema.parse(req.params.id);
  const input = updateRunSchema.parse(req.body ?? {});
  res.json(await updateAgentRun(id, input, viewer));
}));

devAgentRunsRouter.post('/dev/agent-runs/:id/items', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const id = recordIdSchema.parse(req.params.id);
  const { items } = attachItemsSchema.parse(req.body ?? {});
  res.json(await attachAgentRunItems(id, items, viewer));
}));
