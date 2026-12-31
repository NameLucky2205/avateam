// #183. Настоящие маршруты и проверки прав, без подключения к БД.
// 1 — отсутствует, 2 — видит без права менять, 3 — может менять, 4 — скрыта.
import type { Server } from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import { boardsRouter } from '../routes/boards-routes.js';
import { devReleaseRouter } from '../routes/dev-release-routes.js';
import { devSprintsRouter } from '../routes/dev-sprints-routes.js';
import { taskSettingsRouter } from '../task-settings-routes.js';
import { recordsRouter } from '../routes/records-routes.js';
import { createRecord } from '../records.js';
import { checkRecordCreate } from '../records/validation.js';
import { createCardInColumn, createColumn, deleteColumn } from '../dev/boards.js';
import { BOARD_MANAGE_DENIED } from '../dev/board-rights.js';

const { query, can, transaction } = vi.hoisted(() => ({ query: vi.fn(), can: vi.fn(), transaction: vi.fn() }));

vi.mock('../db.js', async (original) => ({
  ...await original<typeof import('../db.js')>(), pool: { query }, tx: transaction,
}));
vi.mock('../metamodel.js', async (original) => ({
  ...await original<typeof import('../metamodel.js')>(), accountId: async () => 1,
  getObjectTypeByKey: async () => ({ id: 8, key: 'task', fields: [], statuses: [] }),
}));
vi.mock('../permissions.js', async (original) => ({
  ...await original<typeof import('../permissions.js')>(), can,
}));
vi.mock('../dev/project-access.js', async (original) => ({
  ...await original<typeof import('../dev/project-access.js')>(),
  assertProjectAccess: async (id: number) => {
    if (id === 4) throw Object.assign(new Error('Проект не найден'), { status: 404 });
  },
}));
vi.mock('../records/scope.js', async (original) => ({
  ...await original<typeof import('../records/scope.js')>(),
  recordVisibleTo: async (id: number) => id !== 4,
  withRecordActor: (_actor: number, run: () => Promise<unknown>) => run(),
}));
vi.mock('../records.js', async (original) => ({
  ...await original<typeof import('../records.js')>(),
  getRecord: async (id: number) => id === 4 ? null : { id },
}));
vi.mock('../helpdesk/rights.js', async (original) => ({
  ...await original<typeof import('../helpdesk/rights.js')>(), assertMayHandleTicket: async () => undefined,
}));

