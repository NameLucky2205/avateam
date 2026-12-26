import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { plannerAssigneeIdsSchema } from '../security/bounded-array.js';
import { requireRole } from '../auth/middleware.js';
import {
  listPlanners,
  createPlanner,
  updatePlanner,
  deletePlanner,
  runPlannerNow,
} from './model.js';

// HTTP-поверхность «Планировщиков». Монтируется в server.ts ПОД общим
// requireAuth-гейтом. Все роуты — owner/admin (requireRole на каждом): шаблоны
// содержат конфигурацию/предзаполненные данные, не для рядовых ролей.

export const plannersRouter: express.Router = express.Router();

/** Пробрасывает ошибки async-обработчика в Express `next`. */
const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };

const onlyAdmins = requireRole('owner', 'admin');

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

const scheduleSchema = z.object({
  freq: z.enum(['daily', 'weekly', 'monthly']),
  interval: z.number().int().min(1),
});

const templateSchema = z.object({
  title: z.string().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  assigneeIds: plannerAssigneeIdsSchema,
  teamId: z.number().int().nullable().optional(),
  dueOffsetDays: z.number().int().min(0).nullable().optional(),
});

const createSchema = z.object({
  name: z.string().min(1).max(200),
  objectTypeKey: z.string().min(1).max(200),
  template: templateSchema.optional(),
  schedule: scheduleSchema,
  nextRunAt: z.string().datetime({ offset: true }).optional(),
  isActive: z.boolean().optional(),
});

const updateSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    objectTypeKey: z.string().min(1).max(200).optional(),
    template: templateSchema.optional(),
    schedule: scheduleSchema.optional(),
    nextRunAt: z.string().datetime({ offset: true }).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'Нужно хотя бы одно поле для обновления' });

// ─────────────────────────────────────────────────────────────────────────
// Роуты
// ─────────────────────────────────────────────────────────────────────────

// GET /planners — список планировщиков аккаунта. owner/admin: шаблоны могут содержать
// предзаполненные данные (суммы/исполнители) — не отдаём рядовым ролям.
plannersRouter.get('/planners', onlyAdmins, wrap(async (_req, res) => {
  res.json(await listPlanners());
}));

// POST /planners — создать (owner/admin). created_by = текущий пользователь.
plannersRouter.post('/planners', onlyAdmins, wrap(async (req, res) => {
  const input = createSchema.parse(req.body ?? {});
  const created = await createPlanner({ ...input, createdBy: req.auth!.userId });
  res.status(201).json(created);
}));

// PATCH /planners/:id — частичное обновление (owner/admin).
plannersRouter.patch('/planners/:id', onlyAdmins, wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const patch = updateSchema.parse(req.body ?? {});
  res.json(await updatePlanner(id, patch));
}));

// DELETE /planners/:id — удалить (owner/admin).
plannersRouter.delete('/planners/:id', onlyAdmins, wrap(async (req, res) => {
  const id = parseId(req.params.id);
  await deletePlanner(id);
  res.json({ ok: true });
}));

// POST /planners/:id/run — запустить немедленно (owner/admin; не сдвигает расписание).
plannersRouter.post('/planners/:id/run', onlyAdmins, wrap(async (req, res) => {
  const id = parseId(req.params.id);
  res.json(await runPlannerNow(id));
}));
