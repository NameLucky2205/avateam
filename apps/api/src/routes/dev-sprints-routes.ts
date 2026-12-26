// HTTP-маршруты спринтов внутри постоянной доски разработки (GitLab #150).

import { z } from 'zod';
import { assertBoardManage, assertBoardAccess } from '../dev/boards.js';
import { viewerOf } from '../auth/middleware.js';
import {
  assignRecordsToSprint,
  closeBoardSprint,
  createBoardSprint,
  listBoardSprints,
  removeRecordsFromSprint,
  startBoardSprint,
  updateBoardSprint,
} from '../dev/board-sprints.js';
import { readSprintFacts } from '../dev/sprint-facts.js';
import { SPRINT_CAPACITY_MAX } from '../dev/sprint-plan.js';
import { boundedArray } from '../security/bounded-array.js';
import { sprintDecisionsSchema } from './sprint-decisions-schema.js';
import { devCodeRouter } from './dev-code-routes.js';
import { devMyWorkRouter } from './dev-my-work-routes.js';
import { devOverviewRouter } from './dev-overview-routes.js';
import { devReportsRouter } from './dev-reports-routes.js';
import { createApiRouter, wrap } from './shared.js';

export const devSprintsRouter = createApiRouter();
// «Моя работа» (GitLab #388) подключена здесь, а не в server.ts: его сейчас делят на части.
devSprintsRouter.use(devMyWorkRouter);
// «Код и выкладка» (GitLab #394) — здесь же и по той же причине.
devSprintsRouter.use(devCodeRouter);
// «Обзор проекта» (GitLab #390) — туда же.
devSprintsRouter.use(devOverviewRouter);
// «Отчёты» (GitLab #396) — здесь же.
devSprintsRouter.use(devReportsRouter);

const positiveId = z.coerce.number().int().positive();
const sprintRecordIdsSchema = boundedArray(z.number().int().positive(), 500, { min: 1 });
const optionalSprintRecordIdsSchema = boundedArray(z.number().int().positive(), 500);
const dateStringSchema = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ожидается дата в формате YYYY-MM-DD');

const capacitySchema = z.number().positive('Ёмкость спринта — больше нуля').max(SPRINT_CAPACITY_MAX).nullable().optional();

const createSprintBodySchema = z.object({
  name: z.string().trim().min(1, 'Укажите название спринта').max(200),
  goal: z.string().max(2000).nullable().optional(),
  startsOn: dateStringSchema.nullable().optional(),
  endsOn: dateStringSchema.nullable().optional(),
  capacity: capacitySchema,
  recordIds: optionalSprintRecordIdsSchema.optional(),
}).strict();

const updateSprintBodySchema = z.object({
  name: z.string().trim().min(1, 'Укажите название спринта').max(200).optional(),
  goal: z.string().max(2000).nullable().optional(),
  startsOn: dateStringSchema.nullable().optional(),
  endsOn: dateStringSchema.nullable().optional(),
  capacity: capacitySchema,
  retrospective: z.string().max(10000).nullable().optional(),
}).strict();

const recordsBodySchema = z.object({
  recordIds: sprintRecordIdsSchema,
  decidedBy: z.number().int().positive().nullable().optional(),
  reason: z.string().trim().max(500, 'Причина — не длиннее 500 знаков').nullable().optional(),
  displacedRecordIds: optionalSprintRecordIdsSchema.optional(),
}).strict();

const closeSprintBodySchema = z.object({
  carryTo: z.enum(['next_sprint', 'new_sprint', 'backlog']).optional(),
  targetSprintId: z.number().int().positive().nullable().optional(),
  newSprintName: z.string().trim().min(1).max(200).nullable().optional(),
  goalAchieved: z.boolean().nullable().optional(),
  retrospective: z.string().max(10000).nullable().optional(),
  decisions: sprintDecisionsSchema.optional(),
}).strict();

devSprintsRouter.get('/dev/boards/:boardId/sprints', wrap(async (req, res) => {
  const boardId = positiveId.parse(req.params.boardId);
  res.json(await listBoardSprints(boardId, viewerOf(req)));
}));

// Скорость команды и возвраты карточек доски — для шапки и отборов экрана «Спринт».
devSprintsRouter.get('/dev/boards/:boardId/sprint-facts', wrap(async (req, res) => {
  res.json(await readSprintFacts(positiveId.parse(req.params.boardId), viewerOf(req)));
}));

devSprintsRouter.post('/dev/boards/:boardId/sprints', wrap(async (req, res) => {
  const boardId = positiveId.parse(req.params.boardId);
  await assertBoardManage(boardId, viewerOf(req));
  const body = createSprintBodySchema.parse(req.body ?? {});
  res.status(201).json(await createBoardSprint(boardId, req.auth!.userId, body, viewerOf(req)));
}));

devSprintsRouter.patch('/dev/boards/:boardId/sprints/:sprintId', wrap(async (req, res) => {
  const boardId = positiveId.parse(req.params.boardId);
  const sprintId = positiveId.parse(req.params.sprintId);
  await assertBoardManage(boardId, viewerOf(req));
  const patch = updateSprintBodySchema.parse(req.body ?? {});
  res.json(await updateBoardSprint(boardId, sprintId, req.auth!.userId, patch, viewerOf(req)));
}));

devSprintsRouter.post('/dev/boards/:boardId/sprints/:sprintId/start', wrap(async (req, res) => {
  const boardId = positiveId.parse(req.params.boardId);
  const sprintId = positiveId.parse(req.params.sprintId);
  res.json(await startBoardSprint(boardId, sprintId, req.auth!.userId, viewerOf(req)));
}));

devSprintsRouter.post('/dev/boards/:boardId/sprints/:sprintId/records', wrap(async (req, res) => {
  const boardId = positiveId.parse(req.params.boardId);
  const sprintId = positiveId.parse(req.params.sprintId);
  await assertBoardAccess(boardId, viewerOf(req));
  const { recordIds, decidedBy, reason, displacedRecordIds } = recordsBodySchema.parse(req.body ?? {});
  const opts = decidedBy !== undefined || reason !== undefined || displacedRecordIds !== undefined
    ? { decidedBy, reason, displacedRecordIds }
    : undefined;
  res.json(await assignRecordsToSprint(boardId, sprintId, req.auth!.userId, recordIds, viewerOf(req), opts));
}));

devSprintsRouter.delete('/dev/boards/:boardId/sprints/:sprintId/records', wrap(async (req, res) => {
  const boardId = positiveId.parse(req.params.boardId);
  const sprintId = positiveId.parse(req.params.sprintId);
  await assertBoardAccess(boardId, viewerOf(req));
  const { recordIds } = recordsBodySchema.parse(req.body ?? {});
  res.json(await removeRecordsFromSprint(boardId, sprintId, req.auth!.userId, recordIds, viewerOf(req)));
}));

devSprintsRouter.post('/dev/boards/:boardId/sprints/:sprintId/close', wrap(async (req, res) => {
  const boardId = positiveId.parse(req.params.boardId);
  const sprintId = positiveId.parse(req.params.sprintId);
  await assertBoardManage(boardId, viewerOf(req));
  const opts = closeSprintBodySchema.parse(req.body ?? {});
  res.json(await closeBoardSprint(boardId, sprintId, req.auth!.userId, opts, viewerOf(req)));
}));
