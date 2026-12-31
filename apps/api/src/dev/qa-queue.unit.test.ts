// Модульные тесты очереди QA (#740) без подключения к PostgreSQL:
// проверяют усечение, защитный потолок сводки, строгую валидацию projectIds, TOCTOU-scope и RBAC.
import type { Server } from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
  can: vi.fn(),
  visibleDataSql: vi.fn(),
  deliveriesOf: vi.fn(),
  assigneesOfMany: vi.fn(),
  recordReadScopeSql: vi.fn(),
  canChangeCardSql: vi.fn(),
  readableBoardProjectSql: vi.fn(),
  readReleases: vi.fn(),
  releaseHeads: vi.fn(),
  compositionOf: vi.fn(),
  releasesOfTasks: vi.fn(),
  productsOfProjects: vi.fn(),
  projectsOfProduct: vi.fn(),
  readScopeOf: vi.fn(),
  notHiddenSql: vi.fn(),
  projectKeysOfRecords: vi.fn(),
  visibleProjectsAmong: vi.fn(),
  visibleProjectTitles: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../auth/middleware.js', () => ({
  viewerOf: (req: { auth?: unknown }) => req.auth,
}));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: (_userId: number, fn: () => unknown) => fn(),
}));
vi.mock('../permissions.js', () => ({
  can: mocks.can,
  visibleDataSql: mocks.visibleDataSql,
}));
vi.mock('../git/deployments.js', () => ({ deliveriesOf: mocks.deliveriesOf }));
vi.mock('../records/assignees.js', () => ({ assigneesOfMany: mocks.assigneesOfMany }));
vi.mock('../records-open-children.js', () => ({ setStatusClosingChildren: vi.fn() }));
vi.mock('../records.js', () => ({
  assertMayChangeTask: vi.fn(),
  getRecord: vi.fn(),
  isRecordAuditor: vi.fn(),
  recordReadScopeSql: mocks.recordReadScopeSql,
  setStatus: vi.fn(),
}));
vi.mock('./boards.js', () => ({
  canChangeCardSql: mocks.canChangeCardSql,
  readableBoardProjectSql: mocks.readableBoardProjectSql,
}));
vi.mock('./product-releases.js', () => ({
  compositionOf: mocks.compositionOf,
  readReleases: mocks.readReleases,
  releaseHeads: mocks.releaseHeads,
  releasesOfTasks: mocks.releasesOfTasks,
}));
vi.mock('./products.js', () => ({
  productsOfProjects: mocks.productsOfProjects,
  projectsOfProduct: mocks.projectsOfProduct,
}));
vi.mock('./project-access.js', () => ({
  notHiddenSql: mocks.notHiddenSql,
  readScopeOf: mocks.readScopeOf,
}));
vi.mock('./project-key.js', () => ({
  projectKeysOfRecords: mocks.projectKeysOfRecords,
  taskKeyFormatter: (map: ReadonlyMap<number, string>) => (id: number) => `${map.get(id) ?? 'AVA'}-${id}`,
}));
vi.mock('./visible-projects.js', () => ({
  visibleProjectsAmong: mocks.visibleProjectsAmong,
  visibleProjectTitles: mocks.visibleProjectTitles,
}));

import {
  MAX_SCOPE_PROJECT_IDS,
  QA_QUEUE_SUMMARY_CAP,
  readQaQueue,
} from './qa-queue.js';
import { devQaRouter, qaQueueQuerySchema } from '../routes/dev-qa-routes.js';

const viewer = { userId: 10, role: 'member' as const, isStaff: true };

