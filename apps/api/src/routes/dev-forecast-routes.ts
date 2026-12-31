// HTTP-маршруты загрузки команды, недельной ёмкости, переназначения и прогноза
// Монте-Карло R5 (GitLab #343, #344).

import { z } from 'zod';
import { httpError } from '../dev/intake-common.js';
import { parseReportFilter, type ReportFilter } from '../dev/report-slice.js';
import { viewerOf } from '../auth/middleware.js';
import {
  getReleaseForecast,
  getWorkloadForecast,
  listUserCapacities,
  MAX_SCOPE_PROJECT_IDS,
  reassignWorkloadTask,
  simulateWhatIf,
  upsertUserCapacity,
} from '../dev/forecast-mc.js';
import { readPeopleLoad } from '../dev/people-load.js';
import { MAX_RELEASE_NAME_LEN } from '../dev/task-resolution.js';
import { boundedArray } from '../security/bounded-array.js';
import { createApiRouter, recordIdSchema, wrap } from './shared.js';
import { t } from '@avateam/shared';

export const devForecastRouter = createApiRouter();

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// Проекты выбранного продукта в строке запроса; «0» — продукт без проектов (пустой срез).
const projectIdsQuerySchema = z.string().max(4000).regex(/^\d+(,\d+)*$/, 'Некорректный список проектов')
  .refine((v) => {
    const parts = v.split(',');
    if (parts.length > MAX_SCOPE_PROJECT_IDS) return false;
    return parts.every((p) => {
      if (p.length > 16) return false;
      const n = Number(p);
      return Number.isSafeInteger(n) && n >= 0;
    });
  }, { message: 'Некорректный список проектов' })
  .transform((v) => v.split(',').map(Number).filter((id) => id > 0));

const projectIdsBodySchema = boundedArray(recordIdSchema, MAX_SCOPE_PROJECT_IDS);

const capacityUpsertSchema = z.object({
  mode: z.enum(['hours', 'tasks']).optional(),
  weeklyHours: z.number().min(0).max(168).optional(),
  weeklyTasks: z.number().min(0).max(500).optional(),
  vacationFrom: z.string().trim().regex(ISO_DAY_RE, 'Формат даты ГГГГ-ММ-ДД').nullable().optional(),
  vacationTo: z.string().trim().regex(ISO_DAY_RE, 'Формат даты ГГГГ-ММ-ДД').nullable().optional(),
  dutyHoursPerWeek: z.number().min(0).max(168).optional(),
});

const workloadQuerySchema = z.object({
  projectId: z.coerce.number().int().positive().optional(),
  projectIds: projectIdsQuerySchema.optional(),
  boardId: z.coerce.number().int().positive().optional(),
  // Срез отчёта: те же значения, что у отчёта руководителя.
  slice: z.string().max(20).optional(),
  discipline: z.string().max(40).optional(),
});

/** Срез из запроса загрузки; незнакомое значение — ошибка 400, а не «все». */
function workloadOptions(q: z.infer<typeof workloadQuerySchema>): Parameters<typeof getWorkloadForecast>[0] {
  const report = parseReportFilter(q);
  if ('error' in report) throw httpError(400, report.error);
  return {
    projectId: q.projectId,
    ...(q.projectIds !== undefined ? { projectIds: q.projectIds } : {}),
    boardId: q.boardId,
    report,
  };
}

const releaseForecastQuerySchema = z.object({
  boardId: z.coerce.number().int().positive().optional(),
  release: z.string().trim().max(MAX_RELEASE_NAME_LEN).optional(),
  projectId: z.coerce.number().int().positive().optional(),
  projectIds: projectIdsQuerySchema.optional(),
  targetDate: z.string().trim().regex(ISO_DAY_RE, 'Формат даты ГГГГ-ММ-ДД').optional(),
  slice: z.string().max(20).optional(),
  discipline: z.string().max(40).optional(),
});

