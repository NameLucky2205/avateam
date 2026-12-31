// HTTP-маршруты релизов разработки: отчёт «Что сломали / Что починили» (#332)
// и закрытие релиза с переносом открытых задач (#342).

import { z } from 'zod';
import { parseReportFilter } from '../dev/report-slice.js';
import { viewerOf } from '../auth/middleware.js';
import { assertMayChangeTask, getRecord } from '../records.js';
import { getReleaseReport } from '../dev/release-report.js';
import {
  assertReleaseCloseAccess,
  closeReleaseBoard,
  isReleaseCloseQuestion,
  previewReleaseClose,
} from '../dev/release-close.js';
import { MAX_RELEASE_REASON, MAX_RELEASE_TASKS, MAX_RELEASE_VERSION, saveRelease, setTaskRelease } from '../dev/product-release-actions.js';
import { projectOfTask, releaseCandidates, releaseChoices, releasesOfTasks } from '../dev/product-releases.js';
import { MAX_RELEASE_TEXT, readReleaseCard, startRelease } from '../dev/release-passport.js';
import { createRelease, readReleaseBuild, suggestForRelease } from '../dev/release-build.js';
import { readReleaseList } from '../dev/release-list.js';
import { readReleaseTasks } from '../dev/release-tasks.js';
import { readProductVersionsOverview, readVersionPage } from '../dev/product-versions.js';
import {
  addVersionComment,
  MAX_RATING_COMMENT_LEN,
  MAX_VERSION_COMMENT_LEN,
  saveVersionRating,
  setProductSubscriptions,
} from '../dev/product-versions-actions.js';
import { MAX_RELEASE_NAME_LEN } from '../dev/task-resolution.js';
import { reportTaskRegression } from '../dev/regression.js';
import { readReleaseCrossProjectBlockers } from '../dev/cross-project-blockers.js';
import { createApiRouter, wrap } from './shared.js';
import { t } from '@avateam/shared';

export const devReleaseRouter = createApiRouter();

const releaseReportQuerySchema = z.object({
  release: z.string().trim().max(MAX_RELEASE_NAME_LEN).optional(),
  projectId: z.coerce.number().int().positive().optional(),
  // Срез отчёта: те же значения, что у отчёта руководителя.
  slice: z.string().max(20).optional(),
  discipline: z.string().max(40).optional(),
});

const releaseCloseDecisionSchema = z.object({
  recordId: z.coerce.number().int().positive().safe(),
  action: z.enum(['next_release', 'backlog', 'drop']),
  dropReason: z.enum(['outdated', 'duplicate', 'other_way', 'other']).optional(),
  dropNote: z.string().trim().max(MAX_RELEASE_REASON).optional(),
  targetReleaseId: z.coerce.number().int().positive().safe().nullable().optional(),
  targetBoardId: z.coerce.number().int().positive().safe().nullable().optional(),
  closeChildren: z.boolean().optional(),
});

const releaseCloseDefaultDecisionSchema = z.object({
  action: z.enum(['next_release', 'backlog', 'drop']),
  dropReason: z.enum(['outdated', 'duplicate', 'other_way', 'other']).optional(),
  dropNote: z.string().trim().max(MAX_RELEASE_REASON).optional(),
  targetReleaseId: z.coerce.number().int().positive().safe().nullable().optional(),
  targetBoardId: z.coerce.number().int().positive().safe().nullable().optional(),
  closeChildren: z.boolean().optional(),
});