describe('qa-queue unit (#740)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.can.mockResolvedValue(true);
    mocks.visibleDataSql.mockImplementation((_r: string, _ot: string, _f: string, expr: string) => expr);
    mocks.readReleases.mockResolvedValue([]);
    mocks.readScopeOf.mockResolvedValue({ hiddenIds: [] });
    mocks.recordReadScopeSql.mockReturnValue('AND /* rbac */ TRUE');
    mocks.notHiddenSql.mockReturnValue('TRUE');
    mocks.readableBoardProjectSql.mockReturnValue('AND TRUE');
    mocks.canChangeCardSql.mockReturnValue('TRUE');
    mocks.projectKeysOfRecords.mockResolvedValue(new Map());
    mocks.visibleProjectTitles.mockResolvedValue(new Map());
    mocks.deliveriesOf.mockResolvedValue(new Map());
    mocks.releasesOfTasks.mockResolvedValue(new Map());
    mocks.assigneesOfMany.mockResolvedValue(new Map());
  });

  it('при усечении считает сводку и проекты по всей выборке, а подробности грузит только для первых limit задач', async () => {
    const old1 = new Date(Date.now() - 40 * 3_600_000);
    const old2 = new Date(Date.now() - 30 * 3_600_000);
    const fresh3 = new Date(Date.now() - 2 * 3_600_000);

    // Шаг 1: 3 подходящие задачи (101, 102 из проекта A=10; 103 из проекта B=20).
    mocks.query.mockResolvedValueOnce({
      rows: [
        { id: '101', projectId: '10', waitingSince: old1 },
        { id: '102', projectId: '10', waitingSince: old2 },
        { id: '103', projectId: '20', waitingSince: fresh3 },
      ],
    });
    // Шаг 2: подробности только для pageIds = [101, 102].
    mocks.query.mockResolvedValueOnce({
      rows: [
        {
          id: '101', title: 'Задача A1', projectId: '10', statusKey: 'review', statusName: 'На проверке',
          columnName: 'Проверка', columnStage: 'review', statusSince: old1, updatedAt: old1, createdAt: old1,
          severity: 'P1', returnCount: 0, openChildren: 0, canChange: true,
        },
        {
          id: '102', title: 'Задача A2', projectId: '10', statusKey: 'review', statusName: 'На проверке',
          columnName: 'Проверка', columnStage: 'review', statusSince: old2, updatedAt: old2, createdAt: old2,
          severity: null, returnCount: 1, openChildren: 0, canChange: true,
        },
      ],
    });

    mocks.visibleProjectTitles.mockResolvedValueOnce(new Map([[10, 'Проект A'], [20, 'Проект B']]));
    mocks.deliveriesOf.mockResolvedValueOnce(new Map([
      [103, [{
        environment: 'staging', stage: 'preprod', stageId: null, repo: 'org/b', sha: 'abc',
        url: null, deployedAt: fresh3.toISOString(), failedSha: null, failedAt: null, failedLast: false,
      }]],
    ]));

    const res = await readQaQueue(viewer, { limit: 2 });

    expect(res.items.map((i) => i.id)).toEqual([101, 102]);
    expect(res.total).toBe(3);
    expect(res.limit).toBe(2);
    expect(res.truncated).toBe(true);
    // Сводка включает усечённую 103-ю задачу на staging!
    expect(res.summary).toEqual({
      total: 3,
      overdue: 2,
      byEnv: { prod: 0, staging: 1, test: 0, none: 2 },
    });
    // Список проектов содержит и проект B из усечённой части.
    expect(res.projects).toEqual([
      { id: 10, name: 'Проект A' },
      { id: 20, name: 'Проект B' },
    ]);
    // Выкладки считаются по всем 3 id, а детали/релизы/исполнители — только по первым 2.
    expect(mocks.deliveriesOf).toHaveBeenCalledWith([101, 102, 103]);
    expect(mocks.projectKeysOfRecords).toHaveBeenCalledWith([101, 102], 1);
    expect(mocks.releasesOfTasks).toHaveBeenCalledWith(viewer, [101, 102]);
    expect(mocks.assigneesOfMany).toHaveBeenCalledWith([101, 102]);
    expect(mocks.query.mock.calls[1]![1]).toEqual([1, [101, 102]]);
    // Шаг 1 ограничен защитным потолком LIMIT QA_QUEUE_SUMMARY_CAP + 1, а Шаг 2 повторяет readScope на внешнем r (TOCTOU defense-in-depth).
    expect(mocks.query.mock.calls[0]![0]).toContain(`LIMIT ${QA_QUEUE_SUMMARY_CAP + 1}`);
    const detailSql = mocks.query.mock.calls[1]![0] as string;
    const outerWhere = detailSql.slice(detailSql.lastIndexOf('WHERE r.account_id = $1'));
    expect(outerWhere).toContain('AND r.id = ANY($2::bigint[])');
    expect(outerWhere).toContain('AND /* rbac */ TRUE');
  });

  it('ограничивает выборку сводки и deliveriesOf потолком QA_QUEUE_SUMMARY_CAP (5000) и выставляет truncated: true', async () => {
    const now = Date.now();
    const overCapRows = Array.from({ length: QA_QUEUE_SUMMARY_CAP + 1 }, (_, i) => ({
      id: String(i + 1),
      projectId: i === QA_QUEUE_SUMMARY_CAP ? '999' : String((i % 2) + 10),
      waitingSince: new Date(now - (i === 0 ? 40 : 2) * 3_600_000),
    }));
    mocks.query
      .mockResolvedValueOnce({ rows: overCapRows })
      .mockResolvedValueOnce({
        rows: [{
          id: '1', title: 'Старейшая задача', projectId: '10', statusKey: 'review', statusName: 'На проверке',
          columnName: 'Проверка', columnStage: 'review', statusSince: overCapRows[0]!.waitingSince,
          updatedAt: overCapRows[0]!.waitingSince, createdAt: overCapRows[0]!.waitingSince,
          severity: 'P1', returnCount: 0, openChildren: 0, canChange: true,
        }],
      });
    mocks.visibleProjectTitles.mockResolvedValueOnce(new Map([[10, 'Проект 10'], [11, 'Проект 11']]));

    const res = await readQaQueue(viewer, { limit: 1 });

    expect(res.total).toBe(QA_QUEUE_SUMMARY_CAP);
    expect(res.summary.total).toBe(QA_QUEUE_SUMMARY_CAP);
    expect(res.summary.overdue).toBe(1);
    expect(res.truncated).toBe(true);
    expect(res.items).toHaveLength(1);
    // deliveriesOf получает строго не более QA_QUEUE_SUMMARY_CAP id (5001-я строка отброшена).
    const deliveredIds = mocks.deliveriesOf.mock.calls[0]![0] as number[];
    expect(deliveredIds).toHaveLength(QA_QUEUE_SUMMARY_CAP);
    expect(deliveredIds[deliveredIds.length - 1]).toBe(QA_QUEUE_SUMMARY_CAP);
    // Список проектов для проверки видимости не включает проект 999 из 5001-й строки и дедуплицирован.
    expect(mocks.visibleProjectTitles).toHaveBeenCalledWith(viewer, [10, 11]);
  });

  it('отвергает projectIds длиннее MAX_SCOPE_PROJECT_IDS (200) с ошибкой 400 до обращений к БД и коротко замыкает пустой список', async () => {
    const tooMany = Array.from({ length: MAX_SCOPE_PROJECT_IDS + 1 }, (_, i) => i + 1);
    await expect(readQaQueue(viewer, { projectIds: tooMany })).rejects.toMatchObject({ status: 400 });
    expect(mocks.visibleProjectsAmong).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();

    const empty = await readQaQueue(viewer, { projectIds: [] });
    expect(empty).toMatchObject({ items: [], total: 0, truncated: false });
    expect(mocks.visibleProjectsAmong).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('фильтрует по productId и projectIds на сервере, отсекая недоступные проекты через visibleProjectsAmong', async () => {
    mocks.projectsOfProduct.mockResolvedValueOnce([20, 99]);
    mocks.visibleProjectsAmong.mockResolvedValueOnce(new Set([20]));
    mocks.query.mockResolvedValueOnce({ rows: [] });

    const byProd = await readQaQueue(viewer, { productId: 500, limit: 2 });
    expect(byProd).toMatchObject({ items: [], total: 0, limit: 2, truncated: false });
    expect(mocks.projectsOfProduct).toHaveBeenCalledWith(500);
    expect(mocks.visibleProjectsAmong).toHaveBeenCalledWith(viewer, [20, 99]);
    // В SQL-параметры попал только видимый проект 20, не скрытый 99.
    expect(mocks.query.mock.calls[0]![1]).toEqual([1, [20]]);

    // Невидимые projectIds → ранний пустой ответ без запроса к records.
    mocks.query.mockClear();
    mocks.visibleProjectsAmong.mockResolvedValueOnce(new Set());
    const hidden = await readQaQueue(viewer, { projectIds: [99] });
    expect(hidden).toMatchObject({ items: [], total: 0, truncated: false });
    expect(mocks.query).not.toHaveBeenCalled();
  });
});

