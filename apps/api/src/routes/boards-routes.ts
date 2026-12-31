import { MAX_RETURN_NOTE_LEN, taskReturnReasonSchema, t } from '@avateam/shared';
import express from 'express';
import { z } from 'zod';
import { requireRole, viewerOf } from '../auth/middleware.js';
import { pool } from '../db.js';
import { assertMayChangeTask, getRecord, rightsOfViewer, type Viewer } from '../records.js';
import {
  boardArchiveIdsSchema,
  boardColumnIdsSchema,
  boardQuickCardAssigneeIdsSchema,
  boundedArray,
} from '../security/bounded-array.js';
import { assertMayHandleTicket } from '../helpdesk/rights.js';
import {
  listBoards, createBoard, updateBoard, deleteBoard, boardCards, boardCandidates, removeCard,
  updateColumn, createColumn, reorderColumns, createCardInColumn, deleteColumn, setEstimate,
  boardSummary, boardTransitions, closeBoard, boardResults, archiveBoards, unarchiveBoards, myCards, boardTaskPage,
  assertBoardAccess, assertBoardCreate, assertBoardManage, assertBoardUpdate,
  assertCardCreate, assertColumnAccess, assertColumnManage, moveRecord as moveOnBoard,
} from '../dev/boards.js';
import { assertProjectAccess } from '../dev/project-access.js';
import { enableMoveOnStatusBatch } from '../dev/board-move-batch.js';
import { AMBIGUOUS_MODES, transferDisciplineFromTags } from '../dev/discipline-from-tags.js';
import { assertSprintReady, SPRINT_CAPACITY_MAX } from '../dev/sprint-plan.js';
import { isReleaseCloseQuestion } from '../dev/release-close.js';
import { sprintDecisionsSchema } from './sprint-decisions-schema.js';
import { projectRows, projectDetail } from '../dev/project-analytics.js';
import { getProjectCode, normalizeProjectParentId, projectRepoOptions, saveProjectCode } from '../dev/project-code.js';
import { deploySchemeSettings, saveDeployScheme, schemeImpact, schemeRepos, seenEnvironments, takeProductScheme } from '../dev/deploy-scheme.js';
import { myProjectRoles, projectMembers, saveMemberRoles } from '../dev/project-roles.js';
import { suggestKeyForProject } from '../dev/project-key.js';
import { syncProjectIssues } from '../dev/project-issue-sync.js';
import { deleteEmptyProject } from '../dev/project-delete.js';
import { getProjectLogo, removeProjectLogo, saveProjectLogo } from '../dev/project-logo.js';
import { AVATAR_UPLOAD_MAX_BYTES, normalizeAvatar } from '../user-avatar.js';
import { withWorkDetails } from '../dev/my-work.js';
import { projectTaskProgress } from '../project-progress.js';
import { createApiRouter, taskViewQuerySchema, wrap } from './shared.js';

export const boardsRouter = createApiRouter();

// ─── Доски разработки ─────────────────────────────────────────────────────────
// Колонка принадлежит доске, а не типу объекта. Статус меняет только перенос в
// первичном размещении — через ту же setStatus, что и ручная смена.

const gitMrRuleSchema = z.object({
  event: z.enum(['draft', 'opened', 'merged']),
  branch: z.string().trim().min(1).max(120),
  statusKey: z.string().trim().min(1).max(60).nullable(),
});

const boardSchema = z.object({
  name: z.string().trim().min(1).max(200),
  projectId: z.number().int().positive().safe().nullable().optional(),
  kind: z.enum(['standard', 'sprint', 'milestones']).optional(),
  startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  goal: z.string().max(2000).nullable().optional(),
  // Ёмкость доски-спринта в очках (GitLab #391).
  capacity: z.number().positive('Ёмкость спринта — больше нуля').max(SPRINT_CAPACITY_MAX).nullable().optional(),
  // Двигать ли карточку самой при смене статуса задачи (жучок №55).
  moveOnStatus: z.boolean().optional(),
  // Автозакрытие родителя и подзадач на уровне доски (GitLab #334).
  autoCloseParent: z.boolean().optional(),
  autoCloseChildren: z.boolean().optional(),
  // Шкала оценки карточек доски (GitLab #156).
  estimateScale: z.enum(['number', 'fibonacci', 'tshirt']).optional(),
  // Таблица правил GitLab MR → статус по событию и целевой ветке (GitLab #355).
  gitMrRules: boundedArray(gitMrRuleSchema, 50).nullable().optional(),
});

