// HTTP-маршрут аналитики работы агентов в разработке (GitLab #451).
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import { readAgentAnalytics } from '../dev/agent-analytics.js';
import { createApiRouter, recordIdSchema, wrap } from './shared.js';

export const devAgentAnalyticsRouter = createApiRouter();

const querySchema = z.object({
  projectId: z.preprocess(
    (v) => (v === '' || v == null ? undefined : v),
    recordIdSchema.optional(),
  ),
  releaseId: z.preprocess(
    (v) => (v === '' || v == null ? undefined : v),
    recordIdSchema.optional(),
  ),
  from: z.string().trim().max(64).optional(),
  to: z.string().trim().max(64).optional(),
});

devAgentAnalyticsRouter.get('/dev/agent-analytics', wrap(async (req, res) => {
  const q = querySchema.parse(req.query);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await readAgentAnalytics(viewerOf(req), {
    projectId: q.projectId ?? null,
    releaseId: q.releaseId ?? null,
    from: q.from || null,
    to: q.to || null,
  }));
}));
