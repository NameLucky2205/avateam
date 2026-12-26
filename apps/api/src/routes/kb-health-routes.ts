// HTTP-маршруты актуальности и панели «Здоровье базы» (GitLab #309).
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import {
  bulkAssignPageOwner,
  getKbHealth,
  KB_FRESHNESS_STATUSES,
  MAX_BULK_ASSIGN_PAGES,
  MAX_REVIEW_INTERVAL_DAYS,
  MIN_REVIEW_INTERVAL_DAYS,
  updatePageOwnership,
  verifyPageFreshness,
} from '../knowledge/freshness.js';
import { boundedArray } from '../security/bounded-array.js';
import { createApiRouter, recordIdSchema, wrap } from './shared.js';

export const kbHealthRouter = createApiRouter();

const healthQuerySchema = z.object({
  space: z.enum(['wiki', 'helpdesk', 'all']).default('wiki'),
  projectId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const ownershipPatchSchema = z.object({
  ownerId: recordIdSchema.nullable().optional(),
  reviewIntervalDays: z.number().int().min(MIN_REVIEW_INTERVAL_DAYS).max(MAX_REVIEW_INTERVAL_DAYS).nullable().optional(),
  reviewDueAt: z.string().datetime({ offset: true }).nullable().optional(),
  freshnessStatus: z.enum(KB_FRESHNESS_STATUSES).optional(),
}).strict().refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Нечего менять' });

const verifyBodySchema = z.object({
  reviewIntervalDays: z.number().int().min(MIN_REVIEW_INTERVAL_DAYS).max(MAX_REVIEW_INTERVAL_DAYS).optional(),
  resolveOutdatedFeedback: z.boolean().optional(),
}).strict();

const bulkAssignOwnerSchema = z.object({
  pageIds: boundedArray(recordIdSchema, MAX_BULK_ASSIGN_PAGES, { min: 1 }),
  ownerId: recordIdSchema,
  reviewIntervalDays: z.number().int().min(MIN_REVIEW_INTERVAL_DAYS).max(MAX_REVIEW_INTERVAL_DAYS).nullable().optional(),
}).strict();

kbHealthRouter.get('/kb/health', wrap(async (req, res) => {
  const q = healthQuerySchema.parse(req.query);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await getKbHealth(viewerOf(req), q));
}));

// Статический маршрут регистрируется до параметрических `/kb/pages/:id/...`.
kbHealthRouter.post('/kb/pages/bulk-assign-owner', wrap(async (req, res) => {
  const body = bulkAssignOwnerSchema.parse(req.body ?? {});
  res.json(await bulkAssignPageOwner(body, viewerOf(req)));
}));

kbHealthRouter.patch('/kb/pages/:id/ownership', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const body = ownershipPatchSchema.parse(req.body ?? {});
  res.json(await updatePageOwnership(id, body, viewerOf(req)));
}));

kbHealthRouter.post('/kb/pages/:id/verify', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const body = verifyBodySchema.parse(req.body ?? {});
  res.json(await verifyPageFreshness(id, body, viewerOf(req)));
}));