boardsRouter.get('/boards', wrap(async (req, res) => {
  const projectId = req.query.project ? Number(req.query.project) : null;
  res.json(await listBoards(Number.isFinite(projectId) ? projectId : null, viewerOf(req), taskViewQuerySchema.parse(req.query)));
}));

// Прежде чем разбирать настройки, проверяем доступ к объекту (#183).
// В модели остаются свои проверки для MCP и других прямых вызовов.
boardsRouter.post('/boards', wrap(async (req, res) => {
  const { projectId } = boardSchema.pick({ projectId: true }).parse(req.body);
  if (projectId != null) await assertProjectAccess(projectId, viewerOf(req));
  await assertBoardCreate(projectId ?? null, viewerOf(req));
  const input = boardSchema.parse(req.body);
  // Доска-спринт начинается по дате, отдельной кнопки запуска нет: правило
  // «без дат, цели и ёмкости не запустить» для неё проверяется при создании.
  if (input.kind === 'sprint') {
    assertSprintReady({
      startsOn: input.startsOn ?? null, endsOn: input.endsOn ?? null, goal: input.goal ?? null, capacity: input.capacity ?? null,
    });
  }
  res.status(201).json(await createBoard(input, req.auth!.userId, viewerOf(req)));
}));

// Редактирование доски: имя, тип, сроки и цель спринта (запрос команды, №6).
boardsRouter.patch('/boards/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const projectId = boardSchema.shape.projectId.parse(req.body?.projectId);
  await assertBoardUpdate(id, projectId, viewerOf(req));
  const patch = boardSchema.partial().parse(req.body ?? {});
  res.json(await updateBoard(id, patch, viewerOf(req)));
}));

// Порядок досок задаётся целиком: список идентификаторов в нужной
// последовательности. Так перестановка не зависит от порядка доставки запросов.

// Переименования проекта через префиксы досок больше нет: проект — запись, и
// правится она обычным PATCH /api/records/:id. Оставлять второй способ значило
// бы держать две правды о том, как проект называется.

boardsRouter.delete('/boards/:id', wrap(async (req, res) => {
  const ok = await deleteBoard(Number(req.params.id), viewerOf(req));
  if (!ok) return res.status(404).json({ error: t('Доска не найдена') });
  res.json({ ok: true });
}));

boardsRouter.get('/boards/:id/cards', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Доска не найдена') }); return; }
  res.json(await boardCards(id, viewerOf(req), taskViewQuerySchema.parse(req.query)));
}));

boardsRouter.get('/boards/:id/transitions', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Доска не найдена') }); return; }
  res.json(await boardTransitions(id, viewerOf(req)));
}));

boardsRouter.get('/boards/:id/candidates', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Доска не найдена') }); return; }
  const q = String(req.query.q ?? '').slice(0, 100);
  await assertBoardAccess(id, viewerOf(req));
  if (q.trim().length < 2) { res.json([]); return; }
  res.json(await boardCandidates(id, q, viewerOf(req)));
}));

boardsRouter.delete('/boards/:id/cards/:recordId', wrap(async (req, res) => {
  const boardId = Number(req.params.id);
  const recordId = Number(req.params.recordId);
  if (!Number.isInteger(boardId) || !Number.isInteger(recordId)) {
    res.status(404).json({ error: t('Карточка не найдена') }); return;
  }
  if (!(await getRecord(recordId, viewerOf(req)))) {
    res.status(404).json({ error: t('Карточка не найдена') }); return;
  }
  await assertMayChangeTask(recordId, req.auth!.userId);
  const result = await removeCard(boardId, recordId, req.auth!.userId, viewerOf(req));
  if (!result.removed) { res.status(404).json({ error: t('Карточка не найдена') }); return; }
  // keptProject — проект закрытой доски, оставленный задаче: интерфейс
  // говорит об этом вслух, а не меняет проект молча (жучок №158).
  res.json({ ok: true, keptProject: result.keptProject });
}));

const columnPatchSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  color: z.string().trim().max(32).nullable().optional(),
  // Стадия — не украшение: по ней кружок «выполнить» ищет колонку «Готово».
  // Перечисление, а не строка: неизвестная стадия сделала бы колонку невидимой
  // для всей логики доски, и заметили бы это не сразу.
  stage: z.enum(['backlog', 'active', 'waiting', 'review', 'done', 'cancelled']).optional(),
  statusKey: z.string().trim().max(60).nullable().optional(),
  wipLimit: z.number().int().min(1).max(99).nullable().optional(),
});

boardsRouter.patch('/boards/columns/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Колонка не найдена') }); return; }
  await assertColumnManage(id, viewerOf(req));
  const ok = await updateColumn(id, columnPatchSchema.parse(req.body), viewerOf(req));
  if (!ok) { res.status(404).json({ error: t('Колонка не найдена') }); return; }
  res.json({ ok: true });
}));

// Порядок колонок доски. Отдельный маршрут, а не поле в patch колонки: позиция
// одной колонки без остальных бессмысленна — переставляют весь ряд сразу.
const columnOrderSchema = z.object({
  columnIds: boardColumnIdsSchema,
});

boardsRouter.patch('/boards/:id/columns/order', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Доска не найдена') }); return; }
  await assertBoardManage(id, viewerOf(req));
  const { columnIds } = columnOrderSchema.parse(req.body);
  res.json({ columns: await reorderColumns(id, columnIds, viewerOf(req)) });
}));

// Свои задачи со всех досок. Личный маршрут: чужой список дел здесь не
// спрашивают — для этого есть фильтр по исполнителю на самой доске.
boardsRouter.get('/boards/my-cards', wrap(async (req, res) => {
  const includeDone = req.query.done === '1';
  res.json(await myCards(req.auth!.userId, includeDone, viewerOf(req)));
}));

const boardTaskListQuery = z.object({
  scope: z.enum(['mine', 'all', 'user', 'created', 'watching']).default('mine'),
  userId: z.string().regex(/^[1-9]\d{0,14}$/).transform(Number).optional(),
  done: z.enum(['0', '1']).default('0'),
  // Уже показанные блоками «Моей работы» (GitLab #388): их меньше суммы пределов блоков.
  exclude: z.string().regex(/^[1-9]\d{0,14}(,[1-9]\d{0,14}){0,99}$/).transform((v) => v.split(',').map(Number)).optional(),
  // Дочитать шаг пути, релиз и оценку строк страницы.
  details: z.enum(['0', '1']).default('0'),
  offset: z.string().regex(/^(0|[1-9]\d{0,14})$/).transform(Number).optional(),
}).strict();

boardsRouter.get('/boards/task-list', wrap(async (req, res) => {
  const { scope, userId, done, exclude, offset, details } = boardTaskListQuery.parse(req.query);
  const viewer = viewerOf(req);
  const page = await boardTaskPage(viewer, {
    scope, includeDone: done === '1', offset: offset ?? 0, ...(userId ? { userId } : {}), ...(exclude ? { exclude } : {}),
  });
  res.json(details === '1' ? { ...page, items: await withWorkDetails(viewer, page.items) } : page);
}));

boardsRouter.get('/boards/:id/summary', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Доска не найдена') }); return; }
  res.json(await boardSummary(id, viewerOf(req), taskViewQuerySchema.parse(req.query)));
}));

const estimateSchema = z.object({ points: z.number().min(0).max(999).nullable() });

boardsRouter.patch('/boards/cards/:recordId/estimate', wrap(async (req, res) => {
  const recordId = Number(req.params.recordId);
  if (!Number.isInteger(recordId) || recordId <= 0) { res.status(404).json({ error: t('Задача не найдена') }); return; }
  if (!(await getRecord(recordId, viewerOf(req)))) {
    res.status(404).json({ error: t('Задача не найдена') }); return;
  }
  await assertMayChangeTask(recordId, req.auth!.userId);
  const { points } = estimateSchema.parse(req.body);
  const ok = await setEstimate(recordId, points, viewerOf(req));
  if (!ok) { res.status(404).json({ error: t('Задача не найдена') }); return; }
  res.json({ ok: true });
}));