/** Срез из запроса прогноза и «что, если»; незнакомое значение — ошибка 400, а не «все». */
function reportOf(q: { slice?: string | null; discipline?: string | null }): ReportFilter {
  const report = parseReportFilter({ slice: q.slice ?? undefined, discipline: q.discipline ?? undefined });
  if ('error' in report) throw httpError(400, report.error);
  return report;
}

const whatIfCommonFields = {
  additionalTasks: z.coerce.number().int().min(1).max(200).optional(),
  targetUserId: z.coerce.number().int().positive().nullable().optional(),
  boardId: z.coerce.number().int().positive().nullable().optional(),
  projectId: z.coerce.number().int().positive().nullable().optional(),
  slice: z.string().max(20).nullable().optional(),
  discipline: z.string().max(40).nullable().optional(),
};

const whatIfQuerySchema = z.object({
  ...whatIfCommonFields,
  projectIds: projectIdsQuerySchema.optional(),
});

const whatIfBodySchema = z.object({
  ...whatIfCommonFields,
  projectIds: z.union([projectIdsBodySchema, projectIdsQuerySchema]).nullable().optional(),
});

const reassignBodySchema = z.object({
  recordId: z.number().int().positive(),
  fromUserId: z.number().int().positive().nullable().optional(),
  toUserId: z.number().int().positive(),
});

devForecastRouter.get('/dev/capacity', wrap(async (req, res) => {
  res.json(await listUserCapacities(viewerOf(req)));
}));

devForecastRouter.put('/dev/capacity/:userId', wrap(async (req, res) => {
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId) || userId <= 0) {
    res.status(404).json({ error: t('Сотрудник не найден') });
    return;
  }
  const input = capacityUpsertSchema.parse(req.body ?? {});
  res.json(await upsertUserCapacity(userId, input, viewerOf(req)));
}));

// Экран «Люди и загрузка» (GitLab #395): идущие спринты, их задачи и ёмкость людей.
devForecastRouter.get('/dev/people-load', wrap(async (req, res) => {
  res.json(await readPeopleLoad(viewerOf(req)));
}));

devForecastRouter.get('/dev/workload', wrap(async (req, res) => {
  const query = workloadQuerySchema.parse(req.query);
  res.json(await getWorkloadForecast(workloadOptions(query), viewerOf(req)));
}));

devForecastRouter.get('/dev/forecast/workload', wrap(async (req, res) => {
  const query = workloadQuerySchema.parse(req.query);
  res.json(await getWorkloadForecast(workloadOptions(query), viewerOf(req)));
}));

devForecastRouter.get('/dev/forecast/release', wrap(async (req, res) => {
  const query = releaseForecastQuerySchema.parse(req.query);
  const { slice, discipline, ...rest } = query;
  res.json(await getReleaseForecast({ ...rest, report: reportOf({ slice, discipline }) }, viewerOf(req)));
}));

devForecastRouter.get('/dev/forecast/what-if', wrap(async (req, res) => {
  const input = whatIfQuerySchema.parse(req.query);
  res.json(await simulateWhatIf({
    additionalTasks: input.additionalTasks,
    targetUserId: input.targetUserId ?? undefined,
    boardId: input.boardId ?? undefined,
    projectId: input.projectId ?? undefined,
    ...(input.projectIds !== undefined ? { projectIds: input.projectIds } : {}),
    report: reportOf(input),
  }, viewerOf(req)));
}));

devForecastRouter.post('/dev/forecast/what-if', wrap(async (req, res) => {
  const input = whatIfBodySchema.parse(req.body ?? {});
  res.json(await simulateWhatIf({
    additionalTasks: input.additionalTasks,
    targetUserId: input.targetUserId ?? undefined,
    boardId: input.boardId ?? undefined,
    projectId: input.projectId ?? undefined,
    ...(input.projectIds != null ? { projectIds: input.projectIds } : {}),
    report: reportOf(input),
  }, viewerOf(req)));
}));

devForecastRouter.post('/dev/workload/reassign', wrap(async (req, res) => {
  const input = reassignBodySchema.parse(req.body ?? {});
  res.json(await reassignWorkloadTask(input, viewerOf(req)));
}));
