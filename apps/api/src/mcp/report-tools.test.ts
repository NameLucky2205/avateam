// Unit-тесты MCP-инструментов отчётов, загрузки людей и обзора проекта (GitLab #455).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';
import type { PeopleLoad } from '../dev/people-load.js';

const mocks = vi.hoisted(() => ({
  assertProjectAccess: vi.fn(),
  readReportMain: vi.fn(),
  readPeopleLoad: vi.fn(),
  projectsOfProduct: vi.fn(),
  visibleProjectsAmong: vi.fn(),
  readOverview: vi.fn(),
  readCodePath: vi.fn(),
}));

vi.mock('../dev/project-access.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dev/project-access.js')>();
  return { ...actual, assertProjectAccess: mocks.assertProjectAccess };
});
vi.mock('../dev/report-main.js', () => ({ readReportMain: mocks.readReportMain }));
vi.mock('../dev/people-load.js', () => ({ readPeopleLoad: mocks.readPeopleLoad }));
vi.mock('../dev/products.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dev/products.js')>();
  return { ...actual, projectsOfProduct: mocks.projectsOfProduct };
});
vi.mock('../dev/visible-projects.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dev/visible-projects.js')>();
  return { ...actual, visibleProjectsAmong: mocks.visibleProjectsAmong };
});
vi.mock('../dev/overview.js', () => ({ readOverview: mocks.readOverview }));
vi.mock('../dev/code-path.js', () => ({ readCodePath: mocks.readCodePath }));

import { DEFAULT_KEY_TOOLS, keyToolCatalog } from './key-policy.js';
import { computePeopleLoadView } from './report-tools.js';
import { findTool, InvalidToolArgs, type McpTool } from './tools.js';

const VIEWER: Viewer = { userId: 7, role: 'admin', isStaff: true };

function tool(name: string): McpTool {
  const found = findTool(name);
  if (!found) throw new Error(`Инструмент ${name} не зарегистрирован`);
  return found;
}

