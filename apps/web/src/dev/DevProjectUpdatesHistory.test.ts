// @vitest-environment happy-dom
// Тесты светофора здоровья проектов, панели апдейтов статуса и панели
// проектной истории + сравнения снимков «План тогда / План сейчас» (GitLab #160, #345).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type {
  ProjectAnalyticsDetail,
  ProjectAnalyticsRow,
  ProjectHealthSummaryItem,
  ProjectHistoryItem,
  ProjectSnapshotDiffResult,
  ProjectSnapshotItem,
  ProjectUpdatesListResult,
} from '../api';

const mocks = vi.hoisted(() => ({
  projectAnalytics: vi.fn(),
  projectDetail: vi.fn(),
  healthSummary: vi.fn(),
  listUpdates: vi.fn(),
  createUpdate: vi.fn(),
  listHistory: vi.fn(),
  listSnapshots: vi.fn(),
  createSnapshot: vi.fn(),
  diffSnapshots: vi.fn(),
}));

vi.mock('../api/kb', () => ({ kbApi: { recordWikiMentions: async () => [] } }));

vi.mock('../api', () => ({
  api: {
    boards: {
      projectAnalytics: mocks.projectAnalytics,
      projectDetail: mocks.projectDetail,
    },
    devProjectUpdates: {
      healthSummary: mocks.healthSummary,
      listUpdates: mocks.listUpdates,
      createUpdate: mocks.createUpdate,
      listHistory: mocks.listHistory,
      listSnapshots: mocks.listSnapshots,
      createSnapshot: mocks.createSnapshot,
      diffSnapshots: mocks.diffSnapshots,
    },
  },
}));

import DevProjects from './DevProjects.vue';
import DevProjectUpdatesPanel from './DevProjectUpdatesPanel.vue';
import DevProjectHistoryPanel from './DevProjectHistoryPanel.vue';
import { dayWithYear } from './dev-dates';
import { chooseOption } from './dev-select.test-helper';

const sampleRows: ProjectAnalyticsRow[] = [
  {
    projectId: 101,
    name: 'Ядро ERP',
    tasks: { total: 20, open: 8, closed: 12, overdue: 1, unsorted: 0 },
    people: { closed: 10, minutes: 480 },
    agents: { closed: 2, minutes: 60 },
    tokensIn: 12000,
    tokensOut: 4000,
    tokensCached: 0,
    activity: [2, 5, 4, 7],
  },
];

const sampleDetail: ProjectAnalyticsDetail = {
  projectId: 101,
  canCreateDocument: false,
  name: 'Ядро ERP',
  tasks: { total: 20, open: 8, closed: 12, overdue: 1, unsorted: 0 },
  weeks: [{ week: '2026-12-07', created: 4, closed: 5, minutes: 240, tokens: 8000 }],
  performers: [],
};

const sampleHealth: ProjectHealthSummaryItem[] = [
  {
    projectId: 101,
    health: 'at_risk',
    summary: 'Ждём согласования миграции',
    updatedAt: '2026-12-01T10:00:00.000Z',
    authorId: 7,
    authorName: 'Алексей Соколов',
    updateOverdue: true,
    dueShiftsCount: 2,
  },
];

const sampleUpdates: ProjectUpdatesListResult = {
  projectId: 101,
  latestHealth: 'at_risk',
  lastUpdatedAt: '2026-12-01T10:00:00.000Z',
  updateOverdue: true,
  cadenceDays: 7,
  items: [
    {
      id: 1,
      projectId: 101,
      authorId: 7,
      authorName: 'Алексей Соколов',
      health: 'at_risk',
      summary: 'Ждём согласования миграции',
      metrics: {
        totalTasks: 20,
        openTasks: 8,
        doneTasks: 12,
        overdueTasks: 1,
        milestonesTotal: 3,
        milestonesClosed: 1,
        activeBoards: 2,
        plannedStartAt: '2026-11-01T00:00:00.000Z',
        plannedDueAt: '2026-12-25T00:00:00.000Z',
      },
      createdAt: '2026-12-01T10:00:00.000Z',
    },
  ],
};

const sampleSnapshots: ProjectSnapshotItem[] = [
  {
    id: 12,
    projectId: 101,
    authorId: 7,
    authorName: 'Алексей Соколов',
    label: 'Снимок недели 2',
    plannedStartAt: '2026-11-01T00:00:00.000Z',
    plannedDueAt: '2027-01-08T00:00:00.000Z',
    ownerId: 9,
    ownerName: 'Мария Сидорова',
    milestones: [],
    milestonesCount: 1,
    taskCount: 22,
    doneCount: 14,
    createdAt: '2026-12-08T10:00:00.000Z',
  },
  {
    id: 10,
    projectId: 101,
    authorId: 7,
    authorName: 'Алексей Соколов',
    label: 'Базовый план',
    plannedStartAt: '2026-11-01T00:00:00.000Z',
    plannedDueAt: '2026-12-25T00:00:00.000Z',
    ownerId: 7,
    ownerName: 'Алексей Соколов',
    milestones: [],
    milestonesCount: 1,
    taskCount: 20,
    doneCount: 10,
    createdAt: '2026-11-15T10:00:00.000Z',
  },
];

