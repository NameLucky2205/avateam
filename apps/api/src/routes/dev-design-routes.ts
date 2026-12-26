// HTTP-маршруты пути дизайна в задаче разработки: связь «ждёт макет», кадр Figma и согласование (GitLab #430).
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import {
  approveDesign,
  clearDesignApproval,
  getTaskDesign,
  MAX_FIGMA_URL_LEN,
  updateTaskDesign,
} from '../dev/design-spec.js';
import { createApiRouter, recordIdSchema, wrap } from './shared.js';

export const devDesignRouter = createApiRouter();

const updateDesignSchema = z.object({
  designTaskId: recordIdSchema.nullable().optional(),
  figmaUrl: z.string().trim().max(MAX_FIGMA_URL_LEN).nullable().optional(),
}).strict().refine(
  (v) => v.designTaskId !== undefined || v.figmaUrl !== undefined,
  { message: 'Укажите задачу дизайна или ссылку Figma' },
);

devDesignRouter.get('/dev/tasks/:id/design', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  res.json(await getTaskDesign(id, viewerOf(req)));
}));

devDesignRouter.patch('/dev/tasks/:id/design', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const body = updateDesignSchema.parse(req.body ?? {});
  res.json(await updateTaskDesign(id, body, viewerOf(req)));
}));

devDesignRouter.put('/dev/tasks/:id/design', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const body = updateDesignSchema.parse(req.body ?? {});
  res.json(await updateTaskDesign(id, body, viewerOf(req)));
}));

devDesignRouter.post('/dev/tasks/:id/design/approve', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  res.json(await approveDesign(id, viewerOf(req)));
}));

devDesignRouter.delete('/dev/tasks/:id/design/approve', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  res.json(await clearDesignApproval(id, viewerOf(req)));
}));
