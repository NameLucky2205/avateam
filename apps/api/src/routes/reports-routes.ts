import { z } from 'zod';
import { taskViewScopeFields, t } from '@avateam/shared';
import type { Role } from '../auth/sessions.js';
import { requireRole, viewerOf } from '../auth/middleware.js';
import { accountTimezone } from '../metamodel.js';
import { datesTimeZone } from '../user-timezone.js';
import { listViews, createView, updateView, deleteView } from '../views.js';
import {
  runReport, listReports, createReport, updateReport, renameReport, deleteReport, reportConfigSchema,
  assertReportVisible, canManageOwnedEntity,
  EXPORT_MAX_FLAT_ROWS, EXPORT_MAX_PIVOT_ROWS, EXPORT_MAX_PIVOT_COLUMNS,
} from '../reports.js';
import { drillDownRecords } from '../reports-drill.js';
import { resolveReportConfig } from '../reports-resolve.js';
import { reportToCsv } from '../reports-export.js';
import {
  listDashboards, createDashboard, renameDashboard, deleteDashboard,
  addDashboardItem, removeDashboardItem, setDashboardItemWidth,
  dashboardNameSchema, dashboardItemSchema, type DashboardActor,
} from '../dashboards.js';
import {
  listSubscriptions, createSubscription, setSubscriptionActive, deleteSubscription,
  subscriptionInputSchema,
} from '../report-subscriptions.js';
import {
  listReportMetrics, createReportMetric, deleteReportMetric, reportMetricInputSchema,
} from '../report-metrics.js';
import { getOverview, getOverviewRecords, type OverviewPeriod, type OverviewScope } from '../overview.js';
import { makeLimiter } from '../security/rate-limit.js';
import { createApiRouter, wrap } from './shared.js';

export const reportsRouter = createApiRouter();

const reportRunLimiter = makeLimiter(60_000, 60);
const reportDrillLimiter = makeLimiter(60_000, 60);
const reportExportLimiter = makeLimiter(60_000, 15);

// Сохранённые фильтры («планировщики» Planfix) и виды досок «Разработки» (#154).
const viewCreateSchema = z.object({
  name: z.string().trim().min(1, 'Укажите название фильтра').max(200),
  objectTypeKey: z.string().min(1).optional(),
  scope: z.string().min(1).max(80).nullable().optional(),
  isShared: z.boolean().optional(),
  conditions: z.object({}).passthrough().default({}),
  view: z.string().nullable().optional(),
  /** Правка: id заменяемого фильтра (см. views.ts:createView). */
  replaces: z.number().int().positive().optional(),
}).refine((v) => Boolean(v.objectTypeKey || v.scope), {
  message: 'Укажите objectTypeKey или scope',
});
const viewUpdateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  isShared: z.boolean().optional(),
  conditions: z.object({}).passthrough().optional(),
}).strict();
reportsRouter.get('/views', wrap(async (req, res) => {
  const key = z.string().min(1).parse(req.query.scope ?? req.query.type);
  res.json(await listViews(req.auth!.userId, key, viewerOf(req)));
}));
reportsRouter.post('/views', wrap(async (req, res) => {
  const input = viewCreateSchema.parse(req.body);
  res.status(201).json(await createView(req.auth!.userId, input, viewerOf(req)));
}));
reportsRouter.patch('/views/:id', wrap(async (req, res) => {
  const patch = viewUpdateSchema.parse(req.body ?? {});
  res.json(await updateView(req.auth!.userId, Number(req.params.id), patch, viewerOf(req)));
}));
reportsRouter.delete('/views/:id', wrap(async (req, res) => {
  await deleteView(req.auth!.userId, Number(req.params.id), viewerOf(req));
  res.json({ ok: true });
}));