const positiveIntParam = z.coerce.number().int().positive().safe();

boardsRouter.get('/boards/results', wrap(async (req, res) => {
  const rawLimit = req.query.limit;
  const limit = rawLimit === undefined || rawLimit === '' ? undefined : Math.min(50, positiveIntParam.parse(rawLimit));
  res.json(await boardResults(limit, viewerOf(req)));
}));

// Аналитика по проектам: сводка по всем и разбор одного (динамика по неделям,
// кто сколько сделал). Только для сотрудников: это внутренние показатели
// работы, клиенту в аккаунте они не адресованы.
boardsRouter.get('/projects/analytics', wrap(async (req, res) => {
  if (!viewerOf(req).isStaff) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const rawWeeks = req.query.weeks;
  const weeks = rawWeeks === undefined || rawWeeks === '' ? undefined : positiveIntParam.parse(rawWeeks);
  res.json(await projectRows(weeks, viewerOf(req)));
}));

boardsRouter.get('/projects/:id/analytics', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (!viewer.isStaff) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Проект не найден') }); return; }
  const rawWeeks = req.query.weeks;
  const weeks = rawWeeks === undefined || rawWeeks === '' ? undefined : positiveIntParam.parse(rawWeeks);
  const detail = await projectDetail(id, weeks, viewer);
  if (!detail) { res.status(404).json({ error: t('Проект не найден') }); return; }
  const rights = await rightsOfViewer(id, viewer);
  res.json({ ...detail, canCreateDocument: rights?.edit === true });
}));

// Продукт и код проекта (GitLab #358): признак «Продукт», где код, репозитории.
// Читают сотрудники, видящие проект; меняет тот, кто вправе править проект.
boardsRouter.get('/projects/:id/code', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (!viewer.isStaff) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Проект не найден') }); return; }
  await assertProjectAccess(id, viewer);
  const rights = await rightsOfViewer(id, viewer);
  if (!rights) { res.status(404).json({ error: t('Проект не найден') }); return; }
  const [code, options] = await Promise.all([getProjectCode(id, viewer), projectRepoOptions()]);
  // Проекту без ключа предлагаем ключ из названия — подставить его решает человек.
  const suggestedTaskKey = code.taskKey || rights.edit !== true ? null : await suggestKeyForProject(id);
  res.json({ ...code, suggestedTaskKey, repoOptions: options, canManage: rights.edit === true });
}));

boardsRouter.put('/projects/:id/code', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (!viewer.isStaff) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Проект не найден') }); return; }
  await assertProjectAccess(id, viewer);
  const rights = await rightsOfViewer(id, viewer);
  if (!rights) { res.status(404).json({ error: t('Проект не найден') }); return; }
  if (!rights.edit) { res.status(403).json({ error: t('Нет права менять проект') }); return; }
  // Вложить можно только в проект, который человек сам видит (#734: нормализуем число и строку до проверки доступа).
  const rawParentId = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? (req.body as { parentId?: unknown }).parentId
    : undefined;
  if (rawParentId !== undefined) {
    const parentId = normalizeProjectParentId(rawParentId);
    if (parentId != null) await assertProjectAccess(parentId, viewer);
  }
  const code = await saveProjectCode(id, req.body, viewer);
  res.json({
    ...code, suggestedTaskKey: code.taskKey ? null : await suggestKeyForProject(id),
    repoOptions: await projectRepoOptions(), canManage: true,
  });
}));