const sampleDiff: ProjectSnapshotDiffResult = {
  projectId: 101,
  from: {
    id: 10,
    isLive: false,
    label: 'Базовый план',
    capturedAt: '2026-11-15T10:00:00.000Z',
    plannedStartAt: '2026-11-01T00:00:00.000Z',
    plannedDueAt: '2026-12-25T00:00:00.000Z',
    ownerId: 7,
    ownerName: 'Алексей Соколов',
    taskCount: 20,
    doneCount: 10,
    milestonesCount: 1,
  },
  to: {
    id: null,
    isLive: true,
    label: 'План сейчас',
    capturedAt: '2026-12-11T10:00:00.000Z',
    plannedStartAt: '2026-11-01T00:00:00.000Z',
    plannedDueAt: '2027-01-08T00:00:00.000Z',
    ownerId: 9,
    ownerName: 'Мария Сидорова',
    taskCount: 22,
    doneCount: 14,
    milestonesCount: 1,
  },
  diff: {
    deadline: {
      startBefore: '2026-11-01T00:00:00.000Z',
      startAfter: '2026-11-01T00:00:00.000Z',
      startDeltaDays: 0,
      startChanged: false,
      dueBefore: '2026-12-25T00:00:00.000Z',
      dueAfter: '2027-01-08T00:00:00.000Z',
      deltaDays: 14,
      changed: true,
    },
    owner: {
      ownerBefore: { id: 7, name: 'Алексей Соколов' },
      ownerAfter: { id: 9, name: 'Мария Сидорова' },
      changed: true,
    },
    milestones: {
      added: [],
      removed: [],
      shifted: [
        {
          boardId: 55,
          name: 'Релиз 1.0',
          kind: 'milestones',
          startsOnBefore: '2026-11-01',
          startsOnAfter: '2026-11-01',
          startsDeltaDays: 0,
          endsOnBefore: '2026-12-15',
          endsOnAfter: '2026-12-25',
          endsDeltaDays: 10,
          deltaDays: 10,
          closedBefore: false,
          closedAfter: false,
          totalTasksBefore: 8,
          totalTasksAfter: 9,
          doneTasksBefore: 4,
          doneTasksAfter: 6,
          doneDelta: 2,
        },
      ],
      progress: [],
    },
    scope: {
      tasksBefore: 20,
      tasksAfter: 22,
      tasksDelta: 2,
      doneBefore: 10,
      doneAfter: 14,
      doneDelta: 4,
      addedTasks: [
        { id: 901, title: 'Интеграция платежей', dueAt: null, statusKey: 'new', done: false },
        { id: 902, title: 'Аудит безопасности', dueAt: null, statusKey: 'new', done: false },
      ],
      removedTasks: [],
      shiftedTasks: [],
    },
  },
};

const sampleHistory: ProjectHistoryItem[] = [
  {
    id: 501,
    projectId: 101,
    actorId: 7,
    actorName: 'Алексей Соколов',
    kind: 'due_shift',
    summary: 'Срок проекта перенесён: 25.12.2026 → 08.01.2027 (+14 дн.)',
    payload: { before: '2026-12-25T00:00:00.000Z', after: '2027-01-08T00:00:00.000Z' },
    createdAt: '2026-12-10T12:00:00.000Z',
  },
];

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.projectAnalytics.mockResolvedValue(sampleRows);
  mocks.projectDetail.mockResolvedValue(sampleDetail);
  mocks.healthSummary.mockResolvedValue({ items: sampleHealth });
  mocks.listUpdates.mockResolvedValue(sampleUpdates);
  mocks.createUpdate.mockResolvedValue({
    update: { ...sampleUpdates.items[0]!, id: 2, health: 'on_track', summary: 'Риск снят' },
    snapshot: null,
  });
  mocks.listHistory.mockResolvedValue({ projectId: 101, items: sampleHistory });
  mocks.listSnapshots.mockResolvedValue({ projectId: 101, items: sampleSnapshots });
  mocks.createSnapshot.mockResolvedValue({
    ...sampleSnapshots[0]!,
    id: 15,
    label: 'Перед релизом',
  });
  mocks.diffSnapshots.mockResolvedValue(sampleDiff);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
});

