// HTTP-маршруты очереди QA «Проверка» (GitLab #429).
import { z } from 'zod';
import { MAX_RETURN_NOTE_LEN, taskReturnReasonSchema } from '@avateam/shared';
import { viewerOf } from '../auth/middleware.js';
import { approveQaTask, MAX_SCOPE_PROJECT_IDS, readQaQueue, returnQaTask } from '../dev/qa-queue.js';
import { createApiRouter, wrap } from './shared.js';

export const devQaRouter = createApiRouter();

const positiveId = z.coerce.number().int().positive().safe();
const PROJECT_ID_PART_RE = /^[1-9]\d{0,15}$/;

// Проекты выбранной группы полосы продуктов через запятую; «0» — пустая группа.
const projectIdsQuerySchema = z.string().max(4000).regex(/^\d+(,\d+)*$/, 'Некорректный список проектов')
  .refine((v) => {
    if (v === '0') return true;
    const parts = v.split(',');
    if (parts.length > MAX_SCOPE_PROJECT_IDS) return false;
    return parts.every((p) => PROJECT_ID_PART_RE.test(p) && Number.isSafeInteger(Number(p)));
  }, { message: 'Некорректный список проектов' })
  .transform((v) => (v === '0' ? [] : v.split(',').map(Number)));

export const qaQueueQuerySchema = z.object({
  projectId: positiveId.optional(),
  productId: positiveId.optional(),
  projectIds: projectIdsQuerySchema.optional(),
  releaseId: positiveId.optional(),
  assigneeId: positiveId.optional(),
});

const approveBodySchema = z.object({
  comment: z.string().trim().max(2000).optional(),
  closeChildren: z.boolean().optional(),
}).strict();

const returnBodySchema = z.object({
  returnReason: taskReturnReasonSchema,
  returnNote: z.string().trim().max(MAX_RETURN_NOTE_LEN).optional(),
  targetStatusKey: z.string().trim().min(1).max(60).optional(),
  comment: z.string().trim().max(2000).optional(),
}).strict();

devQaRouter.get('/dev/qa-queue', wrap(async (req, res) => {
  const query = qaQueueQuerySchema.parse(req.query);
  res.json(await readQaQueue(viewerOf(req), query));
}));

devQaRouter.post('/dev/qa-queue/:recordId/approve', wrap(async (req, res) => {
  const recordId = positiveId.parse(req.params.recordId);
  const body = approveBodySchema.parse(req.body ?? {});
  res.json(await approveQaTask(recordId, viewerOf(req), body));
}));

devQaRouter.post('/dev/qa-queue/:recordId/return', wrap(async (req, res) => {
  const recordId = positiveId.parse(req.params.recordId);
  const body = returnBodySchema.parse(req.body ?? {});
  res.json(await returnQaTask(recordId, viewerOf(req), body));
}));