// Схема выкладки проекта (GitLab #383): этапы, ветки, окружения и правило «На проверке».
// Права те же, что у настроек кода: читают сотрудники, видящие проект, меняет вправе править проект.
// scheme — своя схема, как и раньше; взятая у продукта приходит отдельно и только тому, кто продукт видит (#386).
async function deploySchemeView(id: number, viewer: Viewer, canManage: boolean) {
  const [settings, repos, seen] = await Promise.all([deploySchemeSettings(id, viewer), schemeRepos(id), seenEnvironments(id)]);
  const { own, source, scheme, product, parentProduct, mismatch, heirs } = settings;
  return {
    scheme: own, productScheme: source === 'product' ? scheme : null, product, parentProduct, mismatch, heirs, repos, seen, canManage,
  };
}

boardsRouter.get('/projects/:id/deploy-scheme', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (!viewer.isStaff) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Проект не найден') }); return; }
  await assertProjectAccess(id, viewer);
  const rights = await rightsOfViewer(id, viewer);
  if (!rights) { res.status(404).json({ error: t('Проект не найден') }); return; }
  res.json(await deploySchemeView(id, viewer, rights.edit === true));
}));

boardsRouter.put('/projects/:id/deploy-scheme', wrap(async (req, res) => {
  const id = await projectToManage(req, res);
  if (id == null) return;
  const viewer = viewerOf(req);
  await saveDeployScheme(id, req.body, viewer.userId);
  res.json(await deploySchemeView(id, viewer, true));
}));

// Брать схему у продукта: свои этапы остаются в базе, но не действуют (GitLab #386).
boardsRouter.post('/projects/:id/deploy-scheme/from-product', wrap(async (req, res) => {
  const id = await projectToManage(req, res);
  if (id == null) return;
  const viewer = viewerOf(req);
  await takeProductScheme(id, viewer);
  res.json(await deploySchemeView(id, viewer, true));
}));

// Кого затронет отметка «Сам продукт» (без parentId) или перенос проекта (?parentId=, пусто — на верхний уровень).
boardsRouter.get('/projects/:id/deploy-scheme/impact', wrap(async (req, res) => {
  const id = await projectToManage(req, res);
  if (id == null) return;
  const viewer = viewerOf(req);
  const raw = req.query.parentId;
  const parentId = raw === undefined ? undefined : raw === '' ? null : Number(raw);
  if (parentId != null) {
    if (!Number.isSafeInteger(parentId) || parentId <= 0) { res.status(400).json({ error: t('Неверный родительский проект') }); return; }
    await assertProjectAccess(parentId, viewer);
  }
  res.json(await schemeImpact(id, viewer, parentId));
}));

// Роли участников (GitLab #397). Роль прав не меняет: её назначает тот, кто вправе
// менять проект, а команду и доступ по-прежнему ведут маршруты /records/:id/assignees.
boardsRouter.get('/projects/my-roles', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (!viewer.isStaff) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  res.json(await myProjectRoles(viewer));
}));

boardsRouter.get('/projects/:id/members', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (!viewer.isStaff) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Проект не найден') }); return; }
  await assertProjectAccess(id, viewer);
  const rights = await rightsOfViewer(id, viewer);
  if (!rights) { res.status(404).json({ error: t('Проект не найден') }); return; }
  res.json({ members: await projectMembers(id), canManage: rights.edit === true });
}));

boardsRouter.put('/projects/:id/members/:userId/roles', wrap(async (req, res) => {
  const id = await projectToManage(req, res);
  if (id == null) return;
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId) || userId <= 0) { res.status(404).json({ error: t('Сотрудник не найден') }); return; }
  res.json({ members: await saveMemberRoles(id, userId, req.body, viewerOf(req).userId), canManage: true });
}));

// Логотип проекта (GitLab #372). Смотреть — кто видит проект; менять — кто вправе менять проект.
boardsRouter.get('/projects/:id/logo', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Логотип не найден') }); return; }
  await assertProjectAccess(id, viewerOf(req));
  const data = await getProjectLogo(id);
  if (!data) { res.status(404).json({ error: t('Логотип не найден') }); return; }
  res.set({
    'Content-Type': 'image/jpeg', 'Content-Length': String(data.length),
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
  });
  res.send(data);
}));