describe('dev-qa-routes: строгая валидация projectIds до transform', () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const app = express();
    app.use((req, _res, next) => {
      req.auth = { sessionId: 1, accountId: 1, userId: 10, login: 'qa', name: 'QA', role: 'member', isStaff: true };
      next();
    });
    app.use('/api', devQaRouter);
    const errors: ErrorRequestHandler = (err, _req, res, _next) => {
      res.status(err instanceof ZodError ? 400 : err.status ?? 500).json({ error: err.message });
    };
    app.use(errors);
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no port');
    base = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.can.mockResolvedValue(true);
    mocks.visibleDataSql.mockImplementation((_r: string, _ot: string, _f: string, expr: string) => expr);
    mocks.readReleases.mockResolvedValue([]);
    mocks.readScopeOf.mockResolvedValue({ hiddenIds: [] });
    mocks.recordReadScopeSql.mockReturnValue('AND /* rbac */ TRUE');
    mocks.notHiddenSql.mockReturnValue('TRUE');
    mocks.readableBoardProjectSql.mockReturnValue('AND TRUE');
    mocks.canChangeCardSql.mockReturnValue('TRUE');
    mocks.visibleProjectsAmong.mockResolvedValue(new Set());
    mocks.query.mockResolvedValue({ rows: [] });
  });

  it('принимает корректные списки до 200 id и «0» для пустой группы', () => {
    expect(qaQueueQuerySchema.parse({ projectIds: '0' }).projectIds).toEqual([]);
    expect(qaQueueQuerySchema.parse({ projectIds: '10,20' }).projectIds).toEqual([10, 20]);
    expect(qaQueueQuerySchema.parse({ projectIds: String(Number.MAX_SAFE_INTEGER) }).projectIds)
      .toEqual([Number.MAX_SAFE_INTEGER]);
    const exactMax = Array.from({ length: MAX_SCOPE_PROJECT_IDS }, (_, i) => i + 1).join(',');
    expect(qaQueueQuerySchema.parse({ projectIds: exactMax }).projectIds).toHaveLength(MAX_SCOPE_PROJECT_IDS);
  });

  it.each([
    ['пустая строка', ''],
    ['ведущий ноль 01', '01'],
    ['двойной ноль 00', '00'],
    ['смешанный ноль 0,10', '0,10'],
    ['несколько нулей 0,0', '0,0'],
    ['превышение MAX_SAFE_INTEGER', '9007199254740992'],
    ['17 цифр', '10000000000000000'],
    ['нечисловой токен', '10,abc'],
    ['больше 200 элементов', Array.from({ length: MAX_SCOPE_PROJECT_IDS + 1 }, (_, i) => i + 1).join(',')],
    ['больше 200 нулей', Array.from({ length: MAX_SCOPE_PROJECT_IDS + 1 }, () => '0').join(',')],
  ])('отклоняет некорректный projectIds с HTTP 400: %s', async (_label, raw) => {
    expect(qaQueueQuerySchema.safeParse({ projectIds: raw }).success).toBe(false);
    const res = await fetch(`${base}/api/dev/qa-queue?projectIds=${encodeURIComponent(raw)}`);
    expect(res.status).toBe(400);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('GET /api/dev/qa-queue?projectIds=0 возвращает 200 с пустой очередью', async () => {
    const res = await fetch(`${base}/api/dev/qa-queue?projectIds=0`);
    expect(res.status).toBe(200);
    const body = await res.json() as { items: unknown[]; total: number };
    expect(body.items).toEqual([]);
    expect(body.total).toBe(0);
    expect(mocks.query).not.toHaveBeenCalled();
  });
});