const releaseCloseSchema = z.object({
  carryoverBoardId: z.number().int().positive().nullable().optional(),
  carryToBoardId: z.number().int().positive().nullable().optional(),
  carryoverRelease: z.string().trim().min(1).max(200).nullable().optional(),
  // Релиз продукта: куда уходят незакрытые задачи его проектов; null — в бэклог (GitLab #386).
  carryoverReleaseId: z.number().int().positive().nullable().optional(),
  // Решение по каждой незакрытой задаче (GitLab #427).
  decisions: z.array(releaseCloseDecisionSchema).max(MAX_RELEASE_TASKS).optional(),
  // Общее правило для всех открытых задач без индивидуального решения в decisions (#660).
  defaultDecision: releaseCloseDefaultDecisionSchema.nullable().optional(),
  forceLeaveOpen: z.boolean().optional(),
  goalAchieved: z.boolean().nullable().optional(),
});

devReleaseRouter.get('/dev/releases/report', wrap(async (req, res) => {
  const query = releaseReportQuerySchema.parse(req.query);
  const report = parseReportFilter(query);
  if ('error' in report) { res.status(400).json({ error: report.error }); return; }
  res.json(await getReleaseReport({ release: query.release, projectId: query.projectId, report }, viewerOf(req)));
}));

devReleaseRouter.get('/dev/releases/:boardId/close-check', wrap(async (req, res) => {
  const boardId = Number(req.params.boardId);
  if (!Number.isInteger(boardId) || boardId <= 0) { res.status(404).json({ error: t('Доска не найдена') }); return; }
  res.json(await previewReleaseClose(boardId, viewerOf(req)));
}));

// Кросс-проектные блокеры задач релиза как риск (#432).
devReleaseRouter.get('/dev/releases/:boardId/cross-blockers', wrap(async (req, res) => {
  const boardId = Number(req.params.boardId);
  if (!Number.isInteger(boardId) || boardId <= 0) { res.status(404).json({ error: t('Доска не найдена') }); return; }
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const data = await readReleaseCrossProjectBlockers(viewer, boardId);
  if (!data) { res.status(404).json({ error: t('Релиз не найден') }); return; }
  res.json(data);
}));

devReleaseRouter.post('/dev/releases/:boardId/close', wrap(async (req, res) => {
  const boardId = Number(req.params.boardId);
  if (!Number.isInteger(boardId) || boardId <= 0) { res.status(404).json({ error: t('Доска не найдена') }); return; }
  // Закрывает и ответственный за релиз; closeReleaseBoard проверит право ещё раз, уже держа доску.
  await assertReleaseCloseAccess(boardId, viewerOf(req));
  const input = releaseCloseSchema.parse(req.body ?? {});
  try {
    res.json(await closeReleaseBoard(boardId, req.auth!.userId, input, viewerOf(req)));
  } catch (err) {
    if (isReleaseCloseQuestion(err)) {
      res.status(409).json(err.toResponseBody());
      return;
    }
    throw err;
  }
}));

// Релизы продукта (GitLab #386). Доли посчитаны правами того, кто спрашивает.
const recordIdSchema = z.coerce.number().int().positive().safe();
const releaseTextSchema = z.string().trim().max(MAX_RELEASE_TEXT).nullable().optional();
const releaseSaveSchema = z.object({
  version: z.string().trim().max(MAX_RELEASE_VERSION).nullable().optional(),
  endsOn: z.string().date('Укажите срок датой').nullable().optional(),
  // Паспорт (GitLab #392): зачем, для кого, как поймём и кто отвечает.
  why: releaseTextSchema,
  audience: releaseTextSchema,
  success: releaseTextSchema,
  ownerId: z.number().int().positive().safe().nullable().optional(),
}).strict();
const taskReleaseSchema = z.object({
  recordIds: z.array(recordIdSchema).min(1).max(MAX_RELEASE_TASKS),
  releaseId: z.number().int().positive().safe().nullable(),
  move: z.boolean().optional(),
  // Добавляют из карточки релиза: у идущего там обязательна причина (GitLab #392).
  fromCard: z.boolean().optional(),
  reason: z.string().trim().max(MAX_RELEASE_REASON).nullable().optional(),
}).strict();

