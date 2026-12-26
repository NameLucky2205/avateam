// HTTP-маршруты журнала решений проекта (ADR) (GitLab #433).
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import {
  createDevDecision,
  DEV_DECISION_STATUSES,
  getDevDecision,
  importDecisionsFromWiki,
  linkDecisionRecords,
  listDevDecisions,
  MAX_DECISION_RECORDS_BATCH,
  MAX_DECISION_TEXT_LEN,
  MAX_DECISION_TITLE_LEN,
  supersedeDevDecision,
  unlinkDecisionRecord,
  updateDevDecision,
} from '../dev/decisions.js';
import { createApiRouter, recordIdSchema, wrap } from './shared.js';

export const devDecisionsRouter = createApiRouter();

const listQuerySchema = z.object({
  projectId: recordIdSchema.optional(),
  recordId: recordIdSchema.optional(),
  status: z.enum(DEV_DECISION_STATUSES).optional(),
});

const createDecisionSchema = z.object({
  projectId: recordIdSchema,
  title: z.string().trim().min(1, 'Укажите заголовок решения').max(MAX_DECISION_TITLE_LEN),
  decision: z.string().trim().max(MAX_DECISION_TEXT_LEN).optional(),
  rationale: z.string().trim().max(MAX_DECISION_TEXT_LEN).optional(),
  decidedAt: z.string().datetime({ offset: true }).optional(),
  releaseId: recordIdSchema.nullable().optional(),
  wikiPageId: recordIdSchema.nullable().optional(),
  recordIds: z.array(recordIdSchema).max(MAX_DECISION_RECORDS_BATCH).optional(),
}).strict();

const updateDecisionSchema = z.object({
  title: z.string().trim().min(1).max(MAX_DECISION_TITLE_LEN).optional(),
  decision: z.string().trim().max(MAX_DECISION_TEXT_LEN).optional(),
  rationale: z.string().trim().max(MAX_DECISION_TEXT_LEN).optional(),
  status: z.enum(DEV_DECISION_STATUSES).optional(),
  supersededById: recordIdSchema.nullable().optional(),
  decidedAt: z.string().datetime({ offset: true }).optional(),
  releaseId: recordIdSchema.nullable().optional(),
  wikiPageId: recordIdSchema.nullable().optional(),
  recordIds: z.array(recordIdSchema).max(MAX_DECISION_RECORDS_BATCH).optional(),
}).strict().refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Нечего менять' });

const supersedeSchema = z.object({
  status: z.enum(['superseded', 'revoked']),
  supersededById: recordIdSchema.nullable().optional(),
  newDecision: z.object({
    title: z.string().trim().min(1, 'Укажите заголовок нового решения').max(MAX_DECISION_TITLE_LEN),
    decision: z.string().trim().max(MAX_DECISION_TEXT_LEN).optional(),
    rationale: z.string().trim().max(MAX_DECISION_TEXT_LEN).optional(),
  }).strict().optional(),
}).strict();

const linkRecordsSchema = z.object({
  recordIds: z.array(recordIdSchema).min(1, 'Выберите хотя бы одну задачу').max(MAX_DECISION_RECORDS_BATCH),
}).strict();

const importWikiSchema = z.object({
  projectId: recordIdSchema,
  wikiPageId: recordIdSchema,
}).strict();

// Статический маршрут импорта регистрируем до параметрического /dev/decisions/:id.
devDecisionsRouter.post('/dev/decisions/import-wiki', wrap(async (req, res) => {
  const { projectId, wikiPageId } = importWikiSchema.parse(req.body ?? {});
  res.status(201).json(await importDecisionsFromWiki(projectId, wikiPageId, viewerOf(req)));
}));

devDecisionsRouter.get('/dev/decisions', wrap(async (req, res) => {
  const q = listQuerySchema.parse(req.query);
  res.json(await listDevDecisions(viewerOf(req), q));
}));

devDecisionsRouter.get('/dev/decisions/:id', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  res.json(await getDevDecision(id, viewerOf(req)));
}));

devDecisionsRouter.post('/dev/decisions', wrap(async (req, res) => {
  const body = createDecisionSchema.parse(req.body ?? {});
  res.status(201).json(await createDevDecision(body, viewerOf(req)));
}));

devDecisionsRouter.patch('/dev/decisions/:id', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const body = updateDecisionSchema.parse(req.body ?? {});
  res.json(await updateDevDecision(id, body, viewerOf(req)));
}));

devDecisionsRouter.post('/dev/decisions/:id/supersede', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const body = supersedeSchema.parse(req.body ?? {});
  res.json(await supersedeDevDecision(id, body, viewerOf(req)));
}));

devDecisionsRouter.post('/dev/decisions/:id/records', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const { recordIds } = linkRecordsSchema.parse(req.body ?? {});
  res.json(await linkDecisionRecords(id, recordIds, viewerOf(req)));
}));

devDecisionsRouter.delete('/dev/decisions/:id/records/:recordId', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const recordId = recordIdSchema.parse(req.params.recordId);
  res.json(await unlinkDecisionRecord(id, recordId, viewerOf(req)));
}));
