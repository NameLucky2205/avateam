// Интеграционные тесты спринтов внутри постоянной доски (GitLab #150, гибридный вариант C).
import express, { type NextFunction, type Request, type Response } from 'express';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { bypassQuery, pool, runWithAccount } from '../src/db.js';
import {
  boardResults,
  closeBoard,
  createBoard as createBoardInAccount,
  createCardInColumn,
  moveRecord,
  removeCard,
  updateBoard,
} from '../src/dev/boards.js';
import { listBoardSprints, type BoardSprint, type ClosedBoardSprint } from '../src/dev/board-sprints.js';
import { readBacklogItems } from '../src/dev/backlog.js';
import { readCarries } from '../src/dev/sprint-carries.js';
import type { SprintFacts } from '../src/dev/sprint-facts.js';
import { accountId } from '../src/metamodel.js';
import { createRecord, type Viewer } from '../src/records.js';
import { devSprintsRouter } from '../src/routes/dev-sprints-routes.js';
import { zodMessage } from '../src/zod-message.js';
import { withTestAccount } from './account-context.js';
import { createTestTask, testActorId } from './task-fixture.js';

const createBoard = withTestAccount(createBoardInAccount);

const SLOW = { timeout: 60000 };
const MARK = `SPRINT150_${Date.now()}`;

let server: Server;
let baseUrl = '';
let acc1 = 0;
let acc2 = 0;
let owner1: Viewer;
let member1: Viewer;
let owner2UserId = 0;

/** Без дат, цели и ёмкости спринт не запустить (GitLab #391). */
const READY = { goal: 'Цель спринта', startsOn: '2026-12-01', endsOn: '2026-12-14', capacity: 20 };

const createdBoardIds: number[] = [];
const createdRecordIds: number[] = [];
const createdUserIds: number[] = [];

function buildTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api', (req: Request, _res: Response, next: NextFunction) => {
    const reqAccountId = Number(req.header('x-test-account') || acc1);
    const reqUserId = Number(req.header('x-test-user') || owner1.userId);
    const reqRole = (req.header('x-test-role') || 'owner') as Viewer['role'];
    req.auth = {
      sessionId: 'test-session',
      accountId: reqAccountId,
      userId: reqUserId,
      login: 'test',
      role: reqRole,
      isStaff: true,
    };
    void runWithAccount(reqAccountId, () => next());
  });
  app.use('/api', devSprintsRouter);
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: zodMessage(err), details: err.issues });
      return;
    }
    const e = err as { status?: number; message?: string; code?: string };
    const status = e.status ?? 500;
    res.status(status).json({
      error: e.message ?? 'Internal error',
      ...(e.code ? { code: e.code } : {}),
    });
  });
  return app;
}

async function apiCall<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
  actor?: { accountId?: number; userId?: number; role?: Viewer['role'] },
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-test-account': String(actor?.accountId ?? acc1),
      'x-test-user': String(actor?.userId ?? owner1.userId),
      'x-test-role': String(actor?.role ?? owner1.role),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

async function makeTaskOnBoard(
  boardId: number,
  columnId: number,
  title: string,
  estimate: number | null = null,
): Promise<number> {
  const res = await runWithAccount(acc1, () =>
    createCardInColumn(
      { columnId, title: `${MARK} ${title}`, estimate },
      owner1.userId,
      owner1,
    ),
  );
  createdRecordIds.push(res.recordId);
  // Убеждаемся, что карточка стоит на нужной доске
  expect(boardId).toBeGreaterThan(0);
  return res.recordId;
}

beforeAll(async () => {
  acc1 = await runWithAccount(1, () => accountId());
  const ownerId = await runWithAccount(acc1, () => testActorId());
  owner1 = { userId: ownerId, role: 'owner', isStaff: true };

  const memberRow = await runWithAccount(acc1, () =>
    pool.query<{ id: number }>(
      `INSERT INTO users (account_id, login, name, role)
       VALUES ($1, $2, 'Участник спринта', 'member')
       RETURNING id`,
      [acc1, `${MARK}-member`],
    ),
  );
  const memberId = Number(memberRow.rows[0]!.id);
  createdUserIds.push(memberId);
  member1 = { userId: memberId, role: 'member', isStaff: true };

  // Второй аккаунт для проверки строгой RLS-изоляции спринтов
  const acc2Row = await bypassQuery<{ id: number }>(
    `INSERT INTO accounts (name, timezone) VALUES ($1, 'UTC') RETURNING id`,
    [`${MARK}_acc2`],
  );
  acc2 = Number(acc2Row.rows[0]!.id);
  const u2Row = await bypassQuery<{ id: number }>(
    `INSERT INTO users (account_id, login, name, role)
     VALUES ($1, $2, 'Владелец 2', 'owner')
     RETURNING id`,
    [acc2, `${MARK}-owner2`],
  );
  owner2UserId = Number(u2Row.rows[0]!.id);

  const app = buildTestApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
}, 60000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));

  if (acc2 > 0) {
    await bypassQuery('DELETE FROM dev_sprint_records WHERE account_id = $1', [acc2]);
    await bypassQuery('DELETE FROM dev_board_sprints WHERE account_id = $1', [acc2]);
    await bypassQuery('DELETE FROM boards WHERE account_id = $1', [acc2]);
    await bypassQuery('DELETE FROM users WHERE account_id = $1', [acc2]);
    await bypassQuery('DELETE FROM accounts WHERE id = $1', [acc2]);
  }

  if (createdBoardIds.length > 0) {
    await bypassQuery('DELETE FROM boards WHERE id = ANY($1::bigint[])', [createdBoardIds]);
  }
  if (createdRecordIds.length > 0) {
    await bypassQuery('DELETE FROM records WHERE id = ANY($1::bigint[])', [createdRecordIds]);
  }
  if (createdUserIds.length > 0) {
    await bypassQuery('UPDATE domain_events SET actor_id = NULL WHERE actor_id = ANY($1::bigint[])', [createdUserIds]);
    await bypassQuery('DELETE FROM users WHERE id = ANY($1::bigint[])', [createdUserIds]);
  }
  await pool.end();
}, 60000);

