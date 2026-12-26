// HTTP-маршруты выгрузки видов «Разработки» и проекта целиком в XLSX/CSV (GitLab #347).
// Монтируется в server.ts за requireAuth + runWithAccount + sectionGate.

import type { Response } from 'express';
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import { boundedArray } from '../security/bounded-array.js';
import {
  exportBoardView,
  exportProjectFull,
  exportTasksView,
  MAX_EXPORT_ROWS,
  parseExportAssigneeIds,
  type ExportFileResult,
  type TaskExportFilters,
} from '../dev/dev-export.js';
import { exportExecutiveSummary, exportManagerRisks } from '../dev/dev-export-reports.js';
import { httpError } from '../dev/intake-common.js';
import { parseReportFilter, type ReportFilter } from '../dev/report-slice.js';
import { createApiRouter, taskViewQuerySchema, wrap } from './shared.js';
import { t } from '@avateam/shared';

export const devExportRouter = createApiRouter();

const commonExportQuerySchema = taskViewQuerySchema.extend({
  format: z.enum(['xlsx', 'csv']).default('xlsx'),
  q: z.string().max(200).optional(),
  assigneeId: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.number().int().positive().safe()).optional(),
  assigneeIds: z.string().max(1024, 'Выберите не более 50 исполнителей для выгрузки').optional(),
  statusKey: z.string().max(60).optional(),
  severity: z.string().max(60).optional(),
  blocked: z.enum(['all', 'blocked', 'blocking']).optional(),
  overdue: z.enum(['1', 'true', '0', 'false']).optional(),
  columnId: z.coerce.number().int().positive().optional(),
  release: z.string().max(120).optional(),
  // Срез отчёта: выгрузка со страницы отчётов отдаёт те же задачи, что на экране.
  slice: z.string().max(20).optional(),
  discipline: z.string().max(40).optional(),
});

/** Срез из запроса; незнакомое значение — ошибка 400, а не «все». */
function reportFilterOf(q: { slice?: string; discipline?: string }): ReportFilter {
  const parsed = parseReportFilter(q);
  if ('error' in parsed) throw httpError(400, parsed.error);
  return parsed;
}

const tasksExportQuerySchema = commonExportQuerySchema.extend({
  projectId: z.coerce.number().int().positive().optional(),
  boardId: z.coerce.number().int().positive().optional(),
  scope: z.enum(['mine', 'all']).optional(),
});

const projectExportQuerySchema = z.object({
  format: z.enum(['xlsx', 'csv']).default('xlsx'),
  section: z.enum(['all', 'tasks', 'milestones', 'wiki', 'time']).default('all'),
});

function toFilters(q: z.infer<typeof tasksExportQuerySchema>): TaskExportFilters {
  return {
    taskScope: q.taskScope,
    taskUserId: q.taskUserId,
    q: q.q,
    assigneeId: q.assigneeId,
    assigneeIds: parseExportAssigneeIds(q.assigneeIds, q.assigneeId),
    statusKey: q.statusKey,
    severity: q.severity,
    blocked: q.blocked,
    overdue: q.overdue === '1' || q.overdue === 'true',
    columnId: q.columnId,
    release: q.release,
    report: reportFilterOf(q),
    projectId: q.projectId,
    boardId: q.boardId,
    scope: q.scope,
  };
}

function sendExportFile(res: Response, file: ExportFileResult): void {
  const asciiFallback = `export.${file.format}`;
  res.setHeader('Content-Type', file.contentType);
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.send(file.body);
}

const cardSelectionSchema = z.object({
  cardIds: boundedArray(z.number().int().positive().safe(), MAX_EXPORT_ROWS),
}).strict();

const sendBoardExport = wrap(async (req, res) => {
  const boardId = Number(req.params.boardId);
  if (!Number.isSafeInteger(boardId) || boardId <= 0) {
    res.status(404).json({ error: t('Доска не найдена') });
    return;
  }
  const q = commonExportQuerySchema.parse(req.query);
  const cardIds = req.method === 'POST' ? cardSelectionSchema.parse(req.body).cardIds : undefined;
  const file = await exportBoardView(boardId, q.format, toFilters(q), viewerOf(req), cardIds);
  sendExportFile(res, file);
});

devExportRouter.get('/dev/export/board/:boardId', sendBoardExport);
devExportRouter.post('/dev/export/board/:boardId', sendBoardExport);

const sendTaskExport = wrap(async (req, res) => {
  const q = tasksExportQuerySchema.parse(req.query);
  const cardIds = req.method === 'POST' ? cardSelectionSchema.parse(req.body).cardIds : undefined;
  const file = await exportTasksView(q.format, toFilters(q), viewerOf(req), cardIds);
  sendExportFile(res, file);
});

devExportRouter.get('/dev/export/tasks', sendTaskExport);
devExportRouter.post('/dev/export/tasks', sendTaskExport);

const reportQuery = z.object({ format: z.enum(['xlsx', 'csv']).default('xlsx') });
const riskQuery = reportQuery.extend({
  boardId: z.coerce.number().int().positive().safe(),
  riskKind: z.enum(['unestimated', 'overdue', 'stale', 'wip']),
  slice: z.string().max(20).optional(),
  discipline: z.string().max(40).optional(),
});
const executiveQuery = reportQuery.extend({
  productsOnly: z.enum(['1', 'true', '0', 'false']).optional(),
  kind: z.enum(['internal', 'external']).optional(),
});

devExportRouter.get('/dev/export/risks', wrap(async (req, res) => {
  const q = riskQuery.parse(req.query);
  sendExportFile(res, await exportManagerRisks(q.boardId, q.riskKind, q.format, viewerOf(req), reportFilterOf(q)));
}));

devExportRouter.get('/dev/export/executive', wrap(async (req, res) => {
  const q = executiveQuery.parse(req.query);
  const productsOnly = q.productsOnly === '1' || q.productsOnly === 'true';
  sendExportFile(res, await exportExecutiveSummary(q.format, viewerOf(req), productsOnly, q.kind ?? null));
}));

devExportRouter.get('/dev/export/project/:projectId', wrap(async (req, res) => {
  const projectId = Number(req.params.projectId);
  if (!Number.isSafeInteger(projectId) || projectId <= 0) {
    res.status(400).json({ error: t('Некорректный projectId') });
    return;
  }
  const q = projectExportQuerySchema.parse(req.query);
  const file = await exportProjectFull(projectId, q.format, viewerOf(req), q.section);
  sendExportFile(res, file);
}));
