// HTTP-маршруты апдейтов статуса проектов («в графике / под риском / отстаёт»),
// ленты проектной истории и сравнения снимков плана «план тогда / план сейчас»
// (GitLab #160, #345).

import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import {
  PROJECT_HISTORY_KINDS,
  createProjectSnapshot,
  createProjectUpdate,
  getProjectSnapshotDiff,
  getProjectsHealthSummary,
  listProjectHistory,
  listProjectSnapshots,
  listProjectUpdates,
  type ProjectHistoryKind,
} from '../dev/project-updates.js';
import { readProjectsOverview } from '../dev/projects-overview.js';
import { boundedArray } from '../security/bounded-array.js';
import { createApiRouter, wrap } from './shared.js';
import { t } from '@avateam/shared';

export const devProjectUpdatesRouter = createApiRouter();

const positiveId = z.coerce.number().int().positive();
const historyKindEnum = z.enum(PROJECT_HISTORY_KINDS);
const historyKindsSchema = boundedArray(historyKindEnum, PROJECT_HISTORY_KINDS.length);

const listLimitQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(300).optional(),
});

const createUpdateBodySchema = z.object({
  health: z.enum(['on_track', 'at_risk', 'off_track']),
  summary: z.string().trim().min(1, 'Опишите текущее состояние проекта').max(8000),
  createSnapshot: z.boolean().optional(),
  snapshotLabel: z.string().trim().max(200).optional(),
}).strict();

const historyQuerySchema = z.object({
  kind: historyKindEnum.optional(),
  kinds: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(300).optional(),
});

const createSnapshotBodySchema = z.object({
  label: z.string().trim().min(1, 'Укажите название снимка плана').max(200),
}).strict();

const snapshotDiffQuerySchema = z.object({
  fromId: z.coerce.number().int().positive(),
  toId: z.string().trim().max(32).optional(),
});

function parseToId(raw: string | undefined): number | 'now' {
  if (!raw || raw === 'now') return 'now';
  const parsed = positiveId.safeParse(raw);
  if (!parsed.success) {
    throw Object.assign(new Error('Параметр toId должен быть номером снимка или "now"'), { status: 400 });
  }
  return parsed.data;
}

function parseKindsList(raw: string | undefined): ProjectHistoryKind[] | undefined {
  if (!raw) return undefined;
  const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return undefined;
  return historyKindsSchema.parse(parts);
}

// Статический маршрут сводки регистрируем до параметрических /dev/projects/:projectId/*.
devProjectUpdatesRouter.get('/dev/projects/health-summary', wrap(async (req, res) => {
  res.json(await getProjectsHealthSummary(viewerOf(req)));
}));

// Экран «Проекты» целиком: продукты и строка каждого проекта (GitLab #389). Внутренние
// показатели работы — только сотрудникам, как и аналитика проектов.
devProjectUpdatesRouter.get('/dev/projects/overview', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (!viewer.isStaff) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  res.json(await readProjectsOverview(viewer));
}));

devProjectUpdatesRouter.get('/dev/projects/:projectId/updates', wrap(async (req, res) => {
  const projectId = positiveId.parse(req.params.projectId);
  const query = listLimitQuerySchema.parse(req.query);
  res.json(await listProjectUpdates(projectId, viewerOf(req), query));
}));

devProjectUpdatesRouter.post('/dev/projects/:projectId/updates', wrap(async (req, res) => {
  const projectId = positiveId.parse(req.params.projectId);
  const body = createUpdateBodySchema.parse(req.body ?? {});
  res.status(201).json(await createProjectUpdate(projectId, body, viewerOf(req)));
}));

devProjectUpdatesRouter.get('/dev/projects/:projectId/history', wrap(async (req, res) => {
  const projectId = positiveId.parse(req.params.projectId);
  const query = historyQuerySchema.parse(req.query);
  const kinds = parseKindsList(query.kinds);
  res.json(await listProjectHistory(projectId, viewerOf(req), {
    kind: query.kind,
    kinds,
    limit: query.limit,
  }));
}));

devProjectUpdatesRouter.get('/dev/projects/:projectId/snapshots/diff', wrap(async (req, res) => {
  const projectId = positiveId.parse(req.params.projectId);
  const query = snapshotDiffQuerySchema.parse(req.query);
  const toId = parseToId(query.toId);
  res.json(await getProjectSnapshotDiff(projectId, { fromId: query.fromId, toId }, viewerOf(req)));
}));

devProjectUpdatesRouter.get('/dev/projects/:projectId/snapshots', wrap(async (req, res) => {
  const projectId = positiveId.parse(req.params.projectId);
  const query = listLimitQuerySchema.parse(req.query);
  res.json(await listProjectSnapshots(projectId, viewerOf(req), query));
}));

devProjectUpdatesRouter.post('/dev/projects/:projectId/snapshots', wrap(async (req, res) => {
  const projectId = positiveId.parse(req.params.projectId);
  const body = createSnapshotBodySchema.parse(req.body ?? {});
  res.status(201).json(await createProjectSnapshot(projectId, body, viewerOf(req)));
}));