// Конструктор отчётов: динамическая агрегация по записям (run — предпросмотр без
// сохранения) + CRUD сохранённых пресетов (аккаунт-скоуп). Все роли; видимость
// записей в runReport ограничена ролью viewer (owner/admin — все, member — свои).
// Окно дат (created_at записей) + скоуп по команде — опциональны, обратная
// совместимость сохранена (всё через runReport opts, который их игнорирует, если не задано).
const reportRunSchema = z.object({
  overviewScope: z.enum(['mine', 'team', 'all']).optional(),
  ...taskViewScopeFields,
  config: reportConfigSchema,
  // принимаем и дату YYYY-MM-DD (дашборд), и полный ISO-datetime
  dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}/).optional(),
  dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}/).optional(),
  teamId: z.number().int().positive().nullable().optional(),
});
// Выгрузка отчёта в CSV. POST, а не GET: конфиг отчёта — это тело, а не строка
// запроса. Подписи осей приходят с клиента: он их и показывает на экране.
const reportExportSchema = z.object({
  ...taskViewScopeFields,
  config: reportConfigSchema,
  dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}/).optional(),
  dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}/).optional(),
  teamId: z.number().int().positive().nullable().optional(),
  rowsTitle: z.string().min(1).max(120).optional(),
  columnsTitle: z.string().min(1).max(120).optional(),
  filename: z.string().min(1).max(120).optional(),
});
const reportCreateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  config: reportConfigSchema,
  shared: z.boolean().optional(),
});
const reportUpdateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  config: reportConfigSchema,
  shared: z.boolean().optional(),
}).strict();
// Провал в записи под ячейкой сводной. rowKey/colKey — ключи групп из ответа
// runReport; null означает «эта ось не сужается» (итог строки/колонки/общий).
export const reportDrillSchema = reportRunSchema.extend({
  page: z.number().int().min(1).max(10_000).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  rowKey: z.string().nullable().optional(),
  colKey: z.string().nullable().optional(),
});
reportsRouter.get('/reports/preferences', wrap(async (req, res) => {
  const organizationTimeZone = await accountTimezone();
  const timeZone = await datesTimeZone(req.auth?.userId ?? null);
  res.json({ organizationTimeZone, timeZone });
}));

reportsRouter.post('/reports/run', reportRunLimiter, wrap(async (req, res) => {
  const { config, teamId, ...options } = reportRunSchema.parse(req.body);
  const viewer = viewerOf(req);
  // Ссылка на сохранённую метрику разрешается ЗДЕСЬ, до агрегации: модуль
  // отчётов не знает про справочник метрик (см. reports-resolve.ts).
  const effective = await resolveReportConfig(config, viewer.role);
  res.json(await runReport(effective, viewer, { ...options, teamId: teamId ?? undefined }));
}));
reportsRouter.post('/reports/drill', reportDrillLimiter, wrap(async (req, res) => {
  const { config, teamId, rowKey, colKey, ...options } = reportDrillSchema.parse(req.body);
  const viewer = viewerOf(req);
  // Тот же эффективный конфиг, что и у runReport: иначе провал в записи
  // показывал бы не то, что посчитала ячейка.
  const effective = await resolveReportConfig(config, viewer.role);
  res.json(await drillDownRecords(
    effective, viewer, { ...options, teamId: teamId ?? undefined },
    rowKey ?? null, colKey ?? null,
  ));
}));
reportsRouter.post('/reports/export', reportExportLimiter, wrap(async (req, res) => {
  const input = reportExportSchema.parse(req.body);
  const viewer = viewerOf(req);
  const effective = await resolveReportConfig(input.config, viewer.role);
  const timeZone = await datesTimeZone(viewer.userId || null);
  const result = await runReport(effective, viewer, {
    dateFrom: input.dateFrom, dateTo: input.dateTo, teamId: input.teamId ?? undefined,
    taskScope: input.taskScope, taskUserId: input.taskUserId,
    timeZone,
    maxFlatRows: EXPORT_MAX_FLAT_ROWS,
    maxPivotRows: EXPORT_MAX_PIVOT_ROWS,
    maxPivotColumns: EXPORT_MAX_PIVOT_COLUMNS,
  });
  const csv = reportToCsv(result, {
    rowsTitle: input.rowsTitle ?? t('Значение'),
    ...(input.columnsTitle ? { columnsTitle: input.columnsTitle } : {}),
  }, effective.formulas, timeZone);
  // Имя файла в заголовке — только ASCII: кириллица в Content-Disposition без
  // filename* ломает сохранение в части клиентов. Красивое имя ставит браузер
  // из атрибута download.
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="report.csv"');
  res.send('\ufeff' + csv); // BOM — корректная кириллица в Excel
}));
// Подписки на рассылку отчётов. Читают все, управляют owner/admin: рассылка
// уходит наружу от имени аккаунта, это административное действие.
// Дашборды: набор сохранённых отчётов на одном экране. Права как у отчётов —
// это рабочий инструмент, а не настройка системы.
function dashboardActorOf(viewer: { userId?: number; role: Role }): DashboardActor {
  return {
    userId: typeof viewer.userId === 'number' && Number.isFinite(viewer.userId) ? viewer.userId : -1,
    role: viewer.role,
  };
}

