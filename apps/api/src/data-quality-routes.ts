import express, { type RequestHandler } from 'express';
import { z } from 'zod';
import { boundedArray } from './security/bounded-array.js';
import { viewerOf } from './auth/middleware.js';
import { requirePermissionAdministration } from './permission-roles.js';
import { applyQualityFix, previewQualityFix, qualityRecords, qualitySummary } from './data-quality.js';

const checkSchema = z.enum(['missing_assignee','missing_due','missing_counterparty','deleted_counterparty','empty_title']);
const fixSchema = z.object({ assigneeId: z.number().int().positive().optional(), dueAt: z.string().datetime({ offset: true }).optional() }).strict();
const requestSchema = z.object({ check: checkSchema, ids: boundedArray(z.number().int().positive(), 200, { min: 1 })
  .refine((ids) => new Set(ids).size === ids.length, 'Записи не должны повторяться'), fix: fixSchema });
const wrap = (handler: RequestHandler): RequestHandler => (req, res, next) => { Promise.resolve(handler(req, res, next)).catch(next); };
export const dataQualityRouter: express.Router = express.Router();
dataQualityRouter.use('/data-quality', requirePermissionAdministration);
dataQualityRouter.get('/data-quality', wrap(async (req, res) => { res.json(await qualitySummary(viewerOf(req))); }));
dataQualityRouter.get('/data-quality/records', wrap(async (req, res) => {
  res.json(await qualityRecords(viewerOf(req), checkSchema.parse(req.query.check), z.coerce.number().int().min(0).max(1000000).default(0).parse(req.query.offset)));
}));
dataQualityRouter.post('/data-quality/preview', wrap(async (req, res) => {
  const input = requestSchema.strict().parse(req.body);
  res.json(await previewQualityFix(viewerOf(req), input.check, input.ids, input.fix));
}));
dataQualityRouter.post('/data-quality/apply', wrap(async (req, res) => {
  const input = requestSchema.extend({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(req.body);
  res.json(await applyQualityFix(viewerOf(req), input.check, input.ids, input.fix, input.fingerprint));
}));
