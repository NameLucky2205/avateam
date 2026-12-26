import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  listWorkflows,
  getWorkflow,
  createWorkflow,
  updateWorkflow,
  deleteWorkflow,
  listRuns,
} from './model.js';
import { runManual } from './triggers.js';
import { viewerOf } from '../auth/middleware.js';
import { requirePermissionAdministration } from '../permission-roles.js';
import { workflowStepsSchema } from '../security/bounded-array.js';
import { t } from '@avateam/shared';

// HTTP-поверхность конструктора WORKFLOW. Монтируется в server.ts ПОД общим
// requireAuth-гейтом. Весь роутер — только owner/admin: конструктор живёт в
// «Настройке», а его содержимое (адреса http_request, тексты ответов в каналы)
// и история прогонов — это внутренняя кухня. Раньше чтение было открыто любой
// роли и служило разведкой перед запуском, который тоже никто не проверял.

export const workflowsRouter: express.Router = express.Router();

// Гейт на весь роутер. Путь у middleware обязателен: роутер смонтирован как
// app.use('/api', workflowsRouter), и гейт без пути резал бы 403 всё, что
// смонтировано ниже (та же ошибка уже была с разделом «Финансы»).
workflowsRouter.use('/workflows', requirePermissionAdministration);

/** Пробрасывает ошибки async-обработчика в Express `next`. */
const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };


/** Распарсить и провалидировать :id из пути. Бросает 400 при мусоре. */
function parseId(raw: string | undefined): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw Object.assign(new Error('Некорректный id'), { status: 400 });
  }
  return id;
}

// ─────────────────────────────────────────────────────────────────────────
// Zod-схемы тела (структура — здесь; глубокая нормализация — в model)
// ─────────────────────────────────────────────────────────────────────────

const projectOf = (req: Request) => z.coerce.number().int().positive().safe().optional().parse(req.query.projectId);

const triggerSchema = z.object({
  projectId: z.number().int().positive().safe().optional(),
  fieldKey: z.string().max(80).optional(),
  targetTaskId: z.number().int().positive().safe().optional(),
  type: z.enum(['record_event', 'manual', 'schedule']),
  // .nullish() — фронт шлёт null для незаполненных полей триггера (не только отсутствие ключа)
  objectTypeKey: z.string().min(1).max(200).nullish(),
  event: z.enum(['created', 'updated', 'status_changed', 'field_changed', 'message_received', 'sla_breached']).nullish(),
  cron: z.string().min(1).max(200).nullish(),
});

// Шаги: структуру (id/type/config/then) проверяет model.normalizeSteps рекурсивно.
// Здесь — массив объектов. Длина отвергается до разбора элементов.
const createSchema = z.object({
  name: z.string().min(1).max(200),
  trigger: triggerSchema,
  steps: workflowStepsSchema.default([]),
  active: z.boolean().optional(),
});

const updateSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    trigger: triggerSchema.optional(),
    steps: workflowStepsSchema.optional(),
    active: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'Нужно хотя бы одно поле для обновления' });

const runSchema = z.object({
  recordId: z.number().int().positive().optional(),
});

// ─────────────────────────────────────────────────────────────────────────
// Роуты
// ─────────────────────────────────────────────────────────────────────────

// GET /workflows — список автоматизаций аккаунта.
workflowsRouter.get('/workflows', wrap(async (req, res) => {
  res.json(await listWorkflows(viewerOf(req), projectOf(req)));
}));

// GET /workflows/:id — одна автоматизация.
workflowsRouter.get('/workflows/:id', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const wf = await getWorkflow(viewerOf(req), id, projectOf(req));
  if (!wf) return res.status(404).json({ error: t('Автоматизация не найдена') });
  res.json(wf);
}));

// POST /workflows — создать (owner/admin; проверка в model.assertAdmin).
workflowsRouter.post('/workflows', wrap(async (req, res) => {
  const input = createSchema.parse(req.body ?? {});
  res.status(201).json(await createWorkflow(viewerOf(req), input, projectOf(req)));
}));

// PATCH /workflows/:id — частичное обновление (owner/admin).
workflowsRouter.patch('/workflows/:id', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const patch = updateSchema.parse(req.body ?? {});
  res.json(await updateWorkflow(viewerOf(req), id, patch, projectOf(req)));
}));

// DELETE /workflows/:id — удалить (owner/admin).
workflowsRouter.delete('/workflows/:id', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  await deleteWorkflow(viewerOf(req), id, projectOf(req));
  res.json({ ok: true });
}));

// POST /workflows/:id/run — ручной запуск (owner/admin; recordId опционален).
workflowsRouter.post('/workflows/:id/run', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const { recordId } = runSchema.parse(req.body ?? {});
  const result = await runManual(viewerOf(req), id, recordId);
  res.json(result);
}));

// GET /workflows/:id/runs — история запусков автоматизации.
workflowsRouter.get('/workflows/:id/runs', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const num = (v: unknown): number | undefined => {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const { data, total } = await listRuns(viewerOf(req), id, {
    limit: num(req.query.limit),
    offset: num(req.query.offset),
  }, projectOf(req));
  res.json({ data, meta: { total, limit: data.length, offset: num(req.query.offset) ?? 0 } });
}));