async function dashboardsFor(actor: DashboardActor) {
  const boards = await listDashboards(actor);
  return boards.map(({ hasHiddenItems, ...board }) => {
    const allVisible = !hasHiddenItems;
    const owned = canManageOwnedEntity(board.createdBy, actor);
    return { ...board, canDelete: allVisible && owned };
  }).filter((board) => board.canDelete || board.items.length > 0);
}

async function visibleBoard(id: number, actor: DashboardActor, requireAll = false) {
  if (actor.role !== 'member') return;
  const boards = await listDashboards(actor);
  const raw = boards.find((d) => d.id === id);
  if (!raw) throw Object.assign(new Error('Дашборд не найден'), { status: 404 });
  const { hasHiddenItems, ...board } = raw;
  const allVisible = !hasHiddenItems;
  if ((!allVisible && board.items.length === 0) || (requireAll && !allVisible)) {
    throw Object.assign(new Error('Дашборд не найден'), { status: 404 });
  }
  const owned = canManageOwnedEntity(board.createdBy, actor);
  return { ...board, canDelete: allVisible && owned };
}

async function assertItemVisible(id: number, actor: DashboardActor): Promise<void> {
  if (actor.role !== 'member') return;
  const boards = await dashboardsFor(actor);
  if (!boards.some((board) => board.items.some((item) => item.id === id))) {
    throw Object.assign(new Error('Карточка не найдена'), { status: 404 });
  }
}

reportsRouter.get('/dashboards', wrap(async (req, res) => {
  const actor = dashboardActorOf(viewerOf(req));
  res.json(await dashboardsFor(actor));
}));
reportsRouter.post('/dashboards', wrap(async (req, res) => {
  const name = dashboardNameSchema.parse(req.body?.name);
  res.status(201).json(await createDashboard(name, req.auth!.userId));
}));
reportsRouter.patch('/dashboards/:id', wrap(async (req, res) => {
  const name = dashboardNameSchema.parse(req.body?.name);
  const actor = dashboardActorOf(viewerOf(req));
  await visibleBoard(Number(req.params.id), actor, true);
  const ok = await renameDashboard(Number(req.params.id), name, actor);
  if (!ok) { res.status(404).json({ error: t('Дашборд не найден') }); return; }
  res.json({ ok: true });
}));
reportsRouter.delete('/dashboards/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const actor = dashboardActorOf(viewerOf(req));
  const board = await visibleBoard(id, actor, true);
  await deleteDashboard(id, board?.items.map((item) => item.id), actor);
  res.json({ ok: true });
}));
reportsRouter.post('/dashboards/:id/items', wrap(async (req, res) => {
  const { reportId, width } = dashboardItemSchema.parse(req.body);
  const actor = dashboardActorOf(viewerOf(req));
  await visibleBoard(Number(req.params.id), actor, false);
  await assertReportVisible(reportId, actor.role, actor.userId > 0 ? actor.userId : undefined);
  await addDashboardItem(Number(req.params.id), reportId, width ?? 1, actor);
  res.status(201).json({ ok: true });
}));
reportsRouter.patch('/dashboard-items/:id', wrap(async (req, res) => {
  const width = z.union([z.literal(1), z.literal(2)]).parse(req.body?.width);
  const actor = dashboardActorOf(viewerOf(req));
  await assertItemVisible(Number(req.params.id), actor);
  await setDashboardItemWidth(Number(req.params.id), width, actor);
  res.json({ ok: true });
}));
reportsRouter.delete('/dashboard-items/:id', wrap(async (req, res) => {
  const actor = dashboardActorOf(viewerOf(req));
  await assertItemVisible(Number(req.params.id), actor);
  await removeDashboardItem(Number(req.params.id), actor);
  res.json({ ok: true });
}));
reportsRouter.get('/report-subscriptions', wrap(async (req, res) => {
  res.json(await listSubscriptions(viewerOf(req).role));
}));
reportsRouter.post('/report-subscriptions', requireRole('owner', 'admin'), wrap(async (req, res) => {
  const input = subscriptionInputSchema.parse(req.body);
  res.status(201).json(await createSubscription(input, req.auth!.userId));
}));
reportsRouter.patch('/report-subscriptions/:id', requireRole('owner', 'admin'), wrap(async (req, res) => {
  const active = z.boolean().parse(req.body?.isActive);
  const ok = await setSubscriptionActive(Number(req.params.id), active);
  if (!ok) { res.status(404).json({ error: t('Подписка не найдена') }); return; }
  res.json({ ok: true });
}));
reportsRouter.delete('/report-subscriptions/:id', requireRole('owner', 'admin'), wrap(async (req, res) => {
  await deleteSubscription(Number(req.params.id));
  res.json({ ok: true });
}));
reportsRouter.get('/report-metrics', wrap(async (req, res) => {
  res.json(await listReportMetrics(viewerOf(req).role));
}));
reportsRouter.post('/report-metrics', requireRole('owner', 'admin'), wrap(async (req, res) => {
  const input = reportMetricInputSchema.parse(req.body);
  res.status(201).json(await createReportMetric(input, req.auth!.userId));
}));
reportsRouter.delete('/report-metrics/:id', requireRole('owner', 'admin'), wrap(async (req, res) => {
  await deleteReportMetric(Number(req.params.id));
  res.json({ ok: true });
}));
reportsRouter.get('/reports', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  res.json(await listReports(viewer.role, undefined, viewer.userId));
}));
reportsRouter.post('/reports', wrap(async (req, res) => {
  const { name, config, shared } = reportCreateSchema.parse(req.body);
  const viewer = viewerOf(req);
  if (config.metricId != null) await resolveReportConfig(config, viewer.role);
  res.status(201).json(await createReport(name, config, req.auth!.userId, viewer.role, shared ?? true));
}));
reportsRouter.put('/reports/:id', wrap(async (req, res) => {
  const { name, config, shared } = reportUpdateSchema.parse(req.body);
  const viewer = viewerOf(req);
  if (config.metricId != null) await resolveReportConfig(config, viewer.role);
  res.json(await updateReport(Number(req.params.id), { name, config, shared }, viewer));
}));
reportsRouter.patch('/reports/:id', wrap(async (req, res) => {
  const { name } = z.object({ name: z.string().trim().min(1).max(200) }).strict().parse(req.body);
  const viewer = viewerOf(req);
  res.json(await renameReport(Number(req.params.id), name, viewer.role, viewer.userId));
}));
reportsRouter.delete('/reports/:id', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  await deleteReport(Number(req.params.id), viewer.role, viewer.userId);
  res.json({ ok: true });
}));

