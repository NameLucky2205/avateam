// HTTP-маршруты экрана «Отчёты» (GitLab #396). Прежние отчёты — в wiki-routes.ts, адреса те же.
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import { assertProjectAccess } from '../dev/project-access.js';
import { readReportMain, readReportTasks, REPORT_TASKS_LIMIT } from '../dev/report-main.js';
import { parseReportFilter } from '../dev/report-slice.js';
import { boundedArray } from '../security/bounded-array.js';
import { createApiRouter, wrap } from './shared.js';

export const devReportsRouter = createApiRouter();

const id = z.coerce.number().int().positive().safe();
const project = z.object({ projectId: id.optional() });
const options = z.object({ periods: z.coerce.number().int().min(3).max(12).default(6), releaseId: id.optional() });
const tasksBody = z.object({ ids: boundedArray(z.number().int().positive().safe(), REPORT_TASKS_LIMIT) }).strict();

devReportsRouter.get('/dev/reports/main', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const { projectId = null } = project.parse(req.query);
  // Сначала видимость проекта, потом разбор остальных полей: чужой проект отвечает 404, а не 400.
  if (projectId !== null) await assertProjectAccess(projectId, viewer);
  const { periods, releaseId = null } = options.parse(req.query);
  const filter = parseReportFilter(req.query);
  if ('error' in filter) { res.status(400).json({ error: filter.error }); return; }
  res.json(await readReportMain({ projectId, periods, releaseId, filter }, viewer));
}));

devReportsRouter.post('/dev/reports/tasks', wrap(async (req, res) => {
  const { ids } = tasksBody.parse(req.body ?? {});
  res.json(await readReportTasks(ids, viewerOf(req)));
}));
