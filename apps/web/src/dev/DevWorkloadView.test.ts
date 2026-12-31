// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import { chooseOption, selectText } from './dev-select.test-helper';
import type {
  ReleaseForecastResponse,
  WhatIfResponse,
  WorkloadForecastResponse,
} from '../api/dev-forecast';

const mocks = vi.hoisted(() => ({
  workload: vi.fn(),
  releaseForecast: vi.fn(),
  whatIf: vi.fn(),
  reassign: vi.fn(),
  saveCapacity: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    devForecast: {
      workload: mocks.workload,
      releaseForecast: mocks.releaseForecast,
      whatIf: mocks.whatIf,
      reassign: mocks.reassign,
      saveCapacity: mocks.saveCapacity,
    },
  },
}));

vi.mock('./DevExportMenu.vue', () => ({
  default: {
    props: ['endpoint', 'params', 'cards', 'disabled'],
    setup: (props: { cards?: { id: number }[] }) => () => h('output', JSON.stringify({
      ...props, cards: props.cards?.map(c => c.id),
    })),
  },
}));

import DevWorkloadView from './DevWorkloadView.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

function sampleWorkload(): WorkloadForecastResponse {
  return {
    generatedAt: '2026-12-11T12:00:00.000Z',
    weekScale: [
      '2026-09-21', '2026-09-28', '2026-10-05', '2026-10-12',
      '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09',
      '2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07',
    ],
    minHistoryWeeks: 6,
    summary: {
      humanCount: 2,
      agentCount: 1,
      overloadedHumanCount: 1,
      humanOpenTasks: 11,
      agentOpenTasks: 4,
      humanWeeklyThroughput: 4.5,
      agentWeeklyThroughput: 12,
    },
    humans: [
      {
        userId: 10,
        login: 'ivan',
        name: 'Иван Перегрузов',
        actorKind: 'human',
        openCount: 10,
        inProgressCount: 3,
        weeklyThroughput: 2.5,
        weeklySeries: [2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3],
        closedLast12Weeks: 30,
        historyWeeks: 12,
        hasEnoughHistory: true,
        capacity: {
          mode: 'tasks',
          weeklyHours: 40,
          weeklyTasks: 8,
          vacationFrom: null,
          vacationTo: null,
          dutyHoursPerWeek: 8,
          hoursAfterDuty: 32,
          dutyFactor: 0.8,
          vacationDaysInWeek: 0,
          vacationFactor: 1,
          onVacation: false,
          effectiveWeeklyHours: 32,
          effectiveWeeklyTasks: 6.4,
        },
        workloadUnits: 10,
        capacityUnits: 6.4,
        loadPct: 156,
        overloaded: true,
        p50Weeks: 4,
        p85Weeks: 4.5,
        p50Date: '2027-01-08',
        p85Date: '2027-01-13',
        canEditCapacity: true,
        openTasks: [
          {
            id: 501,
            key: 'AVA-501',
            seq: 501,
            title: 'Починить расчёт R5',
            statusKey: 'in_progress',
            statusName: 'В работе',
            inProgress: true,
            priority: 1,
            estimate: null,
            dueAt: '2026-12-20T10:00:00.000Z',
            projectId: 1,
          },
        ],
      },
      {
        userId: 20,
        login: 'pavel',
        name: 'Павел Новичков',
        actorKind: 'human',
        openCount: 1,
        inProgressCount: 0,
        weeklyThroughput: 0.5,
        weeklySeries: [0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 2, 2],
        closedLast12Weeks: 6,
        historyWeeks: 3,
        hasEnoughHistory: false,
        capacity: {
          mode: 'tasks',
          weeklyHours: 40,
          weeklyTasks: 8,
          vacationFrom: null,
          vacationTo: null,
          dutyHoursPerWeek: 0,
          hoursAfterDuty: 40,
          dutyFactor: 1,
          vacationDaysInWeek: 0,
          vacationFactor: 1,
          onVacation: false,
          effectiveWeeklyHours: 40,
          effectiveWeeklyTasks: 8,
        },
        workloadUnits: 1,
        capacityUnits: 8,
        loadPct: 13,
        overloaded: false,
        p50Weeks: null,
        p85Weeks: null,
        p50Date: null,
        p85Date: null,
        canEditCapacity: true,
        openTasks: [],
      },
    ],
    agents: [
      {
        userId: 99,
        login: 'claude-dev',
        name: 'Агент Разработчик',
        actorKind: 'agent',
        openCount: 4,
        inProgressCount: 2,
        weeklyThroughput: 12,
        weeklySeries: [12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12],
        closedLast12Weeks: 144,
        historyWeeks: 12,
        hasEnoughHistory: true,
        capacity: {
          mode: 'tasks',
          weeklyHours: 168,
          weeklyTasks: 50,
          vacationFrom: null,
          vacationTo: null,
          dutyHoursPerWeek: 0,
          hoursAfterDuty: 168,
          dutyFactor: 1,
          vacationDaysInWeek: 0,
          vacationFactor: 1,
          onVacation: false,
          effectiveWeeklyHours: 168,
          effectiveWeeklyTasks: 50,
        },
        workloadUnits: 4,
        capacityUnits: 50,
        loadPct: 8,
        overloaded: false,
        p50Weeks: 0.33,
        p85Weeks: 0.33,
        p50Date: '2026-12-15',
        p85Date: '2026-12-15',
        canEditCapacity: true,
        openTasks: [],
      },
    ],
  };
}

