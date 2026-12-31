// Модульные тесты фильтрации снимков плана по правам и учёта удалённых задач (#523, #663).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';
import type { ProjectPlanState } from './project-snapshots-diff.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
  assertProjectAccess: vi.fn(),
  readScopeForRecords: vi.fn(),
  recordReadScopeSql: vi.fn(),
  loadSnapshotState: vi.fn(),
  captureLiveProjectPlan: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: vi.fn(),
}));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../records.js', () => ({
  assertMayChangeTask: vi.fn(),
  recordReadScopeSql: mocks.recordReadScopeSql,
}));
vi.mock('./project-access.js', () => ({
  assertProjectAccess: mocks.assertProjectAccess,
  notHiddenSql: vi.fn(() => 'TRUE'),
  readScopeForRecords: mocks.readScopeForRecords,
  readScopeOf: vi.fn(),
}));
vi.mock('./project-plan-capture.js', () => ({
  captureLiveProjectPlan: mocks.captureLiveProjectPlan,
  insertSnapshotInTx: vi.fn(),
  loadSnapshotState: mocks.loadSnapshotState,
  normalizeCapturedMetrics: vi.fn(),
  normalizeSnapshotMilestones: vi.fn(() => []),
  toIsoOrNull: vi.fn(() => null),
}));

import { diffProjectPlans, filterPlanTasksByAllowedIds } from './project-snapshots-diff.js';
import { getProjectSnapshotDiff } from './project-updates.js';

const ownerViewer: Viewer = { userId: 1, role: 'owner', isStaff: true };
const memberViewer: Viewer = { userId: 2, role: 'member', isStaff: true };

function makePlan(over: Partial<ProjectPlanState> = {}): ProjectPlanState {
  const tasks = over.tasks ?? [];
  return {
    id: 10,
    isLive: false,
    label: 'Снимок',
    capturedAt: '2026-12-01T00:00:00.000Z',
    plannedStartAt: null,
    plannedDueAt: null,
    ownerId: 1,
    ownerName: 'Владелец',
    milestones: [],
    tasks,
    taskCount: over.taskCount ?? tasks.length,
    doneCount: over.doneCount ?? tasks.filter((t) => t.done).length,
    ...over,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.accountId.mockResolvedValue(1);
  mocks.assertProjectAccess.mockResolvedValue(undefined);
  mocks.readScopeForRecords.mockResolvedValue({ hiddenIds: [] });
  mocks.recordReadScopeSql.mockReturnValue('AND TRUE');
});

describe('filterPlanTasksByAllowedIds (#523)', () => {
  it('пересчитывает taskCount и doneCount по доступным задачам без мутации исходного плана', () => {
    const plan = makePlan({
      tasks: [
        { id: 1, title: 'Видимая открытая', dueAt: null, statusKey: 'open', done: false },
        { id: 2, title: 'Видимая закрытая', dueAt: null, statusKey: 'done', done: true },
        { id: 3, title: 'Скрытая закрытая', dueAt: null, statusKey: 'done', done: true },
      ],
      taskCount: 3,
      doneCount: 2,
    });

    const filtered = filterPlanTasksByAllowedIds(plan, new Set([1, 2]));
    expect(filtered.tasks.map((t) => t.id)).toEqual([1, 2]);
    expect(filtered.taskCount).toBe(2);
    expect(filtered.doneCount).toBe(1);
    // Исходный объект не мутирован.
    expect(plan.tasks).toHaveLength(3);
    expect(plan.taskCount).toBe(3);
    expect(plan.doneCount).toBe(2);
  });
});

