// Модульные тесты forecast-mc.ts и capacity.ts:
// - #526: simulateWhatIf учитывает сотрудников в режиме hours с weeklyTasks = 0 в recommendedAssignee
// - #675: многопроектный фильтр учитывает задачи, привязанные к проекту только через доску
// - #676: многопроектный фильтр применяется в SQL до лимита MAX_OPEN_TASKS_PREVIEW = 50
// - #677: simulateWhatIf применяет projectIds и проверяет доступ через visibleProjectsAmong
// - #678: скорость (12 нед.) и прогноз P50/P85 фильтруются по projectIds так же, как по одному projectId

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computeEffectiveCapacity, computeLoadPct, effectiveCapacityUnits } from './capacity.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  assertProjectAccess: vi.fn(),
  assertBoardAccess: vi.fn(),
  readScopeOf: vi.fn(),
  visibleProjectsAmong: vi.fn(),
  projectKeysOfRecords: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../permissions.js', () => ({
  visibleDataSql: (_role: string, _ot: string, _key: string, expr: string) => expr,
  can: vi.fn().mockResolvedValue(true),
}));
vi.mock('../records.js', () => ({
  recordReadScopeSql: () => '',
  getRecord: vi.fn(),
  isRecordAuditor: vi.fn().mockResolvedValue(false),
}));
vi.mock('../records/assignees.js', () => ({
  transferTaskAssignee: vi.fn(),
}));
vi.mock('./boards.js', () => ({
  assertBoardAccess: mocks.assertBoardAccess,
}));
vi.mock('./project-access.js', () => ({
  assertProjectAccess: mocks.assertProjectAccess,
  notHiddenSql: () => 'TRUE',
  readScopeOf: mocks.readScopeOf,
}));
vi.mock('./visible-projects.js', () => ({
  visibleProjectsAmong: mocks.visibleProjectsAmong,
}));
vi.mock('./project-key.js', () => ({
  projectKeysOfRecords: mocks.projectKeysOfRecords,
  taskKeyFormatter: () => (id: number) => `AVA-${id}`,
}));

import { getReleaseForecast, getWorkloadForecast, simulateWhatIf } from './forecast-mc.js';

const STAFF_VIEWER = { userId: 1, role: 'member' as const, isStaff: true };
const FIXED_NOW = new Date('2026-12-16T12:00:00.000Z'); // Среда

