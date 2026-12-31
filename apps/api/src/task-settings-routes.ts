import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { boundedArray } from './security/bounded-array.js';
import { requireRole, viewerOf } from './auth/middleware.js';
import { pool } from './db.js';
import { accountId, getObjectTypeByKey } from './metamodel.js';
import { getRecord } from './records.js';
import { completionPolicySchema, loadCompletionPolicies, saveCompletionPolicy } from './task-completion-policy.js';
import { bugTemplateFieldsSchema, taskPresetSchema } from './task-template-presets.js';
import { applyTaskTemplate, deleteTaskTemplate, listTaskTemplates, saveTaskTemplate } from './task-templates.js';
import { cumulativeFlow } from './dev/cumulative-flow.js';
import { assertBoardManage } from './dev/boards.js';
import { applyStatusReconciliation, previewStatusReconciliation, rollbackStatusReconciliation } from './dev/status-reconcile.js';
import { boardStaleRouter } from './routes/board-stale-routes.js';
import { t } from '@avateam/shared';

export const taskSettingsRouter: express.Router = express.Router();
const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction): void => { fn(req, res).catch(next); };
const admin = requireRole('owner', 'admin');
const id = (raw: unknown): number => z.coerce.number().int().positive().parse(raw);

const completionPolicyBodySchema = z.union([
  z.null(),
  z.undefined().transform(() => null),
  z.object({ policy: completionPolicySchema.nullable() }).strict().transform((v) => v.policy),
  z.object({}).strict().transform(() => null),
  completionPolicySchema,
]);

async function resolveCompletionPolicyTarget(
  req: Request,
  res: Response,
): Promise<{ scope: 'types' | 'projects'; key: string } | null> {
  const scope = z.enum(['types', 'projects']).parse(req.params.scope);
  const key = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/).parse(req.params.key);
  if (scope === 'types') {
    if (!(await getObjectTypeByKey(key))) {
      res.status(404).json({ error: t('Тип не найден') });
      return null;
    }
  } else {
    const record = await getRecord(id(key), viewerOf(req));
    if (record?.objectTypeKey !== 'project') {
      res.status(404).json({ error: t('Проект не найден') });
      return null;
    }
  }
  return { scope, key };
}

taskSettingsRouter.get('/tasks/completion-policies', admin, wrap(async (_req, res) => {
  res.json(await loadCompletionPolicies(pool, await accountId()));
}));
taskSettingsRouter.put('/tasks/completion-policies/:scope/:key', admin, wrap(async (req, res) => {
  const target = await resolveCompletionPolicyTarget(req, res);
  if (!target) return;
  const policy = completionPolicyBodySchema.parse(req.body);
  res.json(await saveCompletionPolicy(await accountId(), target.scope, target.key, policy));
}));
taskSettingsRouter.delete('/tasks/completion-policies/:scope/:key', admin, wrap(async (req, res) => {
  const target = await resolveCompletionPolicyTarget(req, res);
  if (!target) return;
  res.json(await saveCompletionPolicy(await accountId(), target.scope, target.key, null));
}));

const templateScope = z.object({ projectId: z.coerce.number().int().positive().safe().optional() });
taskSettingsRouter.get('/tasks/templates', wrap(async (req, res) => {
  const parentId = z.coerce.number().int().positive().safe().optional().parse(req.query.parentId);
  res.json(await listTaskTemplates(viewerOf(req), templateScope.parse(req.query).projectId, parentId));
}));
const templateInput = z.object({
  name: z.string().trim().min(1).max(120), body: z.unknown(),
  projectId: z.number().int().positive().safe().nullable().optional(),
});
taskSettingsRouter.post('/tasks/templates', wrap(async (req, res) => {
  const input = templateInput.parse(req.body);
  res.status(201).json(await saveTaskTemplate(viewerOf(req), input.name, input.body, undefined, input.projectId));
}));
taskSettingsRouter.put('/tasks/templates/:id', wrap(async (req, res) => {
  const input = templateInput.parse(req.body);
  res.json(await saveTaskTemplate(viewerOf(req), input.name, input.body, id(req.params.id), input.projectId));
}));
taskSettingsRouter.delete('/tasks/templates/:id', wrap(async (req, res) => {
  await deleteTaskTemplate(viewerOf(req), id(req.params.id), templateScope.parse(req.query).projectId);
  res.json({ ok: true });
}));
const applyInput = z.object({
  parentId: z.number().int().positive().safe().optional(),
  title: z.string().trim().min(1).max(300).optional(),
  dueAt: z.string().min(1).max(40),
  assigneeIds: boundedArray(z.number().int().positive(), 50, { min: 1 }).optional(),
  projectId: z.number().int().positive().safe().nullable().optional(),
  bug: bugTemplateFieldsSchema.optional(),
}).strict();
taskSettingsRouter.post('/tasks/templates/:id/create', wrap(async (req, res) => {
  const templateId = z.union([taskPresetSchema, z.coerce.number().int().positive().safe()]).parse(req.params.id);
  res.status(201).json(await applyTaskTemplate(viewerOf(req), templateId, applyInput.parse(req.body)));
}));

taskSettingsRouter.get('/tasks/boards/:id/cumulative-flow', wrap(async (req, res) => {
  const days = z.coerce.number().int().min(7).max(365).default(30).parse(req.query.days);
  res.json(await cumulativeFlow(id(req.params.id), viewerOf(req), days));
}));
taskSettingsRouter.get('/tasks/boards/:id/reconcile-statuses', wrap(async (req, res) => {
  res.json(await previewStatusReconciliation(id(req.params.id), viewerOf(req)));
}));
taskSettingsRouter.post('/tasks/boards/:id/reconcile-statuses', wrap(async (req, res) => {
  const boardId = id(req.params.id);
  await assertBoardManage(boardId, viewerOf(req));
  const { hash } = z.object({ hash: z.string().regex(/^[a-f0-9]{64}$/) }).parse(req.body);
  res.json(await applyStatusReconciliation(boardId, viewerOf(req), hash));
}));
taskSettingsRouter.post('/tasks/boards/:id/reconcile-statuses/rollback', wrap(async (req, res) => {
  const boardId = id(req.params.id);
  await assertBoardManage(boardId, viewerOf(req));
  const { batchId } = z.object({ batchId: z.string().uuid() }).parse(req.body);
  res.json(await rollbackStatusReconciliation(boardId, viewerOf(req), batchId));
}));
taskSettingsRouter.use(boardStaleRouter);