// Экран «Релизы»: релизы продукта, в который входит проект, или всех видимых продуктов (GitLab #392).
devReleaseRouter.get('/dev/product-releases', wrap(async (req, res) => {
  res.json(await readReleaseList(viewerOf(req), recordIdSchema.optional().parse(req.query.projectId) ?? null));
}));

// Завести релиз: доска вех продукта сразу становится релизом (GitLab #392).
const newReleaseSchema = z.object({
  productId: recordIdSchema,
  name: z.string().trim().min(1, 'Назовите релиз').max(MAX_RELEASE_NAME_LEN),
  version: z.string().trim().max(MAX_RELEASE_VERSION).nullable().optional(),
  endsOn: z.string().date('Укажите срок датой').nullable().optional(),
}).strict();
devReleaseRouter.post('/dev/product-releases', wrap(async (req, res) => {
  res.status(201).json(await createRelease(newReleaseSchema.parse(req.body ?? {}), viewerOf(req)));
}));

// Сборка релиза: ёмкость до срока, вехи и из чего состоит состав; build: null — релиз закрыт или не виден.
devReleaseRouter.get('/dev/product-releases/board/:boardId/build', wrap(async (req, res) => {
  res.json({ build: await readReleaseBuild(viewerOf(req), recordIdSchema.parse(req.params.boardId)) });
}));

// Что добавить в релиз из бэклога продукта.
devReleaseRouter.get('/dev/product-releases/board/:boardId/suggestions', wrap(async (req, res) => {
  res.json(await suggestForRelease(viewerOf(req), recordIdSchema.parse(req.params.boardId)));
}));

// Карточка релиза доски: доли, паспорт, состояние и изменения после старта; release: null — доска не релиз или человек его не видит.
devReleaseRouter.get('/dev/product-releases/board/:boardId', wrap(async (req, res) => {
  const boardId = recordIdSchema.parse(req.params.boardId);
  res.json({ release: await readReleaseCard(viewerOf(req), boardId) });
}));

// Задачи релиза для карточки: план, перенос, добавленное и ушедшее (GitLab #392).
devReleaseRouter.get('/dev/product-releases/board/:boardId/tasks', wrap(async (req, res) => {
  const found = await readReleaseTasks(viewerOf(req), recordIdSchema.parse(req.params.boardId));
  res.json(found ?? { tasks: [], gone: [] });
}));

// Сделать доску вех продукта релизом, поменять паспорт, версию и срок.
devReleaseRouter.put('/dev/product-releases/board/:boardId', wrap(async (req, res) => {
  const boardId = recordIdSchema.parse(req.params.boardId);
  res.json(await saveRelease(boardId, releaseSaveSchema.parse(req.body ?? {}), viewerOf(req)));
}));

// Запустить релиз: состав на старте запоминается, повторный запуск ничего не меняет.
devReleaseRouter.post('/dev/product-releases/board/:boardId/start', wrap(async (req, res) => {
  const boardId = recordIdSchema.parse(req.params.boardId);
  await startRelease(boardId, viewerOf(req));
  res.json({ release: await readReleaseCard(viewerOf(req), boardId) });
}));

// Поиск задач проектов продукта для состава релиза.
devReleaseRouter.get('/dev/product-releases/:releaseId/candidates', wrap(async (req, res) => {
  const releaseId = recordIdSchema.parse(req.params.releaseId);
  res.json({ items: await releaseCandidates(viewerOf(req), releaseId, z.string().max(200).parse(req.query.q ?? '')) });
}));

// Релиз задачи и куда её можно поставить — для карточки.
devReleaseRouter.get('/dev/product-releases/task/:recordId', wrap(async (req, res) => {
  const recordId = recordIdSchema.parse(req.params.recordId);
  const viewer = viewerOf(req);
  if (!(await getRecord(recordId, viewer))) { res.status(404).json({ error: t('Задача не найдена') }); return; }
  const [releases, choices] = await Promise.all([
    releasesOfTasks(viewer, [recordId]), projectOfTask(recordId).then((id) => releaseChoices(viewer, id)),
  ]);
  const canChange = choices.length > 0 && await assertMayChangeTask(recordId, viewer.userId).then(() => true, () => false);
  res.json({ release: releases.get(recordId) ?? null, choices, canChange });
}));

