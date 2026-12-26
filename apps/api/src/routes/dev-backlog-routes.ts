// HTTP-маршруты экрана «Бэклог» проекта (GitLab #380).

import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import { readBacklog, readBacklogArchive } from '../dev/backlog.js';
import {
  archiveBacklogRecord, reorderBacklog, restoreBacklogRecord, returnToIntake,
} from '../dev/backlog-actions.js';
import { readNavCounts } from '../dev/nav-counts.js';
import { createApiRouter, wrap } from './shared.js';

export const devBacklogRouter = createApiRouter();

const positiveId = z.coerce.number().int().positive().safe();
const neighbour = z.number().int().positive().safe().nullable().optional();
const comment = z.string().max(4000).optional();
const projectQuery = z.object({ projectId: positiveId });
const backlogQuery = z.object({
  projectId: positiveId,
  hasWaitingTickets: z.enum(['1', 'true', '0', 'false']).optional()
    .transform((v) => v === '1' || v === 'true'),
});
const orderBody = z.object({ afterId: neighbour, beforeId: neighbour }).strict();
const archiveBody = z.object({ closeChildren: z.boolean().optional(), comment }).strict();
const returnBody = z.object({ comment }).strict();

devBacklogRouter.get('/dev/backlog', wrap(async (req, res) => {
  const { projectId, hasWaitingTickets } = backlogQuery.parse(req.query);
  res.json(await readBacklog(projectId, viewerOf(req), hasWaitingTickets ? { hasWaitingTickets: true } : {}));
}));

devBacklogRouter.get('/dev/nav-counts', wrap(async (req, res) => {
  const { projectId } = projectQuery.parse(req.query);
  res.json(await readNavCounts(projectId, viewerOf(req)));
}));

devBacklogRouter.get('/dev/backlog/archive', wrap(async (req, res) => {
  const { projectId } = projectQuery.parse(req.query);
  res.json(await readBacklogArchive(projectId, viewerOf(req)));
}));

devBacklogRouter.post('/dev/backlog/:id/order', wrap(async (req, res) => {
  const id = positiveId.parse(req.params.id);
  res.json(await reorderBacklog(id, orderBody.parse(req.body ?? {}), viewerOf(req)));
}));

devBacklogRouter.post('/dev/backlog/:id/archive', wrap(async (req, res) => {
  const id = positiveId.parse(req.params.id);
  res.json(await archiveBacklogRecord(id, archiveBody.parse(req.body ?? {}), viewerOf(req)));
}));

devBacklogRouter.post('/dev/backlog/:id/restore', wrap(async (req, res) => {
  const id = positiveId.parse(req.params.id);
  res.json(await restoreBacklogRecord(id, viewerOf(req)));
}));

devBacklogRouter.post('/dev/backlog/:id/return-to-intake', wrap(async (req, res) => {
  const id = positiveId.parse(req.params.id);
  res.json(await returnToIntake(id, returnBody.parse(req.body ?? {}), viewerOf(req)));
}));