/** Право менять проект — то же, что у его настроек. Возвращает номер проекта или null, если уже ответили. */
async function projectToManage(req: express.Request, res: express.Response): Promise<number | null> {
  const viewer = viewerOf(req);
  if (!viewer.isStaff) { res.status(403).json({ error: t('Доступно сотрудникам') }); return null; }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Проект не найден') }); return null; }
  await assertProjectAccess(id, viewer);
  const rights = await rightsOfViewer(id, viewer);
  if (!rights) { res.status(404).json({ error: t('Проект не найден') }); return null; }
  if (!rights.edit) { res.status(403).json({ error: t('Нет права менять проект') }); return null; }
  return id;
}

const logoUpload = express.raw({ type: () => true, limit: AVATAR_UPLOAD_MAX_BYTES });
boardsRouter.put('/projects/:id/logo',
  // Права — до чтения тела: чужой файл не должен даже загружаться.
  (req, res, next) => {
    void projectToManage(req, res).then((id) => { if (id != null) next(); }).catch(next);
  },
  (req, res, next) => logoUpload(req, res, (err?: unknown) => {
    if ((err as { status?: number } | undefined)?.status === 413) {
      next(Object.assign(new Error('Логотип должен быть не больше 5 МБ'), { status: 413 }));
    } else next(err);
  }),
  wrap(async (req, res) => {
    const jpeg = await normalizeAvatar(req.body as Buffer);
    res.json(await saveProjectLogo(Number(req.params.id), jpeg, viewerOf(req).userId));
  }));

boardsRouter.delete('/projects/:id/logo', wrap(async (req, res) => {
  const id = await projectToManage(req, res);
  if (id == null) return;
  res.json(await removeProjectLogo(id, viewerOf(req).userId));
}));

// Удалить можно только пустой проект: с задачами — в архив (правило владельца, GitLab #372).
boardsRouter.delete('/projects/:id', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (!viewer.isStaff) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Проект не найден') }); return; }
  await assertProjectAccess(id, viewer);
  const rights = await rightsOfViewer(id, viewer);
  if (!rights) { res.status(404).json({ error: t('Проект не найден') }); return; }
  if (!rights.edit) { res.status(403).json({ error: t('Нет права менять проект') }); return; }
  res.json({ ok: true, ...(await deleteEmptyProject(id, viewer)) });
}));

// Завести открытые задачи GitLab из репозиториев проекта в проект (GitLab #372).
boardsRouter.post('/projects/:id/sync-issues', wrap(async (req, res) => {
  const id = await projectToManage(req, res);
  if (id == null) return;
  res.json(await syncProjectIssues(id, viewerOf(req)));
}));

// Прогресс проекта по задачам: закрыто из всех (GitLab #29, project-progress.ts).
// Не аналитика, а поле карточки — доступно всем, кто видит проект.
boardsRouter.get('/projects/:id/progress', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Проект не найден') }); return; }
  const progress = await projectTaskProgress(id, viewerOf(req));
  if (!progress) { res.status(404).json({ error: t('Проект не найден') }); return; }
  res.json(progress);
}));

const closeSchema = z.object({
  carryToBoardId: z.number().int().positive().nullable().optional(),
  carryoverBoardId: z.number().int().positive().nullable().optional(),
  carryoverRelease: z.string().trim().min(1).max(200).nullable().optional(),
  // Релиз продукта: куда уходят незакрытые задачи его проектов; null — в бэклог (GitLab #386).
  carryoverReleaseId: z.number().int().positive().nullable().optional(),
  forceLeaveOpen: z.boolean().optional(),
  // Отметка «цель спринта достигнута» — для Sprint Goal Success Rate.
  goalAchieved: z.boolean().nullable().optional(),
  // Доска-спринт: решение по каждой незаконченной задаче (GitLab #428).
  decisions: sprintDecisionsSchema.optional(),
});

const archiveSchema = z.object({ boardIds: boardArchiveIdsSchema });

const enableMoveOnStatusSchema = z.object({
  boardIds: boundedArray(z.number().int().positive(), 200).optional(),
  dryRun: z.boolean().optional(),
});

