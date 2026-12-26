import { z } from 'zod';
import { assertBoardManage } from '../dev/boards.js';
import { viewerOf } from '../auth/middleware.js';
import {
  getBoardStaleRules,
  MAX_STALE_DAYS,
  MIN_STALE_DAYS,
  saveBoardStaleRules,
} from '../dev/board-stale-automation.js';
import { createApiRouter, wrap } from './shared.js';

export const boardStaleRouter = createApiRouter();

const boardIdSchema = z.coerce.number().int().positive();
const staleDaysSchema = z.number().int().min(MIN_STALE_DAYS).max(MAX_STALE_DAYS).nullable();
const staleRulesBodySchema = z.object({
  autoArchiveDays: staleDaysSchema.optional(),
  autoCancelDays: staleDaysSchema.optional(),
}).strict();

const handleGet = wrap(async (req, res) => {
  const boardId = boardIdSchema.parse(req.params.id);
  res.json(await getBoardStaleRules(boardId, viewerOf(req)));
});

const handleSave = wrap(async (req, res) => {
  const boardId = boardIdSchema.parse(req.params.id);
  await assertBoardManage(boardId, viewerOf(req));
  const body = staleRulesBodySchema.parse(req.body ?? {});
  res.json(await saveBoardStaleRules(boardId, body, viewerOf(req)));
});

// Оба пути работают одинаково: /api/tasks/boards/:id/stale-automation (как reconcile-statuses
// в DevBoardAutomation.vue через taskSettingsRequest) и /api/boards/:id/stale-automation.
boardStaleRouter.get('/tasks/boards/:id/stale-automation', handleGet);
boardStaleRouter.put('/tasks/boards/:id/stale-automation', handleSave);
boardStaleRouter.patch('/tasks/boards/:id/stale-automation', handleSave);
boardStaleRouter.get('/boards/:id/stale-automation', handleGet);
boardStaleRouter.put('/boards/:id/stale-automation', handleSave);
boardStaleRouter.patch('/boards/:id/stale-automation', handleSave);