function sampleReleaseForecast(): ReleaseForecastResponse {
  return {
    boardId: 77,
    releaseName: 'Релиз %29',
    projectId: 1,
    targetDate: '2027-01-15',
    remainingTasks: 11,
    hasEnoughHistory: true,
    historyWeeks: 12,
    teamWeeklyThroughput: 4.5,
    teamWeeklySeries: [4, 5, 4, 5, 4, 5, 4, 5, 4, 5, 4, 5],
    p50Weeks: 2.4,
    p85Weeks: 2.75,
    p50Date: '2026-12-29',
    p85Date: '2026-12-31',
    chanceByTargetPct: 94,
    histogram: [
      { weekOffset: 2, weekEndingDate: '2026-12-25', probabilityPct: 35, cumulativePct: 35 },
      { weekOffset: 3, weekEndingDate: '2027-01-01', probabilityPct: 65, cumulativePct: 100 },
    ],
    availableReleases: [
      {
        boardId: 77,
        name: 'Релиз %29',
        kind: 'milestones',
        projectId: 1,
        projectName: 'AVATEAM',
        endsOn: '2027-01-15',
        openCount: 11,
      },
    ],
  };
}

function sampleWhatIf(): WhatIfResponse {
  return {
    additionalTasks: 1,
    targetUserId: null,
    recommendedAssignee: {
      userId: 20,
      login: 'pavel',
      name: 'Павел Новичков',
      onVacation: false,
      hasEnoughHistory: false,
      currentOpenCount: 1,
      newOpenCount: 2,
      currentLoadPct: 13,
      newLoadPct: 25,
      overloadedAfter: false,
      baseP50Date: null,
      newP50Date: null,
      deltaP50Days: null,
      baseP85Date: null,
      newP85Date: null,
      deltaP85Days: null,
    },
    impacts: [
      {
        userId: 10,
        login: 'ivan',
        name: 'Иван Перегрузов',
        onVacation: false,
        hasEnoughHistory: true,
        currentOpenCount: 10,
        newOpenCount: 11,
        currentLoadPct: 156,
        newLoadPct: 172,
        overloadedAfter: true,
        baseP50Date: '2027-01-08',
        newP50Date: '2027-01-11',
        deltaP50Days: 3,
        baseP85Date: '2027-01-13',
        newP85Date: '2027-01-15',
        deltaP85Days: 2,
      },
    ],
  };
}