// Добавить задачи в релиз, перенести (move) или вынуть (releaseId: null).
devReleaseRouter.put('/dev/product-releases/tasks', wrap(async (req, res) => {
  const { recordIds, releaseId, ...opts } = taskReleaseSchema.parse(req.body ?? {});
  res.json(await setTaskRelease(recordIds, releaseId, viewerOf(req), opts));
}));

// Зафиксировать регрессию по закрытой задаче: переоткрыть или завести баг с brokenInReleaseId (#416).
const reportRegressionSchema = z.object({
  mode: z.enum(['reopen', 'create_bug']).optional(),
  brokenInReleaseId: recordIdSchema.nullable().optional(),
  title: z.string().trim().max(500).optional(),
  description: z.string().trim().max(4000).optional(),
  severity: z.string().trim().max(40).optional(),
  destination: z.enum(['intake', 'backlog']).optional(),
}).strict();

devReleaseRouter.post('/dev/tasks/:id/report-regression', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const body = reportRegressionSchema.parse(req.body ?? {});
  const result = await reportTaskRegression(id, body, viewerOf(req));
  res.status(result.mode === 'create_bug' ? 201 : 200).json(result);
}));

// Версии всех продуктов и страница версии (GitLab #393).
const versionKeyParamSchema = z.string().trim().regex(/^(deploy|release):[1-9][0-9]*$/, 'Некорректный ключ версии');
const versionRatingSchema = z.object({
  rating: z.enum(['ok', 'minor', 'major']),
  comment: z.string().trim().max(MAX_RATING_COMMENT_LEN).nullable().optional(),
  projectId: recordIdSchema.nullable().optional(),
}).strict();
const versionCommentSchema = z.object({
  body: z.string().trim().min(1, 'Напишите текст комментария').max(MAX_VERSION_COMMENT_LEN),
}).strict();
const productSubscriptionsSchema = z.object({
  productIds: z.array(recordIdSchema).min(1).max(100),
  subscribed: z.boolean(),
}).strict();

devReleaseRouter.get('/dev/product-versions', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  res.json(await readProductVersionsOverview(viewer, recordIdSchema.optional().parse(req.query.projectId) ?? null));
}));

devReleaseRouter.put('/dev/product-versions/subscriptions', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const input = productSubscriptionsSchema.parse(req.body ?? {});
  res.json(await setProductSubscriptions(viewer, input.productIds, input.subscribed));
}));

devReleaseRouter.get('/dev/product-versions/:productId/:versionKey', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const productId = recordIdSchema.parse(req.params.productId);
  const versionKey = versionKeyParamSchema.parse(req.params.versionKey);
  const page = await readVersionPage(viewer, productId, versionKey);
  if (!page) { res.status(404).json({ error: t('Версия не найдена') }); return; }
  res.json({ version: page });
}));

devReleaseRouter.put('/dev/product-versions/:productId/:versionKey/rating', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const productId = recordIdSchema.parse(req.params.productId);
  const versionKey = versionKeyParamSchema.parse(req.params.versionKey);
  const input = versionRatingSchema.parse(req.body ?? {});
  res.json(await saveVersionRating(viewer, productId, versionKey, input));
}));

devReleaseRouter.post('/dev/product-versions/:productId/:versionKey/comments', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const productId = recordIdSchema.parse(req.params.productId);
  const versionKey = versionKeyParamSchema.parse(req.params.versionKey);
  const input = versionCommentSchema.parse(req.body ?? {});
  res.status(201).json({ comment: await addVersionComment(viewer, productId, versionKey, input.body) });
}));