/** Проверить, что все плейсхолдеры $1..$N совпадают с длиной params. */
function expectParamsMatchPlaceholders(sql: string, params: unknown[]): void {
  const nums = new Set([...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
  expect(nums.size).toBe(params.length);
  for (let i = 1; i <= params.length; i += 1) {
    expect(nums.has(i), `placeholder $${i} missing in SQL`).toBe(true);
  }
}

function makeUserRow(over: Partial<{
  userId: number;
  login: string;
  name: string;
  kind: string;
  mode: 'hours' | 'tasks' | null;
  weeklyHours: number | null;
  weeklyTasks: number | null;
  vacationFrom: string | null;
  vacationTo: string | null;
  dutyHoursPerWeek: number | null;
}> = {}) {
  return {
    userId: 10,
    login: 'dev1',
    name: 'Разработчик 1',
    kind: 'staff',
    mode: 'tasks' as const,
    weeklyHours: 40,
    weeklyTasks: 8,
    vacationFrom: null,
    vacationTo: null,
    dutyHoursPerWeek: 0,
    ...over,
  };
}

function makeOpenRow(over: Partial<{
  userId: number;
  id: number;
  seq: number | null;
  title: string;
  statusKey: string;
  statusName: string;
  inProgress: boolean;
  estimateRaw: string | null;
  priorityRaw: string | null;
  dueAt: string | null;
  projectId: number | null;
}> = {}) {
  return {
    userId: 10,
    id: 100,
    seq: 100,
    title: 'Задача',
    statusKey: 'open',
    statusName: 'Открыта',
    inProgress: false,
    estimateRaw: null,
    priorityRaw: '2',
    dueAt: null,
    projectId: 10,
    ...over,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.assertProjectAccess.mockResolvedValue(undefined);
  mocks.assertBoardAccess.mockResolvedValue(undefined);
  mocks.readScopeOf.mockResolvedValue({ hiddenIds: [] });
  mocks.visibleProjectsAmong.mockImplementation(async (_viewer: unknown, ids: Iterable<number>) => new Set(ids));
  mocks.projectKeysOfRecords.mockResolvedValue(new Map());
});

describe('#526 — режим ёмкости hours с weeklyTasks = 0 в simulateWhatIf', () => {
  it('effectiveCapacityUnits выбирает эффективные часы в режиме hours и задачи в режиме tasks', () => {
    const hoursCap = computeEffectiveCapacity({ mode: 'hours', weeklyHours: 40, weeklyTasks: 0 }, FIXED_NOW);
    expect(hoursCap.effectiveWeeklyHours).toBe(40);
    expect(hoursCap.effectiveWeeklyTasks).toBe(0);
    expect(effectiveCapacityUnits(hoursCap)).toBe(40);
    expect(computeLoadPct(0, 0, 0, hoursCap).capacityUnits).toBe(40);

    const zeroHoursCap = computeEffectiveCapacity({ mode: 'hours', weeklyHours: 0, weeklyTasks: 8 }, FIXED_NOW);
    expect(effectiveCapacityUnits(zeroHoursCap)).toBe(0);

    const fullDutyHoursCap = computeEffectiveCapacity({ mode: 'hours', weeklyHours: 40, dutyHoursPerWeek: 40, weeklyTasks: 8 }, FIXED_NOW);
    expect(effectiveCapacityUnits(fullDutyHoursCap)).toBe(0);

    const tasksZeroCap = computeEffectiveCapacity({ mode: 'tasks', weeklyHours: 40, weeklyTasks: 0 }, FIXED_NOW);
    expect(effectiveCapacityUnits(tasksZeroCap)).toBe(0);
  });

  it('simulateWhatIf рекомендует сотрудника в режиме hours с weeklyHours > 0 и weeklyTasks = 0', async () => {
    mocks.query
      .mockResolvedValueOnce({
        rows: [
          // Сотрудник в режиме hours с weeklyTasks = 0 и 0 задач — самый свободный.
          makeUserRow({ userId: 11, login: 'hours_dev', name: 'Анна Часова', mode: 'hours', weeklyHours: 40, weeklyTasks: 0 }),
          // Сотрудник в режиме tasks, уже загружен на 50%.
          makeUserRow({ userId: 12, login: 'tasks_dev', name: 'Борис Задачников', mode: 'tasks', weeklyHours: 40, weeklyTasks: 8 }),
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          makeOpenRow({ userId: 12, id: 1 }),
          makeOpenRow({ userId: 12, id: 2 }),
          makeOpenRow({ userId: 12, id: 3 }),
          makeOpenRow({ userId: 12, id: 4 }),
        ],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    const res = await simulateWhatIf({ additionalTasks: 1, now: FIXED_NOW }, STAFF_VIEWER);

    expect(res.recommendedAssignee?.userId).toBe(11);
    expect(res.recommendedAssignee?.currentLoadPct).toBe(0);
    expect(res.recommendedAssignee?.newLoadPct).toBe(13); // 1 задача без оценки = 5ч / 40ч = 13%
  });

  it('simulateWhatIf исключает сотрудников с нулевой ёмкостью в их активном режиме (hours с 0ч или 100% дежурством, tasks с 0 задач)', async () => {
    mocks.query
      .mockResolvedValueOnce({
        rows: [
          makeUserRow({ userId: 21, login: 'zero_hours', name: 'Ноль Часов', mode: 'hours', weeklyHours: 0, weeklyTasks: 8 }),
          makeUserRow({ userId: 22, login: 'full_duty', name: 'На Дежурстве', mode: 'hours', weeklyHours: 40, dutyHoursPerWeek: 40, weeklyTasks: 8 }),
          makeUserRow({ userId: 23, login: 'zero_tasks', name: 'Ноль Задач', mode: 'tasks', weeklyHours: 40, weeklyTasks: 0 }),
          makeUserRow({
            userId: 24, login: 'on_vacation', name: 'В Отпуске', mode: 'hours', weeklyHours: 40, weeklyTasks: 0,
            vacationFrom: '2026-12-14', vacationTo: '2026-12-20',
          }),
        ],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    const res = await simulateWhatIf({ additionalTasks: 1, now: FIXED_NOW }, STAFF_VIEWER);
    expect(res.recommendedAssignee).toBeNull();
    expect(res.impacts).toHaveLength(4);
  });
});

describe('#675, #676, #677, #678 — серверная многопроектная фильтрация (projectIds)', () => {
  it('#675 + #678: getWorkloadForecast фильтрует открытые И закрытые задачи через COALESCE(r.project_id, board.project_id) = ANY($N::bigint[])', async () => {
    mocks.query
      .mockResolvedValueOnce({
        rows: [makeUserRow({ userId: 10, login: 'x', name: 'Исполнитель X', mode: 'tasks', weeklyTasks: 8 })],
      })
      // Открытая задача, привязанная к проекту 10 только через доску (COALESCE возвращает 10)
      .mockResolvedValueOnce({
        rows: [
          makeOpenRow({ userId: 10, id: 501, title: 'Задача через доску A', projectId: 10 }),
          makeOpenRow({ userId: 10, id: 502, title: 'Задача в проекте B', projectId: 20 }),
        ],
      })
      // Закрытые задачи за 12 недель только в проектах [10, 20]
      .mockResolvedValueOnce({
        rows: [{ userId: 10, firstClosedAt: '2026-10-01T10:00:00.000Z' }],
      })
      .mockResolvedValueOnce({
        rows: [
          { userId: 10, weekIso: '2026-10-12', closedCount: 2 },
          { userId: 10, weekIso: '2026-10-19', closedCount: 2 },
          { userId: 10, weekIso: '2026-10-26', closedCount: 2 },
          { userId: 10, weekIso: '2026-11-02', closedCount: 2 },
          { userId: 10, weekIso: '2026-11-09', closedCount: 2 },
          { userId: 10, weekIso: '2026-11-16', closedCount: 2 },
        ],
      });

    const res = await getWorkloadForecast({ projectIds: [10, 20], now: FIXED_NOW }, STAFF_VIEWER);

    expect(mocks.visibleProjectsAmong).toHaveBeenCalledWith(STAFF_VIEWER, [10, 20]);
    expect(mocks.query).toHaveBeenCalledTimes(4);

    const [openSql, openParams] = mocks.query.mock.calls[1] as [string, unknown[]];
    const [spanSql, spanParams] = mocks.query.mock.calls[2] as [string, unknown[]];
    const [weeklySql, weeklyParams] = mocks.query.mock.calls[3] as [string, unknown[]];

    expectParamsMatchPlaceholders(openSql, openParams);
    expectParamsMatchPlaceholders(spanSql, spanParams);
    expectParamsMatchPlaceholders(weeklySql, weeklyParams);

    // #675: и в SELECT, и в WHERE используется эффективный проект задачи с учётом доски
    expect(openSql).toContain('COALESCE(r.project_id, (');
    expect(openSql).toContain('JOIN boards b ON b.id = l.board_id');
    expect(openSql).toContain('AS "projectId"');
    expect(openSql).toContain('= ANY($2::bigint[])');
    expect(openParams).toEqual([1, [10, 20]]);

    // #678: оба запроса истории закрытых задач фильтруются по тем же projectIds через COALESCE(r.project_id, board.project_id)
    expect(spanSql).toContain('COALESCE(r.project_id, (');
    expect(spanSql).toContain('= ANY($3::bigint[])');
    expect(spanParams[2]).toEqual([10, 20]);

    expect(weeklySql).toContain('COALESCE(r.project_id, (');
    expect(weeklySql).toContain('= ANY($3::bigint[])');
    expect(weeklyParams[2]).toEqual([10, 20]);

    const person = res.humans[0]!;
    expect(person.openCount).toBe(2);
    expect(person.openTasks.map((t) => t.projectId)).toEqual([10, 20]);
    expect(person.closedLast12Weeks).toBe(12);
    expect(person.weeklyThroughput).toBe(1);
    expect(person.hasEnoughHistory).toBe(true);
    expect(person.p50Date).not.toBeNull();
    expect(person.p85Date).not.toBeNull();
    expect(res.summary.humanWeeklyThroughput).toBe(1);
  });

  it('#676: при >50 открытых задачах внутри многопроектного продукта openCount и loadPct считают все, а preview обрезается до 50 после SQL-фильтра', async () => {
    const fiftyFiveProductTasks = Array.from({ length: 55 }, (_, i) =>
      makeOpenRow({ userId: 10, id: 1000 + i, projectId: i % 2 === 0 ? 10 : 20 }),
    );
    mocks.query
      .mockResolvedValueOnce({ rows: [makeUserRow({ userId: 10, weeklyTasks: 10 })] })
      .mockResolvedValueOnce({ rows: fiftyFiveProductTasks })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    const res = await getWorkloadForecast({ projectIds: [10, 20], now: FIXED_NOW }, STAFF_VIEWER);
    const person = res.humans[0]!;

    expect(person.openCount).toBe(55);
    expect(person.openTasks).toHaveLength(50);
    expect(person.workloadUnits).toBe(55);
    expect(person.loadPct).toBe(550);
    expect(person.overloaded).toBe(true);
  });

  it('#677: simulateWhatIf прокидывает projectIds и считает текущую нагрузку строго по проектам продукта', async () => {
    mocks.query
      .mockResolvedValueOnce({
        rows: [
          makeUserRow({ userId: 10, login: 'x', name: 'Сотрудник X', weeklyTasks: 8 }),
          makeUserRow({ userId: 20, login: 'y', name: 'Сотрудник Y', weeklyTasks: 8 }),
        ],
      })
      // У X в проектах [10, 20] — 2 открытые задачи (10 вне продукта отсечены SQL-фильтром); у Y — 0
      .mockResolvedValueOnce({
        rows: [
          makeOpenRow({ userId: 10, id: 1, projectId: 10 }),
          makeOpenRow({ userId: 10, id: 2, projectId: 20 }),
        ],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    const res = await simulateWhatIf({ additionalTasks: 2, projectIds: [10, 20], now: FIXED_NOW }, STAFF_VIEWER);

    expect(mocks.visibleProjectsAmong).toHaveBeenCalledWith(STAFF_VIEWER, [10, 20]);
    const [openSql, openParams] = mocks.query.mock.calls[1] as [string, unknown[]];
    expectParamsMatchPlaceholders(openSql, openParams);
    expect(openParams).toEqual([1, [10, 20]]);

    const impactX = res.impacts.find((i) => i.userId === 10)!;
    const impactY = res.impacts.find((i) => i.userId === 20)!;
    expect(impactX.currentOpenCount).toBe(2);
    expect(impactX.currentLoadPct).toBe(25);
    expect(impactX.newOpenCount).toBe(4);
    expect(impactX.newLoadPct).toBe(50);
    expect(impactY.currentOpenCount).toBe(0);
    expect(impactY.currentLoadPct).toBe(0);
    expect(res.recommendedAssignee?.userId).toBe(20);
  });

  it('безопасность: visibleProjectsAmong отсекает недоступные проекты из projectIds (не утекают чужие задачи)', async () => {
    mocks.visibleProjectsAmong.mockResolvedValueOnce(new Set([10]));
    mocks.query
      .mockResolvedValueOnce({ rows: [makeUserRow({ userId: 10 })] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    await getWorkloadForecast({ projectIds: [10, 999], now: FIXED_NOW }, STAFF_VIEWER);

    expect(mocks.visibleProjectsAmong).toHaveBeenCalledWith(STAFF_VIEWER, [10, 999]);
    const [openSql, openParams] = mocks.query.mock.calls[1] as [string, unknown[]];
    expectParamsMatchPlaceholders(openSql, openParams);
    // Остался только видимый проект 10 (999 отброшен)
    expect(openSql).toContain('= $2');
    expect(openParams).toEqual([1, 10]);
  });

  it('пустой projectIds или все проекты недоступны: возвращает нулевую нагрузку без чтения таблицы records', async () => {
    mocks.visibleProjectsAmong.mockResolvedValueOnce(new Set());
    mocks.query.mockResolvedValueOnce({ rows: [makeUserRow({ userId: 10 })] });

    const resDenied = await getWorkloadForecast({ projectIds: [999], now: FIXED_NOW }, STAFF_VIEWER);
    expect(mocks.query).toHaveBeenCalledTimes(1); // только usersRes
    expect(resDenied.humans[0]!.openCount).toBe(0);
    expect(resDenied.humans[0]!.closedLast12Weeks).toBe(0);
    expect(resDenied.summary.humanOpenTasks).toBe(0);

    mocks.query.mockReset().mockResolvedValueOnce({ rows: [makeUserRow({ userId: 10 })] });
    const resEmpty = await getWorkloadForecast({ projectIds: [], now: FIXED_NOW }, STAFF_VIEWER);
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(resEmpty.summary.humanOpenTasks).toBe(0);
  });

  it('превышение лимита MAX_SCOPE_PROJECT_IDS (>200) отвергается ошибкой 400 до запросов к БД', async () => {
    const tooMany = Array.from({ length: 201 }, (_, i) => i + 1);
    await expect(getWorkloadForecast({ projectIds: tooMany }, STAFF_VIEWER)).rejects.toMatchObject({ status: 400 });
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('getReleaseForecast с multi-project projectIds фильтрует доски, остаток и историю по projectIds', async () => {
    mocks.query
      // boardsRes
      .mockResolvedValueOnce({
        rows: [
          { boardId: 77, name: 'Релиз A', kind: 'milestones', projectId: 10, projectName: 'Проект A', endsOn: '2027-01-15', openCount: 4 },
          { boardId: 78, name: 'Релиз B', kind: 'milestones', projectId: 20, projectName: 'Проект B', endsOn: '2027-01-20', openCount: 3 },
        ],
      })
      // remRow
      .mockResolvedValueOnce({ rows: [{ n: 7 }] })
      // spanRes
      .mockResolvedValueOnce({ rows: [{ firstClosedAt: '2026-10-01T00:00:00.000Z' }] })
      // weeklyRes
      .mockResolvedValueOnce({ rows: [{ weekIso: '2026-11-16', closedCount: 6 }] });

    const res = await getReleaseForecast({ projectIds: [10, 20], now: FIXED_NOW }, STAFF_VIEWER);

    expect(mocks.visibleProjectsAmong).toHaveBeenCalledWith(STAFF_VIEWER, [10, 20]);
    expect(res.availableReleases.map((r) => r.boardId)).toEqual([77, 78]);
    expect(res.remainingTasks).toBe(7);
    expect(res.boardId).toBeNull();
    expect(res.projectId).toBeNull();

    const [boardsSql, boardsParams] = mocks.query.mock.calls[0] as [string, unknown[]];
    const [remSql, remParams] = mocks.query.mock.calls[1] as [string, unknown[]];
    const [spanSql, spanParams] = mocks.query.mock.calls[2] as [string, unknown[]];
    const [weeklySql, weeklyParams] = mocks.query.mock.calls[3] as [string, unknown[]];

    expectParamsMatchPlaceholders(boardsSql, boardsParams);
    expectParamsMatchPlaceholders(remSql, remParams);
    expectParamsMatchPlaceholders(spanSql, spanParams);
    expectParamsMatchPlaceholders(weeklySql, weeklyParams);

    expect(boardsSql).toContain('AND b.project_id = ANY($2::bigint[])');
    expect(boardsParams).toEqual([1, [10, 20]]);
    expect(remSql).toContain('= ANY($2::bigint[])');
    expect(remParams).toEqual([1, [10, 20]]);
    expect(spanSql).toContain('= ANY($3::bigint[])');
    expect(spanParams[2]).toEqual([10, 20]);
    expect(weeklyParams[2]).toEqual([10, 20]);
  });

  it('getReleaseForecast отклоняет boardId вне projectIds с 404 и возвращает пустой прогноз для пустого projectIds', async () => {
    // Доска принадлежит проекту 99, которого нет в [10, 20]
    mocks.query
      .mockResolvedValueOnce({ rows: [] }) // boardsRes
      .mockResolvedValueOnce({ rows: [{ id: 88, name: 'Чужая доска', projectId: 99, endsOn: null }] });

    await expect(
      getReleaseForecast({ projectIds: [10, 20], boardId: 88, now: FIXED_NOW }, STAFF_VIEWER),
    ).rejects.toMatchObject({ status: 404 });

    // Пустой product scope без boardId — пустой ответ без запросов к БД
    mocks.query.mockReset();
    const empty = await getReleaseForecast({ projectIds: [], now: FIXED_NOW }, STAFF_VIEWER);
    expect(mocks.query).not.toHaveBeenCalled();
    expect(empty.availableReleases).toEqual([]);
    expect(empty.remainingTasks).toBe(0);

    // Пустой product scope с явным boardId — 404
    await expect(
      getReleaseForecast({ projectIds: [], boardId: 77, now: FIXED_NOW }, STAFF_VIEWER),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('безопасность: EFFECTIVE_TASK_PROJECT_SQL фильтрует по account_id и b.archived_at IS NULL, а openTasks[].projectId маскирует скрытые проекты в null', async () => {
    mocks.visibleProjectsAmong.mockResolvedValueOnce(new Set([10]));
    mocks.query
      .mockResolvedValueOnce({ rows: [makeUserRow({ userId: 10 })] })
      .mockResolvedValueOnce({
        rows: [
          makeOpenRow({ userId: 10, id: 601, title: 'Видимый проект', projectId: 10 }),
          makeOpenRow({ userId: 10, id: 602, title: 'Скрытый проект', projectId: 999 }),
          makeOpenRow({ userId: 10, id: 603, title: 'Без проекта', projectId: null }),
        ],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    const res = await getWorkloadForecast({ now: FIXED_NOW }, STAFF_VIEWER);

    const [openSql] = mocks.query.mock.calls[1] as [string, unknown[]];
    expect(openSql).toContain('l.account_id = r.account_id');
    expect(openSql).toContain('b.account_id = r.account_id');
    expect(openSql).toContain('b.archived_at IS NULL');

    expect(mocks.visibleProjectsAmong).toHaveBeenCalledWith(STAFF_VIEWER, [10, 999]);
    const tasks = res.humans[0]!.openTasks;
    expect(tasks.map((t) => ({ id: t.id, projectId: t.projectId }))).toEqual([
      { id: 601, projectId: 10 },
      { id: 602, projectId: null },
      { id: 603, projectId: null },
    ]);
  });
});