function mountWorkload(onOpenRecord = vi.fn()): void {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(DevWorkloadView, { onOpenRecord }),
  });
  app.mount(host);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.workload.mockResolvedValue(sampleWorkload());
  mocks.releaseForecast.mockResolvedValue(sampleReleaseForecast());
  mocks.whatIf.mockResolvedValue(sampleWhatIf());
  mocks.reassign.mockResolvedValue({ ok: true, recordId: 501, fromUserId: 10, toUserId: 20, assigneeIds: [20] });
  mocks.saveCapacity.mockResolvedValue({});
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
});

describe('DevWorkloadView.vue (GitLab #343, #344)', () => {
  it('предупреждает о неполном списке задач только в выбранной категории исполнителей', async () => {
    const workload = sampleWorkload();
    const person = workload.humans[0]!;
    const task = person.openTasks[0]!;
    person.openCount = 51;
    person.openTasks = Array.from({ length: 50 }, (_, i) => ({ ...task, id: task.id + i }));
    workload.humans[1]!.openCount = 0;
    workload.agents[0]!.openCount = 1;
    workload.agents[0]!.openTasks = [{ ...task, id: 901 }];
    mocks.workload.mockResolvedValueOnce(workload);
    mountWorkload();
    await flush();
    const settings = () => JSON.parse(host!.querySelector('output')!.textContent!);
    expect(settings().disabled).toBe(true);
    expect(host!.querySelector('[data-test="workload-export-warning"]')?.textContent).toContain('50 из 51');
    host!.querySelector<HTMLButtonElement>('[data-test="actor-toggle-agents"]')!.click();
    await flush();
    expect(settings()).toMatchObject({ cards: [901], disabled: false });
    expect(host!.querySelector('[data-test="workload-export-warning"]')).toBeNull();
  });

  it('отображает людей отдельно от ИИ-агентов, красную подсветку перегруза, плашку < 6 нед., гистограмму релиза и «Что если»', async () => {
    mountWorkload();
    await flush();

    const exports = [...host!.querySelectorAll('output')].map(el => JSON.parse(el.textContent!));
    expect(exports[0]).toMatchObject({ endpoint: '/api/dev/export/tasks', cards: [501] });
    expect(exports[1]).toMatchObject({ endpoint: '/api/dev/export/board/77', disabled: false });

    // По умолчанию активна вкладка «Люди»: виден Иван и Павел, ИИ-агент скрыт
    expect(host!.querySelector('[data-test="workload-row-10"]')?.textContent).toContain('Иван Перегрузов');
    expect(host!.querySelector('[data-test="workload-row-10"] [data-test="overload-badge"]')?.textContent).toContain('Перегруз');
    expect(host!.querySelector('[data-test="workload-row-10"] [data-test="duty-badge"]')?.textContent).toContain('Дежурство 8 ч/нед.');
    expect(host!.querySelector('[data-test="workload-row-20"] [data-test="insufficient-history-badge"]')?.textContent).toContain('< 6 нед.');
    expect(host!.querySelector('[data-test="workload-row-99"]')).toBeNull();

    // Блок «Прогноз релиза» и гистограмма
    expect(host!.querySelector('[data-test="release-chance-pct"]')?.textContent).toContain('Шанс успеть к сроку: 94%');
    expect(host!.querySelector('[data-test="release-histogram"]')?.textContent).toContain('65%');

    // Блок «Что если»: подсказка «Свободнее всех»
    expect(host!.querySelector('[data-test="what-if-recommended"]')?.textContent).toContain('Свободнее всех: Павел Новичков');

    // Переключаемся на «ИИ-агенты»: виден агент, люди скрыты
    host!.querySelector<HTMLButtonElement>('[data-test="actor-toggle-agents"]')!.click();
    await flush();
    expect(host!.querySelector('[data-test="workload-row-99"]')?.textContent).toContain('Агент Разработчик');
    expect(host!.querySelector('[data-test="workload-row-10"]')).toBeNull();
    expect(JSON.parse(host!.querySelector('output')!.textContent!).cards).toEqual([]);
  });

  it('не выгружает прежнюю доску при переключении прогноза', async () => {
    const forecast = sampleReleaseForecast();
    forecast.availableReleases.push({ ...forecast.availableReleases[0]!, boardId: 99, name: 'Следующий' });
    mocks.releaseForecast.mockResolvedValueOnce(forecast).mockResolvedValueOnce({ ...forecast, boardId: 99 });
    mountWorkload();
    await flush();
    await chooseOption('release-forecast-select', 'AVATEAM · Следующий (осталось: 11)');
    await flush();
    const settings = JSON.parse(host!.querySelector('[data-test="release-forecast-block"] output')!.textContent!);
    expect(settings).toMatchObject({ endpoint: '/api/dev/export/board/99', disabled: false });
  });

  it('раскрывает задачи перегруженного сотрудника и переназначает задачу в 1 клик', async () => {
    const onOpen = vi.fn();
    mountWorkload(onOpen);
    await flush();

    host!.querySelector<HTMLButtonElement>('[data-test="toggle-tasks-10"]')!.click();
    await flush();

    const taskRow = host!.querySelector('[data-test="open-task-501"]');
    expect(taskRow).not.toBeNull();
    expect(taskRow!.textContent).toContain('Починить расчёт R5');

    // По умолчанию выбран самый свободный коллега (userId = 20)
    expect(selectText('reassign-select-501')).toContain('Павел Новичков');

    host!.querySelector<HTMLButtonElement>('[data-test="reassign-btn-501"]')!.click();
    await flush();

    expect(mocks.reassign).toHaveBeenCalledWith({ recordId: 501, fromUserId: 10, toUserId: 20 });
    expect(host!.querySelector('[data-test="reassign-success-banner"]')?.textContent).toContain('переназначена');
  });

  it('после смены проекта запрашивает прогноз без доски прежнего проекта', async () => {
    const projectId = ref(1);
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ render: () => h(DevWorkloadView, { projectId: projectId.value }) });
    app.mount(host);
    await flush();
    projectId.value = 2;
    await flush();
    expect(mocks.releaseForecast).toHaveBeenLastCalledWith({ projectId: 2, boardId: undefined });
  });

  it('показывает настройку ёмкости только для разрешённых сервером сотрудников', async () => {
    const workload = sampleWorkload();
    workload.humans[0]!.canEditCapacity = false;
    mocks.workload.mockResolvedValue(workload);
    mountWorkload();
    await flush();
    expect(host!.querySelector('[data-test="edit-capacity-10"]')).toBeNull();
    expect(host!.querySelector('[data-test="edit-capacity-20"]')).not.toBeNull();
  });

  it('открывает модальное окно ёмкости, сохраняет режим, дежурства и даты отпуска', async () => {
    mountWorkload();
    await flush();

    host!.querySelector<HTMLButtonElement>('[data-test="edit-capacity-10"]')!.click();
    await flush();

    // Модальное окно использует общий Dialog (портал в document.body с focus-trap)
    const modal = document.querySelector('[data-test="capacity-modal"]');
    expect(modal).not.toBeNull();

    const tasksInput = modal!.querySelector<HTMLInputElement>('[data-test="capacity-weekly-tasks"]')!;
    tasksInput.value = '10';
    tasksInput.dispatchEvent(new Event('input'));

    const vacFrom = modal!.querySelector<HTMLInputElement>('[data-test="capacity-vacation-from"]')!;
    vacFrom.value = '2026-12-21';
    vacFrom.dispatchEvent(new Event('input'));

    const vacTo = modal!.querySelector<HTMLInputElement>('[data-test="capacity-vacation-to"]')!;
    vacTo.value = '2026-12-25';
    vacTo.dispatchEvent(new Event('input'));

    await flush();
    modal!.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush();

    expect(mocks.saveCapacity).toHaveBeenCalledWith(10, {
      mode: 'tasks',
      weeklyTasks: 10,
      weeklyHours: 40,
      dutyHoursPerWeek: 8,
      vacationFrom: '2026-12-21',
      vacationTo: '2026-12-25',
    });
  });

  it('при одном проекте в projectIds передаёт его projectId на сервер', async () => {
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(DevWorkloadView, { projectIds: new Set([1]) }),
    });
    app.mount(host);
    await flush();
    expect(mocks.workload).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: 1 }));
    expect(mocks.releaseForecast).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: 1 }));
  });

  it('при многопроектном product scope (projectIds) передаёт projectIds на сервер в workload, releaseForecast и DevWhatIf (#675-#678)', async () => {
    const productIds = new Set([1, 2]);
    const scopedWorkload = sampleWorkload();
    // #675/#676: сервер вернул 51 задачу по продукту (50 в preview) и задачу, привязанную через доску
    scopedWorkload.humans[0]!.openCount = 51;
    scopedWorkload.humans[0]!.openTasks = Array.from({ length: 50 }, (_, i) => ({
      ...scopedWorkload.humans[0]!.openTasks[0]!,
      id: 600 + i,
      projectId: i === 0 ? null : 1,
    }));
    // #678: скорость и прогноз рассчитаны сервером по продукту
    scopedWorkload.humans[0]!.weeklyThroughput = 1.5;
    scopedWorkload.humans[0]!.p50Date = '2027-02-01';
    scopedWorkload.humans[0]!.p85Date = '2027-02-15';
    scopedWorkload.summary.humanOpenTasks = 52;
    scopedWorkload.summary.humanWeeklyThroughput = 2;
    mocks.workload.mockResolvedValueOnce(scopedWorkload);

    const forecast = sampleReleaseForecast();
    forecast.boardId = null;
    forecast.projectId = null;
    mocks.releaseForecast.mockResolvedValueOnce(forecast);

    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(DevWorkloadView, { projectIds: productIds }),
    });
    app.mount(host);
    await flush();

    // Все три запроса получают набор проектов продукта, а не account-wide
    expect(mocks.workload).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: undefined, projectIds: productIds }),
    );
    expect(mocks.releaseForecast).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: undefined, projectIds: productIds }),
    );
    // #677: DevWhatIf получает те же projectIds, что и таблица загрузки
    expect(mocks.whatIf).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: undefined, projectIds: productIds }),
    );

    // #676: серверные openCount = 51 и предупреждение о неполной выгрузке не теряются
    expect(host!.querySelector('[data-test="humans-summary"]')?.textContent).toContain('Открыто на людях: 52');
    expect(host!.querySelector('[data-test="humans-summary"]')?.textContent).toContain('2 зад./нед.');
    expect(host!.querySelector('[data-test="workload-export-warning"]')?.textContent).toContain('50 из 51');

    // Выбор доски релиза в многопроектном продукте сохраняет projectIds в запросе
    await chooseOption('release-forecast-select', 'AVATEAM · Релиз %29 (осталось: 11)');
    await flush();
    expect(mocks.releaseForecast).toHaveBeenLastCalledWith(
      expect.objectContaining({ boardId: 77, projectId: undefined, projectIds: productIds }),
    );
  });

  it('при переключении между «все проекты» и пустым продуктом (Set()) перечитывает загрузку и «Что если» с пустым projectIds', async () => {
    const projectIds = ref<ReadonlySet<number> | null>(null);
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(DevWorkloadView, { projectIds: projectIds.value }),
    });
    app.mount(host);
    await flush();

    expect(mocks.workload).toHaveBeenCalledTimes(1);
    expect(mocks.whatIf).toHaveBeenCalledTimes(1);

    const emptySet = new Set<number>();
    projectIds.value = emptySet;
    await flush();

    expect(mocks.workload).toHaveBeenCalledTimes(2);
    expect(mocks.workload).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: undefined, projectIds: emptySet }),
    );
    expect(mocks.whatIf).toHaveBeenCalledTimes(2);
    expect(mocks.whatIf).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: undefined, projectIds: emptySet }),
    );
  });
});