// Аналитический «Обзор» (дашборд): KPI с дельтами period/prev, «мой день»,
// ближайшие дедлайны, топ ответственных и сделок. Все роли; видимость агрегатов
// ограничена ролью viewer + scope (mine/team/all). period/scope — по whitelist'у.
const overviewQuerySchema = z.object({
  ...taskViewScopeFields,
  taskUserId: z.coerce.number().int().positive().optional(),
  period: z.enum(['today', 'week', 'month', 'quarter']).default('week'),
  scope: z.enum(['mine', 'team', 'all']).default('all'),
  team: z.coerce.number().int().positive().optional(),
});
reportsRouter.get('/overview', wrap(async (req, res) => {
  const { period, scope, team, taskScope, taskUserId } = overviewQuerySchema.parse(req.query);
  const viewer = viewerOf(req);
  res.json(await getOverview(viewer, {
    period: period as OverviewPeriod,
    scope: scope as OverviewScope,
    teamId: team,
    taskScope,
    taskUserId,
  }));
}));

export const overviewRecordsQuery = overviewQuerySchema.extend({
  kind: z.enum(['pipeline', 'conversion', 'stage', 'wonDeals', 'topDeals', 'deadlines', 'todayTasks', 'overdueTasks', 'myDeals']),
  stage: z.string().min(1).max(255).optional(),
  ownerId: z.coerce.number().int().positive().safe().optional(),
  ownerName: z.string().min(1).max(1000).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
}).refine((value) => value.stage == null || value.kind === 'stage', 'Стадия доступна в воронке')
  .refine((value) => [value.ownerId, value.ownerName].filter((v) => v != null).length <= (value.kind === 'wonDeals' ? 1 : 0),
    'Укажите одного ответственного для выигранных сделок');

reportsRouter.get('/overview/records', wrap(async (req, res) => {
  const { team, ...options } = overviewRecordsQuery.parse(req.query);
  res.json(await getOverviewRecords(viewerOf(req), { ...options, teamId: team }));
}));