let server: Server;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { sessionId: 1, name: 'Тест', accountId: 1, userId: 7, login: 'test', role: 'member', isStaff: true };
    next();
  });
  app.use(boardsRouter, devReleaseRouter, devSprintsRouter, taskSettingsRouter, recordsRouter);
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    res.status(error instanceof ZodError ? 400 : error.status ?? 500).json({ error: error.message });
  };
  app.use(errors);
  await new Promise<void>((ready) => {
    server = app.listen(0, '127.0.0.1', ready);
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Нет тестового порта');
  base = `http://127.0.0.1:${addr.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  vi.clearAllMocks();
  can.mockResolvedValue(true);
  query.mockImplementation(async (sql: string, [id]: number[]) => {
    const row = (data?: object) => ({ rows: data ? [data] : [] });
    if (sql.includes('closed_at AS "closedAt"')) return row({ closedAt: id === 2 ? new Date() : null });
    if (sql.includes('FROM board_columns')) return row(id === 1 ? undefined : { boardId: id });
    if (sql.includes('FROM boards')) return row(id === 1 ? undefined : {
      projectId: id === 4 ? 4 : id === 5 ? 2 : null, createdBy: id === 3 || id === 5 ? 7 : 9, ownerId: null,
    });
    if (sql.includes('FROM records p LEFT JOIN project_access')) return row({ ownerId: id === 3 ? 7 : 9 });
    if (sql.includes('FROM records r JOIN object_types')) return row(id === 1 ? undefined : {
      typeKey: 'task', objectTypeId: 8, roles: id === 3 ? ['assignee'] : ['auditor'], accountRole: 'member',
    });
    if (sql.includes('FROM users WHERE')) return row({ role: 'member', isStaff: true });
    throw new Error('Неожиданный запрос: ' + sql);
  });
});

async function request(method: string, path: string, body: object) {
  const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, error: (await response.json() as { error?: string }).error };
}

describe('сначала видимость доски, затем управление и только потом поля', () => {
  it.each([
    ['POST', '/boards/:id/columns', {}],
    ['PATCH', '/boards/:id/columns/order', { columnIds: [] }],
    ['PATCH', '/boards/columns/:id', { wipLimit: 0 }],
    ['DELETE', '/boards/:id/columns/:id?moveTo=bad', {}],
    ['PATCH', '/boards/:id', { name: '' }],
    ['POST', '/boards/:id/close', { goalAchieved: 'нет' }],
    ['POST', '/dev/releases/:id/close', { goalAchieved: 'нет' }],
    ['PATCH', '/boards/:id/stale-automation', { autoArchiveDays: -1 }],
    ['PUT', '/tasks/boards/:id/stale-automation', { autoCancelDays: -1 }],
    ['POST', '/tasks/boards/:id/reconcile-statuses', {}],
    ['POST', '/tasks/boards/:id/reconcile-statuses/rollback', {}],
    ['POST', '/dev/boards/:id/sprints', {}],
    ['PATCH', '/dev/boards/:id/sprints/6', { name: '' }],
    ['POST', '/dev/boards/:id/sprints/6/close', { carryTo: 'нет' }],
  ] as const)('%s %s', async (method, path, body) => {
    const send = (id: number) => request(method, path.replaceAll(':id', String(id)), body);
    const missing = await send(1);
    expect(missing.status).toBe(404);
    expect(await send(4)).toEqual(missing);
    expect(await send(2)).toEqual({ status: 403, error: BOARD_MANAGE_DENIED });
    expect((await send(3)).status).toBe(400);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('модель самостоятельно проверяет управление до признака закрытого спринта', async () => {
    await expect(createColumn(2, 'Колонка', 'active', { userId: 7, role: 'member', isStaff: true }))
      .rejects.toMatchObject({ status: 403, message: BOARD_MANAGE_DENIED });
    await expect(createColumn(2, 'Колонка', 'active', { userId: 7, role: 'admin', isStaff: true }))
      .rejects.toMatchObject({ status: 400, message: expect.stringContaining('Спринт закрыт') });
  });

  it('проверяет формат идентификаторов до обращения к базе', async () => {
    expect((await request('POST', '/boards/0/columns', {})).status).toBe(400);
    expect((await request('POST', '/records', { objectTypeKey: 'task', parentId: '2' })).status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it('не раскрывает колонку другой доски при удалении', async () => {
    expect((await request('DELETE', '/boards/2/columns/3?moveTo=bad', {})).status).toBe(404);
  });

  it('для новой доски проверяет доступ к проекту или право заводить без проекта', async () => {
    expect((await request('POST', '/boards', { projectId: 4 })).status).toBe(404);
    expect((await request('POST', '/boards', {})).status).toBe(403);
  });

  it.each(['/boards/cards', '/boards/move'])('%s одинаково скрывает отсутствующую и недоступную колонку', async (path) => {
    const send = (columnId: number) => request('POST', path, { recordId: 3, columnId, title: 'Карточка' });
    const missing = await send(1);
    expect(missing).toEqual({ status: 404, error: 'Колонка не найдена' });
    expect(await send(4)).toEqual(missing);
    expect(can).not.toHaveBeenCalled();
  });

  it('модель удаления сверяет доску колонки до управления и закрытости', async () => {
    await expect(deleteColumn(2, 3)).rejects.toMatchObject({ status: 404, message: 'Колонка не найдена' });
    for (const role of ['member', 'admin'] as const) {
      await expect(deleteColumn(2, 3, null, { userId: 7, role, isStaff: true }))
        .rejects.toMatchObject({ status: 404, message: 'Колонка не найдена' });
    }
    expect(transaction).not.toHaveBeenCalled();
  });

  it('при переносе проверяет целевой проект раньше имени, сохранение проекта переносом не считает', async () => {
    const send = (projectId: number | null) => request('PATCH', '/boards/3', { projectId, name: '' });
    expect((await send(4)).status).toBe(404);
    expect((await send(2)).status).toBe(403);
    expect((await send(3)).status).toBe(400);
    expect((await send(null)).status).toBe(400);
    // В проекте 2 прав на создание нет, но доску 5 сотрудник создал сам.
    expect((await request('PATCH', '/boards/5', { projectId: 2, name: '' })).status).toBe(400);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('модель быстрой карточки проверяет создание задач до состояния спринта и лимитов', async () => {
    const viewer = { userId: 7, role: 'member' as const, isStaff: true };
    const create = () => createCardInColumn({ columnId: 2, title: 'Вопрос' }, 7, viewer);
    can.mockResolvedValue(false);
    await expect(create()).rejects.toMatchObject({ status: 403 });
    expect(can).toHaveBeenCalledWith('task', viewer.role, 'create');
    expect(query.mock.calls.some(([sql]) => /closed_at|wip_limit/.test(sql))).toBe(false);
    can.mockResolvedValue(true);
    await expect(create()).rejects.toMatchObject({ status: 400, message: expect.stringContaining('Спринт закрыт') });
  });

  it('карточке достаточно прав на задачу, даже если настраивать доску нельзя', async () => {
    const move = (recordId: number) => request('POST', '/boards/move', { recordId, columnId: 2, rank: 'нет' });
    expect((await move(4)).status).toBe(404);
    expect((await move(2)).status).toBe(403);
    expect((await move(3)).status).toBe(400);
    expect((await request('PATCH', '/boards/cards/2/estimate', {})).status).toBe(403);
    expect((await request('POST', '/boards/cards', { columnId: 2 })).status).toBe(400);
    can.mockResolvedValue(false);
    expect((await request('POST', '/boards/cards', { columnId: 2 })).status).toBe(403);
  });
});

describe('добавление подзадачи меняет родителя', () => {
  const child = { objectTypeKey: 'task', title: 'Вопрос', assigneeIds: [7], data: {} };

  it('сначала родитель, потом поля строгой схемы', async () => {
    const send = (parentId: number) => request('POST', '/records', { ...child, parentId, title: '' });
    expect((await send(1)).status).toBe(404);
    expect((await send(4)).status).toBe(404);
    expect((await send(2)).status).toBe(403);
    expect((await send(3)).status).toBe(400);
    expect((await request('POST', '/records', { parentId: 2 })).status).toBe(403);
    expect((await request('POST', '/records', { ...child, parentId: 3, extra: true })).status).toBe(400);
    can.mockImplementation(async (_type, _role, action) => action !== 'create');
    expect((await send(3)).status).toBe(403);
    expect(transaction).not.toHaveBeenCalled();
  });

  it.each([createRecord, checkRecordCreate])('проверяет права до срока и без HTTP (%s)', async (run) => {
    const send = (parentId: number) => run({ ...child, parentId }, 7);
    await expect(send(1)).rejects.toMatchObject({ status: 404 });
    await expect(send(4)).rejects.toMatchObject({ status: 404 });
    await expect(send(2)).rejects.toMatchObject({ status: 403, message: expect.stringContaining('наблюдатель') });
    await expect(send(3)).rejects.toMatchObject({ status: 400, message: 'У задачи должен быть срок' });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('POST /records/batch (#774): проверяет права на parentId до раскрытия ошибок схемы и при частичном успехе', async () => {
    // Ошибки схемы не раскрываются, если у пользователя нет прав на родительскую запись.
    expect((await request('POST', '/records/batch', { create: [{ ...child, parentId: 1, title: '' }] })).status).toBe(404);
    expect((await request('POST', '/records/batch', { create: [{ ...child, parentId: 4, title: '' }] })).status).toBe(404);
    expect((await request('POST', '/records/batch', { create: [{ ...child, parentId: 2, title: '' }] })).status).toBe(403);
    expect((await request('POST', '/records/batch', { create: [{ ...child, parentId: 3, title: '' }] })).status).toBe(400);

    // Валидная схема с запрещённым parentId: элемент пакета отклоняется с ok: false, транзакция не открывается.
    const res = await fetch(`${base}/records/batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ create: [{ ...child, parentId: 2, dueAt: '2099-12-31' }] }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { total: number; ok: number; failed: number; results: Array<{ op: string; ok: boolean; error?: string }> };
    expect(body).toMatchObject({ total: 1, ok: 0, failed: 1 });
    expect(body.results[0]).toMatchObject({ op: 'create', ok: false, error: expect.stringContaining('наблюдатель') });
    expect(transaction).not.toHaveBeenCalled();
  });
});
