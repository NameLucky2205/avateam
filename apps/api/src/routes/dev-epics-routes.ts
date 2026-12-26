// HTTP-маршруты эпиков внутри релизов разработки (GitLab #414).
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import {
  addEpicToRelease,
  carryOverEpic,
  createDevEpic,
  deleteDevEpic,
  DEV_EPIC_STATUSES,
  getDevEpic,
  launchDevEpic,
  linkEpicTasks,
  listDevEpics,
  MAX_EPIC_OUTCOME_LEN,
  MAX_EPIC_TASKS_BATCH,
  MAX_EPIC_TITLE_LEN,
  unlinkEpicTask,
  updateDevEpic,
} from '../dev/epics.js';
import { createApiRouter, recordIdSchema, wrap } from './shared.js';

export const devEpicsRouter = createApiRouter();

const listQuerySchema = z.object({
  releaseId: recordIdSchema.optional(),
  projectId: recordIdSchema.optional(),
  status: z.enum(DEV_EPIC_STATUSES).optional(),
});

const createEpicSchema = z.object({
  releaseId: recordIdSchema.nullable().optional(),
  projectId: recordIdSchema.nullable().optional(),
  title: z.string().trim().min(1, 'Укажите название эпика').max(MAX_EPIC_TITLE_LEN),
  outcomeDescription: z.string().trim().max(MAX_EPIC_OUTCOME_LEN).optional(),
  ownerId: recordIdSchema.nullable().optional(),
  status: z.enum(DEV_EPIC_STATUSES).optional(),
  recordIds: z.array(recordIdSchema).max(MAX_EPIC_TASKS_BATCH).optional(),
}).strict();

const updateEpicSchema = z.object({
  releaseId: recordIdSchema.nullable().optional(),
  projectId: recordIdSchema.nullable().optional(),
  title: z.string().trim().min(1).max(MAX_EPIC_TITLE_LEN).optional(),
  outcomeDescription: z.string().trim().max(MAX_EPIC_OUTCOME_LEN).optional(),
  ownerId: recordIdSchema.nullable().optional(),
  status: z.enum(DEV_EPIC_STATUSES).optional(),
}).strict().refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Нечего менять' });

const linkTasksSchema = z.object({
  recordIds: z.array(recordIdSchema).min(1, 'Выберите хотя бы одну задачу').max(MAX_EPIC_TASKS_BATCH),
}).strict();

const addToReleaseSchema = z.object({
  releaseId: recordIdSchema,
}).strict();

const carryOverSchema = z.object({
  targetReleaseId: recordIdSchema,
}).strict();

devEpicsRouter.get('/dev/epics', wrap(async (req, res) => {
  const q = listQuerySchema.parse(req.query);
  res.json(await listDevEpics(viewerOf(req), q));
}));

devEpicsRouter.get('/dev/epics/:id', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  res.json(await getDevEpic(id, viewerOf(req)));
}));

devEpicsRouter.post('/dev/epics', wrap(async (req, res) => {
  const body = createEpicSchema.parse(req.body ?? {});
  res.status(201).json(await createDevEpic(body, viewerOf(req)));
}));

devEpicsRouter.patch('/dev/epics/:id', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const body = updateEpicSchema.parse(req.body ?? {});
  res.json(await updateDevEpic(id, body, viewerOf(req)));
}));

devEpicsRouter.delete('/dev/epics/:id', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  res.json(await deleteDevEpic(id, viewerOf(req)));
}));

devEpicsRouter.post('/dev/epics/:id/launch', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  res.json(await launchDevEpic(id, viewerOf(req)));
}));

devEpicsRouter.post('/dev/epics/:id/tasks', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const { recordIds } = linkTasksSchema.parse(req.body ?? {});
  res.json(await linkEpicTasks(id, recordIds, viewerOf(req)));
}));

devEpicsRouter.delete('/dev/epics/:id/tasks/:recordId', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const recordId = recordIdSchema.parse(req.params.recordId);
  res.json(await unlinkEpicTask(id, recordId, viewerOf(req)));
}));

devEpicsRouter.post('/dev/epics/:id/add-to-release', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const { releaseId } = addToReleaseSchema.parse(req.body ?? {});
  res.json(await addEpicToRelease(id, releaseId, viewerOf(req)));
}));

devEpicsRouter.post('/dev/epics/:id/carry-over', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const { targetReleaseId } = carryOverSchema.parse(req.body ?? {});
  res.json(await carryOverEpic(id, targetReleaseId, viewerOf(req)));
}));
