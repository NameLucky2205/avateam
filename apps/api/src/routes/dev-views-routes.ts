// HTTP-маршруты сохранённых видов отбора задач «Разработки» (GitLab #415).
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import {
  archiveDevSavedView,
  createDevSavedView,
  DEV_SAVED_VIEW_VISIBILITIES,
  getDevSavedView,
  listDevSavedViews,
  listDevSavedViewTasks,
  MAX_VIEW_META_LEN,
  MAX_VIEW_NAME_LEN,
  unarchiveDevSavedView,
  updateDevSavedView,
} from '../dev/saved-views.js';
import { createApiRouter, recordIdSchema, wrap } from './shared.js';

export const devViewsRouter = createApiRouter();

const listQuerySchema = z.object({
  projectId: recordIdSchema.optional(),
  includeArchived: z.enum(['1', 'true', '0', 'false']).optional(),
});

const tasksQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const createViewSchema = z.object({
  projectId: recordIdSchema.nullable().optional(),
  name: z.string().trim().min(1, 'Укажите название вида').max(MAX_VIEW_NAME_LEN),
  visibility: z.enum(DEV_SAVED_VIEW_VISIBILITIES).optional(),
  filters: z.record(z.string(), z.unknown()).optional(),
  groupBy: z.string().trim().max(MAX_VIEW_META_LEN).nullable().optional(),
  sortBy: z.string().trim().max(MAX_VIEW_META_LEN).nullable().optional(),
}).strict();

const updateViewSchema = z.object({
  projectId: recordIdSchema.nullable().optional(),
  name: z.string().trim().min(1, 'Укажите название вида').max(MAX_VIEW_NAME_LEN).optional(),
  visibility: z.enum(DEV_SAVED_VIEW_VISIBILITIES).optional(),
  filters: z.record(z.string(), z.unknown()).optional(),
  groupBy: z.string().trim().max(MAX_VIEW_META_LEN).nullable().optional(),
  sortBy: z.string().trim().max(MAX_VIEW_META_LEN).nullable().optional(),
}).strict().refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Нечего менять' });

devViewsRouter.get('/dev/views', wrap(async (req, res) => {
  const q = listQuerySchema.parse(req.query);
  res.json(await listDevSavedViews(viewerOf(req), {
    projectId: q.projectId,
    includeArchived: q.includeArchived === '1' || q.includeArchived === 'true',
  }));
}));

devViewsRouter.get('/dev/views/:id', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  res.json(await getDevSavedView(id, viewerOf(req)));
}));

devViewsRouter.get('/dev/views/:id/tasks', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const q = tasksQuerySchema.parse(req.query);
  res.json(await listDevSavedViewTasks(id, viewerOf(req), { limit: q.limit }));
}));

devViewsRouter.post('/dev/views', wrap(async (req, res) => {
  const body = createViewSchema.parse(req.body ?? {});
  res.status(201).json(await createDevSavedView(body, viewerOf(req)));
}));

devViewsRouter.patch('/dev/views/:id', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const body = updateViewSchema.parse(req.body ?? {});
  res.json(await updateDevSavedView(id, body, viewerOf(req)));
}));

devViewsRouter.post('/dev/views/:id/archive', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  res.json(await archiveDevSavedView(id, viewerOf(req)));
}));

devViewsRouter.post('/dev/views/:id/unarchive', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  res.json(await unarchiveDevSavedView(id, viewerOf(req)));
}));