// Перенос направления работы из тегов в поле задачи (GitLab #359). По умолчанию —
// предпросмотр; запись и откат — только владелец и администратор.
const disciplineTransferSchema = z.object({
  dryRun: z.boolean().optional(), undo: z.boolean().optional(), ambiguous: z.enum(AMBIGUOUS_MODES).optional(),
}).strict();
boardsRouter.post('/dev/tasks/discipline-from-tags', requireRole('owner', 'admin'), wrap(async (req, res) => {
  res.json(await transferDisciplineFromTags(disciplineTransferSchema.parse(req.body ?? {})));
}));

// Массовое включение связи «статус ↔ колонка» с предпросмотром переносов (GitLab #336).
boardsRouter.post('/dev/boards/enable-move-on-status', requireRole('owner', 'admin'), wrap(async (req, res) => {
  const input = enableMoveOnStatusSchema.parse(req.body ?? {});
  res.json(await enableMoveOnStatusBatch(viewerOf(req), input));
}));

boardsRouter.post('/boards/archive', wrap(async (req, res) => {
  const { boardIds } = archiveSchema.parse(req.body);
  res.json(await archiveBoards(boardIds, req.auth!.userId, viewerOf(req)));
}));

// Возврат из архива: доски открываются, а отменённые архивацией задачи
// получают обратно прежний статус — иначе вернулась бы пустая разметка.
boardsRouter.post('/boards/unarchive', wrap(async (req, res) => {
  const { boardIds } = archiveSchema.parse(req.body);
  res.json(await unarchiveBoards(boardIds, req.auth!.userId, viewerOf(req)));
}));

boardsRouter.post('/boards/:id/close', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Доска не найдена') }); return; }
  await assertBoardManage(id, viewerOf(req));
  const { carryToBoardId, carryoverBoardId, carryoverRelease, carryoverReleaseId, forceLeaveOpen, goalAchieved, decisions } = closeSchema.parse(req.body ?? {});
  const targetBoardId = carryoverBoardId ?? carryToBoardId ?? null;
  try {
    res.json(await closeBoard(id, req.auth!.userId, targetBoardId, goalAchieved ?? null, viewerOf(req), {
      carryoverRelease: carryoverRelease ?? null,
      carryoverReleaseId,
      forceLeaveOpen,
      decisions,
    }));
  } catch (err) {
    if (isReleaseCloseQuestion(err)) {
      res.status(409).json(err.toResponseBody());
      return;
    }
    throw err;
  }
}));

// Быстрое создание в колонке. Исполнитель и срок обязательны схемой, а не
// добротой клиента: правило домена задач действует и на доске.
// Быстрая карточка на доске «Разработки»: исполнитель и срок необязательны —
// задачу заводят в бэклог, а разбирают на планировании.
const quickCardSchema = z.object({
  columnId: z.number().int().positive().safe(),
  title: z.string().trim().min(1).max(300),
  // Исполнителей может быть несколько (жучок №59). Одиночный assigneeId
  // оставлен: им пользуются MCP-клиенты и старые вкладки, ещё не перезагрузившие
  // фронт, — убрать его значит сломать создание карточек на ровном месте.
  assigneeId: z.number().int().positive().nullable().optional(),
  assigneeIds: boardQuickCardAssigneeIdsSchema,
  dueAt: z.string().min(4).nullable().optional(),
  estimate: z.number().min(0).max(999).nullable().optional(),
  // Согласие завести карточку сверх WIP-лимита колонки (GitLab #107).
  overWip: z.boolean().optional(),
});

const columnCreateSchema = z.object({
  name: z.string().trim().min(1).max(60),
  stage: z.enum(['backlog', 'active', 'waiting', 'review', 'done', 'cancelled']).optional(),
});

boardsRouter.post('/boards/:id/columns', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Доска не найдена') }); return; }
  await assertBoardManage(id, viewerOf(req));
  const { name, stage } = columnCreateSchema.parse(req.body);
  res.status(201).json(await createColumn(id, name, stage, viewerOf(req)));
}));