describe('DevProjects + Updates & History Panels (#160, #345)', () => {
  it('показывает светофор здоровья, бейдж «Нужен апдейт» и переключает вкладки в списке проектов', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({ render: () => h(DevProjects) });
    app.mount(host);
    await flush();

    expect(host.querySelector('[data-test="project-row-health"]')?.textContent).toContain('Под риском');
    expect(host.querySelector('[data-test="project-row-overdue-update"]')?.textContent).toContain('Нужен апдейт');
    expect(host.querySelector('[data-test="project-row-shifts-badge"]')?.textContent).toContain('сдвигов 2');

    // Переключаемся на вкладку «Апдейты»
    host.querySelector<HTMLButtonElement>('[data-test="project-tab-updates"]')!.click();
    await flush();
    expect(host.querySelector('[data-test="dev-project-updates-panel"]')).not.toBeNull();

    // Переключаемся на вкладку «История и план»
    host.querySelector<HTMLButtonElement>('[data-test="project-tab-history"]')!.click();
    await flush();
    expect(host.querySelector('[data-test="dev-project-history-panel"]')).not.toBeNull();
  });

  it('публикует новый апдейт статуса с сохранением снимка плана и показывает авто-метрики (#160)', async () => {
    const updatedSpy = vi.fn();
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
      render: () => h(DevProjectUpdatesPanel, { projectId: 101, onUpdated: updatedSpy }),
    });
    app.mount(host);
    await flush();

    expect(host.querySelector('[data-test="project-update-overdue-banner"]')?.textContent).toContain(
      'Нужен еженедельный апдейт',
    );
    const metricsText = host.querySelector('[data-test="project-update-metrics"]')?.textContent ?? '';
    expect(metricsText).toContain('открыто 8');
    expect(metricsText).toContain('готово 12');
    expect(metricsText).toContain('просрочено 1');
    expect(metricsText).toContain('вехи 1/3');

    // Выбираем «В графике», вводим текст, ставим галочку «Сохранить снимок плана» и отправляем.
    host.querySelector<HTMLButtonElement>('[data-test="health-pill-on_track"]')!.click();
    await nextTick();

    const textarea = host.querySelector<HTMLTextAreaElement>('[data-test="project-update-summary"]')!;
    textarea.value = 'Риск снят, миграция выложена';
    textarea.dispatchEvent(new Event('input'));
    await nextTick();

    const snapCheck = host.querySelector<HTMLInputElement>('[data-test="project-update-create-snapshot"]')!;
    snapCheck.checked = true;
    snapCheck.dispatchEvent(new Event('change'));
    await nextTick();

    const form = host.querySelector<HTMLFormElement>('[data-test="project-update-form"]')!;
    form.dispatchEvent(new Event('submit'));
    await flush();

    expect(mocks.createUpdate).toHaveBeenCalledWith(101, {
      health: 'on_track',
      summary: 'Риск снят, миграция выложена',
      createSnapshot: true,
      snapshotLabel: undefined,
    });
    expect(updatedSpy).toHaveBeenCalledTimes(1);
  });

  it('отображает сравнение «План тогда / План сейчас», сохраняет снимок и фильтрует историю (#345)', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
      render: () => h(DevProjectHistoryPanel, { projectId: 101 }),
    });
    app.mount(host);
    await flush();

    // По умолчанию выбран базовый снимок (id=10) против живого «now».
    expect(mocks.diffSnapshots).toHaveBeenCalledWith(101, 10, 'now');
    expect(host.querySelector('[data-test="diff-deadline-delta"]')?.textContent).toContain('+14 дн.');
    expect(host.querySelector('[data-test="diff-owner-row"]')?.textContent).toContain('Алексей Соколов');
    expect(host.querySelector('[data-test="diff-owner-row"]')?.textContent).toContain('Мария Сидорова');
    expect(host.querySelector('[data-test="diff-added-tasks"]')?.textContent).toContain('Интеграция платежей');
    expect(host.querySelector('[data-test="diff-shifted-milestones"]')?.textContent).toContain('Релиз 1.0');
    expect(host.querySelector('[data-test="diff-shifted-milestones"]')?.textContent).toContain('+10 дн.');

    // Сравнение со вторым снимком (id=12).
    await chooseOption(
      'snapshot-to-select',
      `${sampleSnapshots[0]!.label} (${dayWithYear(sampleSnapshots[0]!.createdAt)})`,
    );
    await flush();
    expect(mocks.diffSnapshots).toHaveBeenLastCalledWith(101, 10, 12);

    // Сохранение нового снимка.
    const labelInput = host.querySelector<HTMLInputElement>('[data-test="snapshot-label-input"]')!;
    labelInput.value = 'Перед релизом';
    labelInput.dispatchEvent(new Event('input'));
    await nextTick();
    labelInput.closest('form')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(mocks.createSnapshot).toHaveBeenCalledWith(101, 'Перед релизом');

    // Фильтрация истории по сдвигам вех.
    host.querySelector<HTMLButtonElement>('[data-test="history-filter-milestones"]')!.click();
    await flush();
    expect(mocks.listHistory).toHaveBeenLastCalledWith(101, {
      kinds: ['milestone_shift'],
      limit: 100,
    });
  });
});