const SAMPLE_PEOPLE_LOAD: PeopleLoad = {
  sprints: [
    {
      key: 'sprint:1',
      boardId: 10,
      name: 'Спринт 1',
      startsOn: '2026-12-07',
      endsOn: '2026-12-18',
      capacity: 20,
      projectId: 5,
      projectName: 'Core',
      product: { id: 5, title: 'Core' },
      teamIds: [1, 2],
      leadIds: [],
    },
    {
      key: 'sprint:2',
      boardId: 20,
      name: 'Спринт 2',
      startsOn: '2026-12-07',
      endsOn: '2026-12-18',
      capacity: 10,
      projectId: 9,
      projectName: 'Other',
      product: { id: 9, title: 'Other' },
      teamIds: [3],
      leadIds: [],
    },
  ],
  tasks: [
    {
      id: 101, key: 'CR-101', title: 'Фича A', sprintKey: 'sprint:1', estimate: 14,
      done: false, cancelled: false, active: true, columnName: 'В работе',
      assigneeIds: [1], blockedBy: [], canChange: true,
    },
    {
      id: 102, key: 'CR-102', title: 'Фича B', sprintKey: 'sprint:1', estimate: 4,
      done: false, cancelled: false, active: false, columnName: 'Готово к работе',
      assigneeIds: [2], blockedBy: [], canChange: true,
    },
    {
      id: 103, key: 'CR-103', title: 'Ничья задача', sprintKey: 'sprint:1', estimate: 3,
      done: false, cancelled: false, active: false, columnName: 'К выполнению',
      assigneeIds: [], blockedBy: [], canChange: true,
    },
    {
      id: 201, key: 'OT-201', title: 'Другой проект', sprintKey: 'sprint:2', estimate: 5,
      done: false, cancelled: false, active: false, columnName: 'В работе',
      assigneeIds: [3], blockedBy: [], canChange: true,
    },
  ],
  people: [
    {
      userId: 1, name: 'Анна', login: 'anna', kind: 'human',
      capacity: {
        mode: 'tasks', weeklyHours: 40, weeklyTasks: 5, dutyHoursPerWeek: 0,
        hoursAfterDuty: 40, dutyFactor: 1, vacationDaysInWeek: 0, vacationFactor: 1,
        onVacation: false, vacationFrom: null, vacationTo: null,
        effectiveWeeklyHours: 40, effectiveWeeklyTasks: 5,
      },
      canEditCapacity: true, roles: ['developer'], openCount: 2, inProgressCount: 1,
    },
    {
      userId: 2, name: 'Борис', login: 'boris', kind: 'human',
      capacity: {
        mode: 'tasks', weeklyHours: 40, weeklyTasks: 5, dutyHoursPerWeek: 0,
        hoursAfterDuty: 40, dutyFactor: 1, vacationDaysInWeek: 0, vacationFactor: 1,
        onVacation: false, vacationFrom: null, vacationTo: null,
        effectiveWeeklyHours: 40, effectiveWeeklyTasks: 5,
      },
      canEditCapacity: true, roles: ['developer'], openCount: 1, inProgressCount: 0,
    },
    {
      userId: 3, name: 'Виктор', login: 'viktor', kind: 'human',
      capacity: {
        mode: 'tasks', weeklyHours: 40, weeklyTasks: 5, dutyHoursPerWeek: 0,
        hoursAfterDuty: 40, dutyFactor: 1, vacationDaysInWeek: 0, vacationFactor: 1,
        onVacation: false, vacationFrom: null, vacationTo: null,
        effectiveWeeklyHours: 40, effectiveWeeklyTasks: 5,
      },
      canEditCapacity: true, roles: ['qa'], openCount: 1, inProgressCount: 0,
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.assertProjectAccess.mockResolvedValue(undefined);
  mocks.projectsOfProduct.mockResolvedValue([5]);
  mocks.visibleProjectsAmong.mockResolvedValue(new Set([5]));
});

describe('регистрация инструментов отчётов в key-policy (#455)', () => {
  it('все 3 инструмента — чтение, по умолчанию включены и входят в группу planning', () => {
    for (const name of ['dev_report_summary', 'dev_people_load', 'dev_project_overview']) {
      expect(DEFAULT_KEY_TOOLS).toContain(name);
      expect(keyToolCatalog().find((t) => t.name === name)).toMatchObject({
        group: 'planning', readOnly: true, byDefault: true,
      });
    }
  });
});

describe('MCP отчёты раздела «Разработка» (#455)', () => {
  it('dev_report_summary вызывает readReportMain с теми же параметрами, что экран «Отчёты»', async () => {
    const report = {
      mode: 'sprints',
      slice: 'code',
      discipline: 'backend',
      periods: [{ key: 's1', value: 18, returns: 1 }],
      speed: { unit: 'points', estimated: 'all', average: 18, averageOver: 1, previousAverage: 15, previousOver: 1, pace: 20 },
      returns: { goal: 2, total: 1, ids: [11], top: { id: 11, key: 'CR-11', count: 1 }, byReason: [] },
      path: { since: '2026-11-01', steps: [], bottleneck: 'review', cycle: { medianHours: 24, previousMedianHours: 30, count: 10 } },
      deliveries: { tracked: true, times: 4 },
      longest: [],
      release: null,
      releases: [],
    };
    mocks.readReportMain.mockResolvedValue(report);

    const res = await tool('dev_report_summary').handler({
      projectId: 5,
      periods: 8,
      releaseId: 12,
      slice: 'code',
      discipline: 'backend',
    }, VIEWER);

    expect(mocks.assertProjectAccess).toHaveBeenCalledWith(5, VIEWER);
    expect(mocks.readReportMain).toHaveBeenCalledWith(
      { projectId: 5, periods: 8, releaseId: 12, filter: { slice: 'code', discipline: 'backend' } },
      VIEWER,
    );
    expect(res).toEqual(report);

    // Ошибки валидации периодов и среза.
    await expect(tool('dev_report_summary').handler({ periods: 2 }, VIEWER)).rejects.toBeInstanceOf(InvalidToolArgs);
    await expect(tool('dev_report_summary').handler({ slice: 'bad' }, VIEWER)).rejects.toBeInstanceOf(InvalidToolArgs);

    // Невидимый проект → 404 до вызова readReportMain.
    mocks.readReportMain.mockClear();
    mocks.assertProjectAccess.mockRejectedValueOnce(Object.assign(new Error('Проект не найден'), { status: 404 }));
    await expect(tool('dev_report_summary').handler({ productId: 999 }, VIEWER)).rejects.toMatchObject({ status: 404 });
    expect(mocks.readReportMain).not.toHaveBeenCalled();
  });

  it('dev_people_load считает ёмкость, перегруз и запас 1:1 с экраном и фильтрует по продукту/проекту', async () => {
    mocks.readPeopleLoad.mockResolvedValue(SAMPLE_PEOPLE_LOAD);

    const view = await tool('dev_people_load').handler({ productId: 5 }, VIEWER) as ReturnType<typeof computePeopleLoadView>;
    expect(mocks.assertProjectAccess).toHaveBeenCalledWith(5, VIEWER);
    expect(mocks.projectsOfProduct).toHaveBeenCalledWith(5);
    expect(view.unit).toBe('points');
    expect(view.sprints.map((s) => s.key)).toEqual(['sprint:1']);
    expect(view.summary).toMatchObject({
      totalPeople: 2,
      overloadedCount: 1,
      freeCount: 1,
      unassignedCount: 1,
      totalSprints: 1,
    });
    // Ёмкость 20 делится поровну (10 и 10): Анна взяла 14 → перегруз 4; Борис взял 4 → запас 6.
    expect(view.overloaded).toEqual([
      { userId: 1, name: 'Анна', taken: 14, capacity: 10, overload: 4, sprintKeys: ['sprint:1'] },
    ]);
    expect(view.rows[0]).toMatchObject({ state: 'over', taken: 14, capacity: 10, free: -4, overload: 4 });
    expect(view.rows[1]).toMatchObject({ state: 'free', taken: 4, capacity: 10, free: 6, overload: 0 });
    expect(view.unassigned.map((t) => t.id)).toEqual([103]);

    // Переключение на подсчёт в задачах (inTasks: true).
    const tasksView = computePeopleLoadView(SAMPLE_PEOPLE_LOAD, { inTasks: true, projectIds: new Set([5]) });
    expect(tasksView.unit).toBe('tasks');
    expect(tasksView.rows.every((r) => r.capacity === 10)).toBe(true);
  });

  it('dev_project_overview возвращает данные readOverview вместе с этапами пути до прода из readCodePath', async () => {
    mocks.readOverview.mockResolvedValue({
      projectId: 5,
      team: { lead: { name: 'Лид', role: 'team_lead' }, leads: [], people: 4, agents: 1 },
      intake: { total: 3, stale: 1, staleBy: [], duty: null },
      backlog: { total: 12, ready: 5 },
      sprints: [],
      flow: null,
      velocity: null,
      attention: [{ id: 101, key: 'CR-101', title: 'Просрочена', reasons: ['overdue'] }],
      release: null,
      milestone: null,
      events: [{ kind: 'closed', at: '2026-12-15T10:00:00Z', by: null, task: { id: 100, key: 'CR-100', title: 'Готово' } }],
      decisions: [],
    });
    mocks.readCodePath.mockResolvedValue({
      projectId: 5,
      scheme: 'on',
      schemeProduct: null,
      repos: [{ id: 1, name: 'api', defaultBranch: 'main', url: 'https://git.local/api' }],
      stages: [
        { id: 1, name: 'Прод', kind: 'prod', tasksTotal: 2, waiting: { total: 1, items: [] }, targets: [] },
      ],
      stats: { deploysPerWeek: 3 },
    });

    const full = await tool('dev_project_overview').handler({ projectId: 5 }, VIEWER) as Record<string, unknown>;
    expect(mocks.readOverview).toHaveBeenCalledWith(5, VIEWER);
    expect(mocks.readCodePath).toHaveBeenCalledWith(5, VIEWER);
    expect(full.attention).toHaveLength(1);
    expect(full.events).toHaveLength(1);
    expect(full.codePath).toMatchObject({
      scheme: 'on',
      reposCount: 1,
      stages: [{ id: 1, name: 'Прод', kind: 'prod', tasksTotal: 2, waitingMrsTotal: 1 }],
    });

    mocks.readCodePath.mockClear();
    const withoutCode = await tool('dev_project_overview').handler({ projectId: 5, includeCodePath: false }, VIEWER) as Record<string, unknown>;
    expect(mocks.readCodePath).not.toHaveBeenCalled();
    expect(withoutCode.codePath).toBeUndefined();
  });
});