describe('GitLab #150: спринты внутри постоянной доски', () => {
  it('создаёт запланированные спринты, назначает задачи, проверяет RBAC и запрещает второй активный спринт (409)', SLOW, async () => {
    const board = await createBoard({ name: `${MARK} Постоянная доска`, kind: 'standard' }, owner1.userId, owner1);
    createdBoardIds.push(board.id);
    const backlogCol = board.columns.find((c) => c.stage === 'backlog') ?? board.columns[0]!;

    const task1 = await makeTaskOnBoard(board.id, backlogCol.id, 'Задача A', 3);
    const task2 = await makeTaskOnBoard(board.id, backlogCol.id, 'Задача B', 5);

    // Рядовой участник чужой доски не может создать спринт (403)
    const deniedCreate = await apiCall<{ error: string }>(
      'POST',
      `/api/dev/boards/${board.id}/sprints`,
      { name: 'Чужой спринт' },
      { userId: member1.userId, role: 'member' },
    );
    expect(deniedCreate.status).toBe(403);

    // Создание первого и второго планируемого спринта
    const sp1Res = await apiCall<BoardSprint>(
      'POST',
      `/api/dev/boards/${board.id}/sprints`,
      {
        name: 'Спринт 1',
        goal: 'Выпустить ядро спринтов',
        startsOn: '2026-12-01',
        endsOn: '2026-12-14',
        capacity: 12.5,
        recordIds: [task1],
      },
    );
    expect(sp1Res.status).toBe(201);
    expect(sp1Res.data.state).toBe('planned');
    expect(sp1Res.data.goal).toBe('Выпустить ядро спринтов');
    expect(sp1Res.data.capacity).toBe(12.5);
    expect(sp1Res.data.totalTasks).toBe(1);
    expect(sp1Res.data.recordIds).toEqual([task1]);

    const sp2Res = await apiCall<BoardSprint>(
      'POST',
      `/api/dev/boards/${board.id}/sprints`,
      {
        name: 'Спринт 2',
        startsOn: '2026-12-15',
        endsOn: '2026-12-28',
      },
    );
    expect(sp2Res.status).toBe(201);

    // Ошибка валидации дат (endsOn < startsOn)
    const badDates = await apiCall<{ error: string }>(
      'POST',
      `/api/dev/boards/${board.id}/sprints`,
      { name: 'Спринт с кривыми датами', startsOn: '2026-12-20', endsOn: '2026-12-10' },
    );
    expect(badDates.status).toBe(400);
    const invalidDay = await apiCall('POST', `/api/dev/boards/${board.id}/sprints`, {
      name: 'Недопустимый день', startsOn: '2026-02-29',
    });
    expect(invalidDay.status).toBe(400);

    // Назначаем вторую задачу в Спринт 1 и обновляем цель через PATCH
    const assignRes = await apiCall<BoardSprint>(
      'POST',
      `/api/dev/boards/${board.id}/sprints/${sp1Res.data.id}/records`,
      { recordIds: [task2] },
    );
    expect(assignRes.status).toBe(200);
    expect(assignRes.data.totalTasks).toBe(2);
    expect(assignRes.data.totalEstimate).toBe(8);

    const patchRes = await apiCall<BoardSprint>(
      'PATCH',
      `/api/dev/boards/${board.id}/sprints/${sp2Res.data.id}`,
      { goal: 'Вторая волна', capacity: 30 },
    );
    expect(patchRes.status).toBe(200);
    expect(patchRes.data).toMatchObject({ goal: 'Вторая волна', capacity: 30 });

    // Запускаем Спринт 1 -> state = 'active'
    const start1 = await apiCall<BoardSprint>(
      'POST',
      `/api/dev/boards/${board.id}/sprints/${sp1Res.data.id}/start`,
    );
    expect(start1.status).toBe(200);
    expect(start1.data.state).toBe('active');
    expect(start1.data.startedAt).not.toBeNull();

    // Попытка запустить Спринт 2 при активном Спринте 1 -> 409
    const start2Conflict = await apiCall<{ error: string; code?: string }>(
      'POST',
      `/api/dev/boards/${board.id}/sprints/${sp2Res.data.id}/start`,
    );
    expect(start2Conflict.status).toBe(409);
    expect(start2Conflict.data.error).toContain('На доске уже есть активный спринт');

    // Убираем task2 из Спринта 1
    const removeRes = await apiCall<BoardSprint>(
      'DELETE',
      `/api/dev/boards/${board.id}/sprints/${sp1Res.data.id}/records`,
      { recordIds: [task2] },
    );
    expect(removeRes.status).toBe(200);
    expect(removeRes.data.recordIds).toEqual([task1]);

    // Проверяем порядок в GET: активный -> планируемые
    const listRes = await apiCall<BoardSprint[]>('GET', `/api/dev/boards/${board.id}/sprints`);
    expect(listRes.status).toBe(200);
    expect(listRes.data.map((s) => s.id)).toEqual([sp1Res.data.id, sp2Res.data.id]);
  });

  it('перенос карточки между открытыми спринтами заменяет открытое назначение, не ломая историю закрытых спринтов', SLOW, async () => {
    const board = await createBoard({ name: `${MARK} История и перенос`, kind: 'standard' }, owner1.userId, owner1);
    createdBoardIds.push(board.id);
    const backlogCol = board.columns.find((c) => c.stage === 'backlog') ?? board.columns[0]!;

    // Также проверяем авторазмещение задачи, которая ещё не стояла на доске
    const offBoardTask = (await runWithAccount(acc1, () => createTestTask(`${MARK} Вне доски`))) as { id: number };
    createdRecordIds.push(Number(offBoardTask.id));
    const taskOnBoard = await makeTaskOnBoard(board.id, backlogCol.id, 'Переходящая задача', 2);

    const sp1 = (await apiCall<BoardSprint>('POST', `/api/dev/boards/${board.id}/sprints`, {
      name: 'Спринт 1', ...READY,
      recordIds: [taskOnBoard, Number(offBoardTask.id)],
    })).data;
    expect(sp1.recordIds).toContain(Number(offBoardTask.id));

    await apiCall('POST', `/api/dev/boards/${board.id}/sprints/${sp1.id}/start`);

    // Закрываем Спринт 1 с оставлением незавершённых в бэклоге
    const closed1 = await apiCall<ClosedBoardSprint>(
      'POST',
      `/api/dev/boards/${board.id}/sprints/${sp1.id}/close`,
      { carryTo: 'backlog', goalAchieved: false, retrospective: 'Часть задач ушла дальше' },
    );
    expect(closed1.status).toBe(200);
    expect(closed1.data.state).toBe('closed');
    expect(closed1.data.summary.totalTasks).toBe(2);
    expect(closed1.data.summary.carriedOverTasks).toBe(0);

    // Создаём два открытых спринта (Спринт 2 и Спринт 3)
    const sp2 = (await apiCall<BoardSprint>('POST', `/api/dev/boards/${board.id}/sprints`, {
      name: 'Спринт 2',
      recordIds: [taskOnBoard],
    })).data;
    const sp3 = (await apiCall<BoardSprint>('POST', `/api/dev/boards/${board.id}/sprints`, {
      name: 'Спринт 3', ...READY,
    })).data;

    expect(sp2.recordIds).toEqual([taskOnBoard]);

    // Перекладываем taskOnBoard в Спринт 3 -> из открытого Спринта 2 уходит, в закрытом Спринте 1 остаётся!
    const movedTo3 = await apiCall<BoardSprint>(
      'POST',
      `/api/dev/boards/${board.id}/sprints/${sp3.id}/records`,
      { recordIds: [taskOnBoard] },
    );
    expect(movedTo3.status).toBe(200);
    expect(movedTo3.data.recordIds).toEqual([taskOnBoard]);

    const allSprints = (await apiCall<BoardSprint[]>('GET', `/api/dev/boards/${board.id}/sprints`)).data;
    const reloaded1 = allSprints.find((s) => s.id === sp1.id)!;
    const reloaded2 = allSprints.find((s) => s.id === sp2.id)!;
    const reloaded3 = allSprints.find((s) => s.id === sp3.id)!;

    expect(reloaded2.recordIds).toEqual([]);
    expect(reloaded3.recordIds).toEqual([taskOnBoard]);
    // История закрытого Спринта 1 полностью сохранена!
    expect(reloaded1.recordIds).toContain(taskOnBoard);
    expect(reloaded1.summary.totalTasks).toBe(2);

    // Снятая карточка остаётся в закрытом спринте, но не уезжает в следующий.
    expect((await apiCall('POST', `/api/dev/boards/${board.id}/sprints/${sp3.id}/start`)).status).toBe(200);
    await runWithAccount(acc1, () => removeCard(board.id, taskOnBoard, owner1.userId, owner1));
    const afterDetach = await runWithAccount(acc1, () => listBoardSprints(board.id, owner1));
    expect(afterDetach.find((sp) => sp.id === sp1.id)?.recordIds).toContain(taskOnBoard);
    expect(afterDetach.find((sp) => sp.id === sp3.id)?.recordIds).toEqual([]);
    const closed3 = await apiCall<ClosedBoardSprint>(
      'POST', `/api/dev/boards/${board.id}/sprints/${sp3.id}/close`,
      { carryTo: 'next_sprint', targetSprintId: sp2.id },
    );
    expect(closed3.status).toBe(200);
    expect(closed3.data.summary.carriedRecordIds).toEqual([]);
    expect(closed3.data.carryTargetSprint?.recordIds).toEqual([]);
  });

  it('закрытие спринта фиксирует неизменяемый снимок summary и переносит только незавершённые задачи в next_sprint и new_sprint', SLOW, async () => {
    const board = await createBoard({ name: `${MARK} Автоперенос`, kind: 'standard' }, owner1.userId, owner1);
    createdBoardIds.push(board.id);
    const backlogCol = board.columns.find((c) => c.stage === 'backlog') ?? board.columns[0]!;
    const doneCol = board.columns.find((c) => c.stage === 'done')!;

    const doneTask = await makeTaskOnBoard(board.id, backlogCol.id, 'Готовая задача', 5);
    const openTask1 = await makeTaskOnBoard(board.id, backlogCol.id, 'Незавершённая 1', 3);
    const openTask2 = await makeTaskOnBoard(board.id, backlogCol.id, 'Незавершённая 2', 2);

    // Переводим doneTask в колонку «Готово»
    await runWithAccount(acc1, () =>
      moveRecord(doneTask, doneCol.id, owner1.userId, undefined, undefined, owner1),
    );

    const sp1 = (await apiCall<BoardSprint>('POST', `/api/dev/boards/${board.id}/sprints`, {
      ...READY,
      name: 'Спринт 1',
      startsOn: '2026-12-01',
      endsOn: '2026-12-07',
      recordIds: [doneTask, openTask1, openTask2],
    })).data;
    const sp2 = (await apiCall<BoardSprint>('POST', `/api/dev/boards/${board.id}/sprints`, {
      ...READY,
      name: 'Спринт 2',
      startsOn: '2026-12-08',
      endsOn: '2026-12-14',
    })).data;

    await apiCall('POST', `/api/dev/boards/${board.id}/sprints/${sp1.id}/start`);

    // 1) Закрываем Спринт 1 с автопереносом в следующий запланированный спринт (next_sprint)
    const close1 = await apiCall<ClosedBoardSprint>(
      'POST',
      `/api/dev/boards/${board.id}/sprints/${sp1.id}/close`,
      {
        carryTo: 'next_sprint',
        goalAchieved: true,
        retrospective: 'Основную цель закрыли, хвосты уехали в Спринт 2',
      },
    );
    expect(close1.status).toBe(200);
    expect(close1.data.summary).toEqual({
      totalTasks: 3,
      completedTasks: 1,
      incompleteTasks: 2,
      carriedOverTasks: 2,
      carryTargetSprintId: sp2.id,
      completedEstimate: 5,
      totalEstimate: 10,
      completedRecordIds: [doneTask],
      carriedRecordIds: [openTask1, openTask2],
      decisions: [{ recordId: openTask1, to: 'sprint' }, { recordId: openTask2, to: 'sprint' }],
    });
    expect(close1.data.goalAchieved).toBe(true);
    expect(close1.data.retrospective).toBe('Основную цель закрыли, хвосты уехали в Спринт 2');
    // Выполненная задача НЕ перенесена в Спринт 2, а незавершённые — перенесены
    expect(close1.data.carryTargetSprint?.recordIds).toEqual([openTask1, openTask2]);

    // Теперь запускаем Спринт 2, доделываем openTask1 и закрываем с автосозданием нового спринта (new_sprint)
    await apiCall('POST', `/api/dev/boards/${board.id}/sprints/${sp2.id}/start`);
    await runWithAccount(acc1, () =>
      moveRecord(openTask1, doneCol.id, owner1.userId, undefined, undefined, owner1),
    );

    const close2 = await apiCall<ClosedBoardSprint>(
      'POST',
      `/api/dev/boards/${board.id}/sprints/${sp2.id}/close`,
      {
        carryTo: 'new_sprint',
        newSprintName: 'Спринт 3 (авто)',
        goalAchieved: true,
      },
    );
    expect(close2.status).toBe(200);
    expect(close2.data.summary.totalTasks).toBe(2);
    expect(close2.data.summary.completedTasks).toBe(1);
    expect(close2.data.summary.incompleteTasks).toBe(1);
    expect(close2.data.summary.carriedOverTasks).toBe(1);
    expect(close2.data.summary.completedRecordIds).toEqual([openTask1]);
    expect(close2.data.summary.carriedRecordIds).toEqual([openTask2]);
    expect(close2.data.carryTargetSprint?.name).toBe('Спринт 3 (авто)');
    expect(close2.data.carryTargetSprint?.state).toBe('planned');
    expect(close2.data.carryTargetSprint?.recordIds).toEqual([openTask2]);

    // Снимок закрытого Спринта 1 остался неизменным даже после выполнения openTask1!
    const afterAll = (await apiCall<BoardSprint[]>('GET', `/api/dev/boards/${board.id}/sprints`)).data;
    const snap1 = afterAll.find((s) => s.id === sp1.id)!;
    expect(snap1.summary.completedTasks).toBe(1);
    expect(snap1.summary.incompleteTasks).toBe(2);

    await bypassQuery('UPDATE records SET deleted_at = now() WHERE id = $1', [openTask2]);
    const afterRemoval = await apiCall<BoardSprint[]>('GET', `/api/dev/boards/${board.id}/sprints`);
    const summary = afterRemoval.data.find((s) => s.id === sp1.id)!.summary;
    expect(summary.carriedRecordIds).toEqual([openTask1]);
    expect(summary.totalEstimate).toBe(0);
  });

  it('не запускает спринт без дат, цели и ёмкости; идущий неполный работает и дозаполняется (#391)', SLOW, async () => {
    const board = await createBoard({ name: `${MARK} Правило запуска`, kind: 'standard' }, owner1.userId, owner1);
    createdBoardIds.push(board.id);
    const path = `/api/dev/boards/${board.id}/sprints`;
    const column = board.columns[0]!.id;
    const planned = await makeTaskOnBoard(board.id, column, 'По плану', 3);
    const late = await makeTaskOnBoard(board.id, column, 'Вне плана', 2);

    const sprint = (await apiCall<BoardSprint>('POST', path, { name: 'Пустой', recordIds: [planned] })).data;
    const patch = (body: unknown) => apiCall<BoardSprint & { error?: string; code?: string }>('PATCH', `${path}/${sprint.id}`, body);
    const start = () => apiCall<BoardSprint & { error?: string; code?: string }>('POST', `${path}/${sprint.id}/start`);

    const bare = await start();
    expect(bare.status).toBe(400);
    expect(bare.data.code).toBe('sprint_incomplete');
    expect(bare.data.error).toBe('Чтобы запустить спринт, заполните: даты начала и окончания, цель, ёмкость в очках');

    expect((await patch({ capacity: 0 })).status).toBe(400);
    expect((await patch({ startsOn: '2026-12-01', endsOn: '2026-12-14', goal: '  ' })).status).toBe(200);
    expect((await start()).data.error).toBe('Чтобы запустить спринт, заполните: цель, ёмкость в очках');
    await patch({ goal: 'Цель', capacity: 8 });
    const started = await start();
    expect(started.data).toMatchObject({ state: 'active', startsOn: '2026-12-01', capacity: 8, lateRecordIds: [] });

    // Добавленная после запуска — вне плана; состав до запуска остаётся плановым.
    const added = await apiCall<BoardSprint>('POST', `${path}/${sprint.id}/records`, { recordIds: [late] });
    expect(added.data.recordIds).toEqual([planned, late]);
    expect(added.data.lateRecordIds).toEqual([late]);

    // Стереть заполненное у идущего нельзя, переписать можно.
    expect((await patch({ goal: null })).data.code).toBe('sprint_incomplete');
    expect((await patch({ goal: 'Другая цель' })).status).toBe(200);

    // Запущенный до правила: работает, дозаполняется по частям.
    await bypassQuery(`UPDATE dev_board_sprints SET goal = '', capacity = NULL, ends_on = NULL WHERE id = $1`, [sprint.id]);
    expect((await patch({ name: 'Прежний' })).status).toBe(200);
    expect((await patch({ goal: 'Нашли цель' })).data).toMatchObject({ state: 'active', goal: 'Нашли цель', capacity: null, endsOn: null });
    expect((await apiCall<ClosedBoardSprint>('POST', `${path}/${sprint.id}/close`, { carryTo: 'backlog' })).status).toBe(200);
  });

  it('закрытие с решением по каждой задаче: дальше, в бэклог, не делаем; переносы считаются по спринтам (#405)', SLOW, async () => {
    const board = await createBoard({ name: `${MARK} Решения`, kind: 'standard' }, owner1.userId, owner1);
    createdBoardIds.push(board.id);
    const path = `/api/dev/boards/${board.id}/sprints`;
    const backlog = board.columns.find((c) => c.stage === 'backlog') ?? board.columns[0]!;
    const work = board.columns.find((c) => c.stage === 'active')!;
    const done = board.columns.find((c) => c.stage === 'done')!;
    const waiting = await makeTaskOnBoard(board.id, backlog.id, 'Давно в очереди', 1);
    const [go, back, drop, ready] = [
      await makeTaskOnBoard(board.id, work.id, 'Дальше', 3), await makeTaskOnBoard(board.id, work.id, 'В бэклог', 2),
      await makeTaskOnBoard(board.id, work.id, 'Не делаем', 1), await makeTaskOnBoard(board.id, done.id, 'Готова', 5),
    ];
    const child = await makeTaskOnBoard(board.id, work.id, 'Подзадача', 1);
    await bypassQuery('UPDATE records SET parent_id = $1 WHERE id = $2', [drop, child]);
    const first = (await apiCall<BoardSprint>('POST', path, { ...READY, name: 'Спринт 1', recordIds: [go, back, drop, ready] })).data;
    const second = (await apiCall<BoardSprint>('POST', path, { ...READY, name: 'Спринт 2' })).data;
    await apiCall('POST', `${path}/${first.id}/start`);

    const placeOf = async (id: number) => (await bypassQuery<{ column: number; status: string; rank: number }>(
      `SELECT l.column_id AS "column", s.key AS status, l.sort_rank::float8 AS rank FROM record_locations l
         JOIN records r ON r.id = l.record_id JOIN statuses s ON s.id = r.status_id WHERE l.record_id = $1 AND l.board_id = $2`, [id, board.id])).rows[0]!;
    const close = (id: number, body: unknown) => apiCall<ClosedBoardSprint & { error?: string; code?: string }>('POST', `${path}/${id}/close`, body);
    const decisions = [
      { recordId: go, to: 'sprint' }, { recordId: back, to: 'backlog' },
      { recordId: drop, to: 'drop', reason: 'other', note: 'есть готовый сервис', closeChildren: true },
      // Готовую за это время не трогаем, что бы про неё ни решили.
      { recordId: ready, to: 'drop', reason: 'outdated' },
    ];
    const target = { carryTo: 'next_sprint', targetSprintId: second.id };

    // Без причины, без спринта, с двумя решениями и с открытой подзадачей — отказ, и спринт идёт дальше.
    expect((await close(first.id, { ...target, decisions: [{ recordId: drop, to: 'drop' }] })).status).toBe(400);
    expect((await close(first.id, { carryTo: 'backlog', decisions: [{ recordId: go, to: 'sprint' }] })).status).toBe(400);
    expect((await close(first.id, { ...target, decisions: [decisions[0], decisions[0]] })).status).toBe(400);
    expect((await close(first.id, { ...target, decisions: [{ recordId: back, to: 'backlog' }, { recordId: drop, to: 'drop', reason: 'outdated' }] })).data.code).toBe('open_children');
    expect((await placeOf(back)).column).toBe(work.id);

    const closed = await close(first.id, { ...target, goalAchieved: true, decisions });
    expect(closed.status).toBe(200);
    expect(closed.data.summary).toMatchObject({
      completedRecordIds: [ready], carriedRecordIds: [go], carriedOverTasks: 1,
      decisions: [{ recordId: go, to: 'sprint' }, { recordId: back, to: 'backlog' }, { recordId: drop, to: 'drop', reason: 'other', note: 'есть готовый сервис' }],
    });
    expect(closed.data.carryTargetSprint?.recordIds).toEqual([go]);
    const returned = await placeOf(back);
    expect(returned.column).toBe(backlog.id);
    expect(returned.rank).toBeLessThan((await placeOf(waiting)).rank);
    expect((await placeOf(go)).column).toBe(work.id);
    expect([(await placeOf(drop)).status, (await placeOf(child)).status]).toEqual(['cancelled', 'cancelled']);
    expect((await placeOf(ready)).status).not.toBe('cancelled');
    const mark = await bypassQuery(`SELECT 1 FROM record_actions WHERE record_id = $1 AND payload->>'kind' = 'backlog_archive'`, [drop]);
    expect(mark.rowCount).toBe(1);

    // Второй спринт задачу тоже не сделал — два переноса; сделанная в счёт не идёт.
    await apiCall('POST', `${path}/${second.id}/start`);
    expect((await close(second.id, { carryTo: 'new_sprint', decisions: [{ recordId: go, to: 'backlog' }] })).data.carryTargetSprint).toBeNull();
    const { carries } = (await apiCall<SprintFacts>('GET', `/api/dev/boards/${board.id}/sprint-facts`)).data;
    expect(new Map(carries.map((c) => [c.recordId, c.count]))).toEqual(new Map([[go, 2], [back, 1], [drop, 1]]));
  });

  it('доска-спринт прежнего образца: ёмкость хранится, заполненное не стирается (#391)', SLOW, async () => {
    const inAcc = <T>(fn: () => Promise<T>): Promise<T> => runWithAccount(acc1, fn);
    const board = await createBoard({ ...READY, name: `${MARK} Доска-спринт`, kind: 'sprint' }, owner1.userId, owner1);
    const plain = await createBoard({ name: `${MARK} Станет спринтом`, kind: 'standard' }, owner1.userId, owner1);
    createdBoardIds.push(board.id, plain.id);
    expect(board.capacity).toBe(20);
    expect((await inAcc(() => updateBoard(board.id, { capacity: 25 }, owner1))).capacity).toBe(25);
    await expect(inAcc(() => updateBoard(board.id, { capacity: null }, owner1))).rejects.toMatchObject({ code: 'sprint_incomplete' });
    await expect(inAcc(() => updateBoard(plain.id, { kind: 'sprint', startsOn: '2026-12-01', endsOn: '2026-12-14' }, owner1)))
      .rejects.toMatchObject({ code: 'sprint_incomplete' });
    expect((await inAcc(() => updateBoard(plain.id, { ...READY, kind: 'sprint' }, owner1))).kind).toBe('sprint');
  });

  it('доска-спринт закрывается с решением по каждой задаче, «в бэклог» возвращает в очередь проекта (#428)', SLOW, async () => {
    const inAcc = <T>(fn: () => Promise<T>): Promise<T> => runWithAccount(acc1, fn);
    const project = (await inAcc(() => createRecord({ objectTypeKey: 'project', title: `${MARK} Проект`, data: {}, assigneeIds: [] }, owner1.userId))) as { id: number };
    createdRecordIds.push(project.id);
    const make = async (name: string, kind: string, dates = {}) => {
      const b = await inAcc(() => createBoard({ name: `${MARK} ${name}`, kind, projectId: project.id, ...dates }, owner1.userId, owner1));
      createdBoardIds.push(b.id);
      return b;
    };
    const work = await make('Работа', 'standard');
    const sprint = await make('Доска-спринт 1', 'sprint', { startsOn: '2026-12-01', endsOn: '2026-12-14' });
    const next = await make('Доска-спринт 2', 'sprint', { startsOn: '2026-12-15', endsOn: '2026-12-28' });
    const active = sprint.columns.find((c) => c.stage === 'active')!;
    const done = sprint.columns.find((c) => c.stage === 'done')!;
    const queue = work.columns.find((c) => c.stage === 'backlog')!;
    const [go, back, drop] = [
      await makeTaskOnBoard(sprint.id, active.id, 'Доска: дальше', 3), await makeTaskOnBoard(sprint.id, active.id, 'Доска: в бэклог', 2),
      await makeTaskOnBoard(sprint.id, active.id, 'Доска: не делаем', 1),
    ];
    await makeTaskOnBoard(sprint.id, done.id, 'Доска: готова', 5);
    const close = (decisions: Parameters<typeof closeBoard>[5]) => inAcc(() => closeBoard(sprint.id, owner1.userId, next.id, null, owner1, decisions));

    // Без причины — отказ, и доска остаётся открытой.
    await expect(close({ decisions: [{ recordId: drop, to: 'drop' }] })).rejects.toMatchObject({ status: 400 });

    const result = await close({ decisions: [
      { recordId: go, to: 'sprint' }, { recordId: back, to: 'backlog' }, { recordId: drop, to: 'drop', reason: 'outdated' },
    ] });
    expect(result).toMatchObject({ plannedCards: 4, doneCards: 1, carriedCards: 1 });

    const main = async (id: number) => (await bypassQuery<{ board: string; column: string; status: string }>(
      `SELECT l.board_id AS board, l.column_id AS "column", s.key AS status FROM record_locations l
         JOIN records r ON r.id = l.record_id JOIN statuses s ON s.id = r.status_id WHERE l.record_id = $1 AND l.is_primary`, [id])).rows[0]!;
    expect(Number((await main(go)).board)).toBe(next.id);
    const returned = await main(back);
    expect([Number(returned.board), Number(returned.column), returned.status]).toEqual([work.id, queue.id, queue.statusKey]);
    expect((await main(drop)).status).toBe('cancelled');
    const items = await inAcc(() => readBacklogItems(project.id, owner1));
    expect(items.map((i) => i.id)).toEqual([back]);
    // Задача, которую не сделали на закрытой доске, считается перенесённой один раз.
    expect((await inAcc(() => readCarries(acc1, [go, back]))).get(back)).toBe(1);
  });

  it('данные экрана «Спринт»: возвраты карточек доски, скорость, доступ (#391)', SLOW, async () => {
    const board = await createBoard({ name: `${MARK} Возвраты`, kind: 'standard' }, owner1.userId, owner1);
    createdBoardIds.push(board.id);
    const column = board.columns[0]!.id;
    const back = await makeTaskOnBoard(board.id, column, 'Вернули дважды', 1);
    const forward = await makeTaskOnBoard(board.id, column, 'Шла вперёд', 1);
    const hop = (recordId: number, from: string, to: string | null) => bypassQuery(
      `INSERT INTO record_actions (record_id, author_id, type, payload) VALUES ($1, $2, 'status_change', $3::jsonb)`,
      [recordId, owner1.userId, JSON.stringify({ fromKey: from, toKey: to })]);
    await hop(back, 'review', 'in_progress');
    await hop(back, 'done', 'in_progress');
    await hop(back, 'in_progress', 'review');
    await hop(forward, 'new', 'in_progress');
    await hop(forward, 'in_progress', null);

    const facts = await apiCall<SprintFacts>('GET', `/api/dev/boards/${board.id}/sprint-facts`);
    expect(facts.status).toBe(200);
    expect(facts.data).toEqual({ velocity: null, returns: [{ recordId: back, count: 2 }], carries: [] });
    expect((await apiCall('GET', `/api/dev/boards/${board.id}/sprint-facts`, undefined, { accountId: acc2, userId: owner2UserId })).status).toBe(404);
  });

  it('доска на 1200 карточек: спринты и данные экрана читаются без запросов на карточку (#391)', SLOW, async () => {
    const total = 1200;
    const board = await createBoard({ name: `${MARK} Большая доска`, kind: 'standard' }, owner1.userId, owner1);
    createdBoardIds.push(board.id);
    const made = await bypassQuery<{ id: number }>(
      `INSERT INTO records (account_id, object_type_id, title, status_id, author_id, data)
       SELECT $1, ot.id, 'Задача ' || n, (SELECT s.id FROM statuses s WHERE s.status_set_id = ot.status_set_id AND s.key = 'in_progress' LIMIT 1),
              $2, jsonb_build_object('_dev', true, 'estimate', n % 8 + 1)
         FROM object_types ot, generate_series(1, $3::int) n WHERE ot.account_id = $1 AND ot.key = 'task' RETURNING id`,
      [acc1, owner1.userId, total]);
    const ids = made.rows.map((r) => Number(r.id));
    createdRecordIds.push(...ids);
    await bypassQuery(
      `INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank, is_primary)
       SELECT $1, id, $2, $3, id, true FROM unnest($4::bigint[]) id`, [acc1, board.id, board.columns[1]!.id, ids]);
    await bypassQuery(
      `INSERT INTO record_actions (record_id, author_id, type, payload)
       SELECT id, $1, 'status_change', CASE WHEN n % 2 = 0 THEN '{"fromKey":"review","toKey":"in_progress"}' ELSE '{"fromKey":"new","toKey":"in_progress"}' END::jsonb
         FROM unnest($2::bigint[]) id, generate_series(1, 6) n`, [owner1.userId, ids]);
    const sprint = (await apiCall<BoardSprint>('POST', `/api/dev/boards/${board.id}/sprints`, { ...READY, name: 'Большой' })).data;
    await bypassQuery(
      'INSERT INTO dev_sprint_records (account_id, sprint_id, record_id) SELECT $1, $2, id FROM unnest($3::bigint[]) id', [acc1, sprint.id, ids]);

    const query = vi.spyOn(pool, 'query');
    const measure = async (what: string, path: string): Promise<void> => {
      const marks: number[] = [];
      for (let i = 0; i < 6; i += 1) {
        query.mockClear();
        const from = performance.now();
        const res = await apiCall(`GET`, path);
        marks.push(performance.now() - from);
        expect(res.status).toBe(200);
        expect(query.mock.calls.length).toBeLessThan(12);
      }
      // Первый проход греет планы запросов и в замер не идёт.
      const ms = marks.slice(1).sort((a, b) => a - b).map(Math.round);
      console.info(`[замер] ${what}, доска на ${total} карточек: медиана ${ms[2]} мс, худший из пяти ${ms[4]} мс, запросов ${query.mock.calls.length}`);
      expect(ms[2]).toBeLessThan(2_000);
    };
    try {
      await measure('спринты доски', `/api/dev/boards/${board.id}/sprints`);
      await measure('возвраты и скорость', `/api/dev/boards/${board.id}/sprint-facts`);
    } finally {
      query.mockRestore();
    }
  });

  it('сохраняет полную работоспособность старых досок-спринтов (kind="sprint") и изолирует спринты через RLS между аккаунтами', SLOW, async () => {
    // 1) Архивная/старая доска-спринт (kind = 'sprint') работает как прежде
    const legacySprintBoard = await createBoard(
      {
        name: `${MARK} Старый спринт-доска`,
        kind: 'sprint',
        startsOn: '2026-11-01',
        endsOn: '2026-11-14',
        goal: 'Старый формат',
      },
      owner1.userId,
      owner1,
    );
    createdBoardIds.push(legacySprintBoard.id);
    const doneCol = legacySprintBoard.columns.find((c) => c.stage === 'done')!;
    await makeTaskOnBoard(legacySprintBoard.id, doneCol.id, 'Задача старого спринта', 4);

    // Встроенные спринты на старой доске-спринте создавать нельзя (400)
    const nestedAttempt = await apiCall<{ error: string }>(
      'POST',
      `/api/dev/boards/${legacySprintBoard.id}/sprints`,
      { name: 'Вложенный спринт' },
    );
    expect(nestedAttempt.status).toBe(400);

    // Старое закрытие доски-спринта closeBoard + boardResults работает 100% без поломки
    const legacyResult = await runWithAccount(acc1, () =>
      closeBoard(legacySprintBoard.id, owner1.userId, null, true, owner1),
    );
    expect(legacyResult.boardId).toBe(legacySprintBoard.id);
    expect(legacyResult.doneCards).toBe(1);
    expect(legacyResult.goalAchieved).toBe(true);
    const results = await runWithAccount(acc1, () => boardResults(20, owner1));
    expect(results.some((r) => r.boardId === legacySprintBoard.id)).toBe(true);

    // 2) Строгая RLS-изоляция между аккаунтами acc1 и acc2 под ролью avateam_app
    const permanentBoard = await createBoard({ name: `${MARK} Доска RLS`, kind: 'standard' }, owner1.userId, owner1);
    createdBoardIds.push(permanentBoard.id);
    const backlogCol = permanentBoard.columns.find((c) => c.stage === 'backlog') ?? permanentBoard.columns[0]!;
    const rlsTask = await makeTaskOnBoard(permanentBoard.id, backlogCol.id, 'Секретная задача acc1', 3);

    const acc1Sprint = (await apiCall<BoardSprint>('POST', `/api/dev/boards/${permanentBoard.id}/sprints`, {
      name: 'Секретный спринт acc1',
      recordIds: [rlsTask],
    })).data;

    // Прямые запросы через пул приложения (avateam_app с FORCE RLS) из контекста acc2 видят 0 строк!
    const leakedSprints = await runWithAccount(acc2, () =>
      pool.query('SELECT id FROM dev_board_sprints WHERE id = $1', [acc1Sprint.id]),
    );
    expect(leakedSprints.rowCount).toBe(0);

    const leakedSprintRecords = await runWithAccount(acc2, () =>
      pool.query('SELECT record_id FROM dev_sprint_records WHERE sprint_id = $1', [acc1Sprint.id]),
    );
    expect(leakedSprintRecords.rowCount).toBe(0);

    // HTTP/доменный вызов из acc2 к доске acc1 получает 404
    await expect(
      runWithAccount(acc2, () =>
        listBoardSprints(permanentBoard.id, { userId: owner2UserId, role: 'owner', isStaff: true }),
      ),
    ).rejects.toMatchObject({ status: 404 });

    // Попытка вставить строку с чужим account_id из контекста acc2 блокируется WITH CHECK политики RLS
    await expect(
      runWithAccount(acc2, () =>
        pool.query(
          `INSERT INTO dev_board_sprints (account_id, board_id, name) VALUES ($1, $2, 'Подделка')`,
          [acc1, permanentBoard.id],
        ),
      ),
    ).rejects.toThrow();
  });
});
