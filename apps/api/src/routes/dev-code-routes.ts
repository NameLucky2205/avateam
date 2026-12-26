// HTTP-маршрут экрана «Код и выкладка» проекта (GitLab #394).
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import { readCodePath } from '../dev/code-path.js';
import { createApiRouter, wrap } from './shared.js';

export const devCodeRouter = createApiRouter();

const query = z.object({ projectId: z.coerce.number().int().positive().safe() });

devCodeRouter.get('/dev/code', wrap(async (req, res) => {
  const { projectId } = query.parse(req.query);
  res.json(await readCodePath(projectId, viewerOf(req)));
}));