describe('getProjectSnapshotDiff (#523)', () => {
  it('не отбрасывает мягко удалённые (deleted_at IS NOT NULL) доступные задачи — они попадают в removedTasks', async () => {
    const taskA = { id: 101, title: 'Задача A', dueAt: null, statusKey: 'open', done: false };
    const taskBDeleted = { id: 102, title: 'Удалённая задача B', dueAt: null, statusKey: 'done', done: true };

    mocks.loadSnapshotState.mockResolvedValueOnce(makePlan({
      id: 10,
      tasks: [taskA, taskBDeleted],
      taskCount: 2,
      doneCount: 1,
    }));
    // В живом плане удалённой задачи B уже нет.
    mocks.captureLiveProjectPlan.mockResolvedValueOnce({
      plan: makePlan({ id: null, isLive: true, label: 'План сейчас', tasks: [taskA], taskCount: 1, doneCount: 0 }),
    });
    // Запрос прав без фильтра deleted_at IS NULL возвращает обе доступные задачи.
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 101 }, { id: 102 }] });

    const res = await getProjectSnapshotDiff(7, { fromId: 10, toId: 'now' }, ownerViewer);

    const [sql] = mocks.query.mock.calls[0]!;
    expect(String(sql)).not.toContain('deleted_at IS NULL');
    expect(String(sql)).toContain('AND TRUE');

    expect(res.from.taskCount).toBe(2);
    expect(res.from.doneCount).toBe(1);
    expect(res.to.taskCount).toBe(1);
    expect(res.to.doneCount).toBe(0);
    expect(res.diff.scope.tasksBefore).toBe(2);
    expect(res.diff.scope.tasksAfter).toBe(1);
    expect(res.diff.scope.tasksDelta).toBe(-1);
    expect(res.diff.scope.removedTasks).toEqual([taskBDeleted]);
  });

  it('пересчитывает taskCount и doneCount после фильтрации по правам — скрытые задачи не утекают ни в списках, ни в счётчиках', async () => {
    const visibleOpen = { id: 201, title: 'Видимая 1', dueAt: null, statusKey: 'open', done: false };
    const hiddenDone = { id: 202, title: 'Секретная выполненная', dueAt: null, statusKey: 'done', done: true };
    const hiddenAdded = { id: 203, title: 'Секретная новая', dueAt: null, statusKey: 'open', done: false };
    const visibleAdded = { id: 204, title: 'Видимая новая', dueAt: null, statusKey: 'done', done: true };

    mocks.loadSnapshotState.mockResolvedValueOnce(makePlan({
      id: 10,
      tasks: [visibleOpen, hiddenDone],
      taskCount: 2,
      doneCount: 1,
    }));
    mocks.captureLiveProjectPlan.mockResolvedValueOnce({
      plan: makePlan({
        id: null,
        isLive: true,
        label: 'План сейчас',
        tasks: [visibleOpen, hiddenDone, hiddenAdded, visibleAdded],
        taskCount: 4,
        doneCount: 2,
      }),
    });
    // Ограниченный пользователь видит только задачи 201 и 204.
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 201 }, { id: 204 }] });

    const res = await getProjectSnapshotDiff(7, { fromId: 10, toId: 'now' }, memberViewer);

    expect(res.from.taskCount).toBe(1);
    expect(res.from.doneCount).toBe(0);
    expect(res.to.taskCount).toBe(2);
    expect(res.to.doneCount).toBe(1);
    expect(res.diff.scope.tasksBefore).toBe(1);
    expect(res.diff.scope.tasksAfter).toBe(2);
    expect(res.diff.scope.tasksDelta).toBe(1);
    expect(res.diff.scope.doneBefore).toBe(0);
    expect(res.diff.scope.doneAfter).toBe(1);
    expect(res.diff.scope.doneDelta).toBe(1);
    expect(res.diff.scope.addedTasks).toEqual([visibleAdded]);
    expect(res.diff.scope.removedTasks).toEqual([]);
    expect(JSON.stringify(res)).not.toContain('Секретная');
  });

  it('если зрителю не видна ни одна задача снимка, счётчики обнуляются', async () => {
    mocks.loadSnapshotState.mockResolvedValueOnce(makePlan({
      id: 10,
      tasks: [{ id: 301, title: 'Секрет', dueAt: null, statusKey: 'done', done: true }],
      taskCount: 1,
      doneCount: 1,
    }));
    mocks.captureLiveProjectPlan.mockResolvedValueOnce({
      plan: makePlan({ id: null, isLive: true, label: 'План сейчас', tasks: [], taskCount: 0, doneCount: 0 }),
    });
    mocks.query.mockResolvedValueOnce({ rows: [] });

    const res = await getProjectSnapshotDiff(7, { fromId: 10, toId: 'now' }, memberViewer);
    expect(res.from.taskCount).toBe(0);
    expect(res.from.doneCount).toBe(0);
    expect(res.diff.scope.tasksBefore).toBe(0);
    expect(res.diff.scope.tasksDelta).toBe(0);
    expect(res.diff.scope.removedTasks).toEqual([]);
  });
});

describe('diffProjectPlans: сдвиг дат спринта (#663)', () => {
  it('фиксирует startsDeltaDays при изменении только начала спринта', () => {
    const before = makePlan({
      milestones: [{
        boardId: 1, name: 'Спринт 1', kind: 'sprint',
        startsOn: '2027-01-10', endsOn: '2027-01-20', closedAt: null, totalTasks: 2, doneTasks: 0,
      }],
    });
    const after = makePlan({
      milestones: [{
        boardId: 1, name: 'Спринт 1', kind: 'sprint',
        startsOn: '2027-01-12', endsOn: '2027-01-20', closedAt: null, totalTasks: 2, doneTasks: 0,
      }],
    });
    const diff = diffProjectPlans(before, after);
    expect(diff.milestones.shifted).toHaveLength(1);
    expect(diff.milestones.shifted[0]).toMatchObject({
      startsOnBefore: '2027-01-10',
      startsOnAfter: '2027-01-12',
      startsDeltaDays: 2,
      endsOnBefore: '2027-01-20',
      endsOnAfter: '2027-01-20',
      endsDeltaDays: 0,
      deltaDays: 2,
    });
  });
});