// Удаление колонки. moveTo обязателен, если в колонке есть карточки: иначе
// удаление колонки стирало бы чужую работу молча.
boardsRouter.delete('/boards/:id/columns/:columnId', wrap(async (req, res) => {
  const boardId = Number(req.params.id);
  const columnId = Number(req.params.columnId);
  if (!Number.isInteger(boardId) || !Number.isInteger(columnId)) {
    res.status(404).json({ error: t('Колонка не найдена') }); return;
  }
  await assertColumnManage(columnId, viewerOf(req), boardId);
  const moveToRaw = req.query.moveTo;
  const moveTo = moveToRaw != null && String(moveToRaw).length > 0 ? Number(moveToRaw) : null;
  if (moveTo != null && !Number.isInteger(moveTo)) {
    res.status(400).json({ error: t('Неверная колонка для переноса') }); return;
  }
  res.json(await deleteColumn(boardId, columnId, moveTo, viewerOf(req)));
}));

boardsRouter.post('/boards/cards', wrap(async (req, res) => {
  const { columnId } = quickCardSchema.pick({ columnId: true }).parse(req.body);
  await assertCardCreate(columnId, viewerOf(req));
  const input = quickCardSchema.parse(req.body);
  res.status(201).json(await createCardInColumn(input, req.auth!.userId, viewerOf(req)));
}));

boardsRouter.post('/boards/move', wrap(async (req, res) => {
  const { recordId, columnId, fromBoardId } = z.object({
    recordId: z.number().int().positive().safe(),
    columnId: z.number().int().positive().safe(),
    fromBoardId: z.number().int().positive().safe().optional(),
  }).parse(req.body);
  const targetBoardId = await assertColumnAccess(columnId, viewerOf(req));
  if (fromBoardId != null && fromBoardId !== targetBoardId) await assertBoardAccess(fromBoardId, viewerOf(req));

  // Права на запись — те же, что на её просмотр и правку: доска не должна
  // становиться обходным путём к чужим задачам.
  const record = await getRecord(recordId, viewerOf(req));
  if (!record) {
    return res.status(404).json({ error: t('Запись не найдена') });
  }
  await assertMayChangeTask(recordId, req.auth!.userId);
  // Обращение ведут его исполнитель и owner/admin (helpdesk/rights.ts): перенос
  // карточки меняет статус, и без этой проверки доска была обходом правила,
  // которое карточка обращения соблюдает (GitLab #91). Для задач — no-op.
  await assertMayHandleTicket(recordId, { userId: req.auth!.userId, role: req.auth!.role });
  // На доски разработки попадают только задачи (object_type.key === 'task').
  // Обращения и иные типы не смешиваются с доской: для передачи обращения в
  // разработку создаётся отдельная связанная задача через /escalate-dev.
  const typeKey: string | null = typeof record.objectTypeKey === 'string'
    ? record.objectTypeKey
    : ((await pool.query<{ typeKey: string }>(
        'SELECT ot.key AS "typeKey" FROM records r JOIN object_types ot ON ot.id = r.object_type_id WHERE r.id = $1',
        [recordId],
      )).rows[0]?.typeKey ?? null);
  if (typeKey !== 'task') {
    return res.status(400).json({
      error: t('На доску разработки можно добавлять только задачи. Для передачи обращения используйте «В разработку».'),
    });
  }

  const { rank, reopen, closeChildren, overWip, comment, returnReason, returnNote } = z.object({
    rank: z.number().optional(),
    // Согласие вернуть закрытую задачу в работу (жучки №148, №158).
    reopen: z.boolean().optional(),
    // Согласие закрыть открытые подзадачи вместе с карточкой (жучок №226).
    closeChildren: z.boolean().optional(),
    // Согласие положить карточку сверх WIP-лимита колонки (GitLab #107).
    overWip: z.boolean().optional(),
    // Комментарий перехода, если правило статуса требует комментарий (GitLab #153).
    comment: z.string().max(4000).optional(),
    // Причина возврата чужой задачи с проверки или из закрытых (GitLab #404).
    returnReason: taskReturnReasonSchema.optional(),
    returnNote: z.string().max(MAX_RETURN_NOTE_LEN).optional(),
  }).parse(req.body);

  res.json(await moveOnBoard(recordId, columnId, req.auth!.userId, rank, fromBoardId, viewerOf(req), {
    reopen, closeChildren, checkWip: true, overWip, comment, returnReason, returnNote,
  }));
}));
