// HTTP-маршрут экрана «Обзор проекта» (GitLab #390).
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import { readOverview } from '../dev/overview.js';
import { createApiRouter, wrap } from './shared.js';

export const devOverviewRouter = createApiRouter();

const query = z.object({ projectId: z.coerce.number().int().positive().safe() });

devOverviewRouter.get('/dev/overview', wrap(async (req, res) => {
  const { projectId } = query.parse(req.query);
  res.json(await readOverview(projectId, viewerOf(req)));
}));
