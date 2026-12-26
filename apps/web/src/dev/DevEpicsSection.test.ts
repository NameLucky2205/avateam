// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { Board } from '../api';
import type { DevEpicItem } from '../api/dev-epics';
import type { ReleaseCard } from '../api/dev-product-releases';
import DevEpicsSection from './DevEpicsSection.vue';
import DevReleaseCard from './DevReleaseCard.vue';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  launch: vi.fn(),
  linkTasks: vi.fn(),
  unlinkTask: vi.fn(),
  carryOver: vi.fn(),
  releaseList: vi.fn(),
  ofBoard: vi.fn(),
  tasksOf: vi.fn(),
  securitySummary: vi.fn(),
  users: vi.fn(),
  search: vi.fn(),
  confirmAction: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    devEpics: {
      list: mocks.list,
      create: mocks.create,
      update: mocks.update,
      remove: mocks.remove,
      launch: mocks.launch,
      linkTasks: mocks.linkTasks,
      unlinkTask: mocks.unlinkTask,
      carryOver: mocks.carryOver,
    },
    devProductReleases: {
      list: mocks.releaseList,
      ofBoard: mocks.ofBoard,
      tasksOf: mocks.tasksOf,
    },
    devSecurity: {
      summary: mocks.securitySummary,
    },
    users: mocks.users,
    search: mocks.search,
  },
}));

vi.mock('@/lib/action-help', () => ({ confirmAction: mocks.confirmAction }));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

let host: HTMLDivElement;
let app: App | null = null;
const flush = async () => {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

function makeEpic(over: Partial<DevEpicItem> = {}): DevEpicItem {
  return {
    id: 10,
    releaseId: 100,
    releaseName: 'Релиз 2.0',
    releaseVersion: '2.0',
    projectId: 1,
    title: 'Единый биллинг',
    outcomeDescription: 'Счета выставляются автоматически',
    ownerId: 5,
    ownerName: 'Антон',
    status: 'draft',
    createdBy: 5,
    createdByName: 'Антон',
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
    doneCount: 1,
    totalCount: 2,
    percent: 50,
    projects: [
      { projectId: 1, projectName: 'Портал', total: 1, done: 1 },
      { projectId: 2, projectName: 'Мобильное', total: 1, done: 0 },
    ],
    tasks: [
      {
        id: 501, key: 'ERP-501', title: 'API счетов', projectId: 1, projectName: 'Портал',
        statusKey: 'done', statusName: 'Выполнена', closed: true, sprintName: 'Спринт 12', assigneeName: 'Иван',
      },
      {
        id: 502, key: 'MOB-502', title: 'Экран оплаты', projectId: 2, projectName: 'Мобильное',
        statusKey: 'in_progress', statusName: 'В работе', closed: false, sprintName: 'Спринт 4', assigneeName: 'Ольга',
      },
    ],
    ...over,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.users.mockResolvedValue([{ id: 5, name: 'Антон', login: 'anton', status: 'active', kind: 'person' }]);
  mocks.releaseList.mockResolvedValue({
    product: { id: 1, title: 'Портал' },
    items: [
      { id: 100, boardId: 10, name: 'Релиз 2.0', version: '2.0', closedAt: null },
      { id: 101, boardId: 11, name: 'Релиз 2.1', version: '2.1', closedAt: null },
    ],
    creatable: [],
  });
  mocks.confirmAction.mockResolvedValue(true);
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  document.body.innerHTML = '';
});

describe('DevEpicsSection (#414) + индикатор уязвимостей в DevReleaseCard (#450)', () => {
  it('показывает эпик с прогрессом, проектами, раскрывает задачи, запускает и переносит в следующий релиз (0 native select)', async () => {
    const epic = makeEpic();
    mocks.list.mockResolvedValue({ items: [epic], canManage: true });
    mocks.launch.mockResolvedValue(makeEpic({ status: 'active' }));
    mocks.carryOver.mockResolvedValue({
      epic: makeEpic({ releaseId: 101 }),
      fromReleaseId: 100,
      targetReleaseId: 101,
      movedTaskIds: [502],
      keptClosedTaskIds: [501],
    });

    const opened: number[] = [];
    const changed = vi.fn();
    app = createApp({
      render: () => h(DevEpicsSection, {
        releaseId: 100,
        productId: 1,
        canEdit: true,
        onOpenRecord: (id: number) => opened.push(id),
        onChanged: changed,
      }),
    });
    app.mount(host);
    await flush();

    expect(host.querySelector('[data-test="epic-progress-10"]')?.textContent?.trim()).toBe('1/2 (50%)');
    expect(host.textContent).toContain('Портал · 1/1');
    expect(host.textContent).toContain('Мобильное · 0/1');
    expect(document.querySelectorAll('select')).toHaveLength(0);

    // Раскрыть задачи эпика и открыть задачу.
    host.querySelector<HTMLButtonElement>('[data-test="epic-toggle-10"]')!.click();
    await flush();
    expect(host.querySelector('[data-test="epic-tasks-10"]')?.textContent).toContain('Спринт 12');
    host.querySelector<HTMLButtonElement>('[data-test="epic-task-open-502"]')!.click();
    expect(opened).toEqual([502]);

    // Запустить эпик.
    host.querySelector<HTMLButtonElement>('[data-test="epic-launch-10"]')!.click();
    await flush();
    expect(mocks.launch).toHaveBeenCalledExactlyOnceWith(10);

    // Открыть перенос в следующий релиз — ни одного native <select>.
    host.querySelector<HTMLButtonElement>('[data-test="epic-carry-10"]')!.click();
    await flush();
    expect(document.querySelectorAll('select')).toHaveLength(0);
    document.querySelector<HTMLButtonElement>('[data-test="epic-carry-submit"]')!.click();
    await flush();
    expect(mocks.carryOver).toHaveBeenCalledExactlyOnceWith(10, 101);
    expect(mocks.toastSuccess).toHaveBeenCalledWith(expect.stringContaining('закрытые остались в текущем релизе: 1'));
  });

  it('создаёт эпик через диалог и привязывает задачи из состава релиза', async () => {
    mocks.list.mockResolvedValue({ items: [makeEpic({ tasks: [], totalCount: 0, doneCount: 0, percent: 0 })], canManage: true });
    mocks.create.mockResolvedValue(makeEpic({ id: 20, title: 'Новый эпик' }));
    mocks.linkTasks.mockResolvedValue(makeEpic());

    app = createApp({
      render: () => h(DevEpicsSection, {
        releaseId: 100,
        productId: 1,
        canEdit: true,
        releaseTasks: [{
          id: 505, key: 'ERP-505', title: 'Задача из релиза', projectName: 'Портал',
          statusKey: 'new', statusName: 'Новая', closed: false, closedAt: null, assignee: null,
          sprintName: null, labels: [], severity: null, component: null, estimate: null,
          plannedEstimate: null, returns: 0, planned: true, carriedFrom: null, foundIn: null,
          addedAt: null, addedBy: null, reason: null, code: null,
        }],
      }),
    });
    app.mount(host);
    await flush();

    // Создать эпик.
    host.querySelector<HTMLButtonElement>('[data-test="epic-create-btn"]')!.click();
    await flush();
    expect(document.querySelectorAll('select')).toHaveLength(0);

    const titleInput = document.querySelector<HTMLInputElement>('[data-test="epic-title-input"]')!;
    titleInput.value = 'Миграция поиска';
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    const outcomeInput = document.querySelector<HTMLTextAreaElement>('[data-test="epic-outcome-input"]')!;
    outcomeInput.value = 'Поиск отвечает за < 150 мс';
    outcomeInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    document.querySelector<HTMLButtonElement>('[data-test="epic-submit-btn"]')!.click();
    await flush();
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      releaseId: 100,
      title: 'Миграция поиска',
      outcomeDescription: 'Поиск отвечает за < 150 мс',
    }));

    // Привязать задачу из текущего релиза.
    host.querySelector<HTMLButtonElement>('[data-test="epic-bind-10"]')!.click();
    await flush();
    document.querySelector<HTMLButtonElement>('[data-test="epic-bind-release-task-505"]')!.click();
    await flush();
    expect(mocks.linkTasks).toHaveBeenCalledExactlyOnceWith(10, [505]);
  });

  it('DevReleaseCard показывает бейдж и баннер уязвимостей при count > 0 и скрывает при 0 (#450)', async () => {
    const releaseCard: ReleaseCard = {
      id: 100, boardId: 10, name: 'Релиз 2.0', version: '2.0', endsOn: '2026-12-30', closedAt: null,
      productId: 1, productName: 'Портал', total: 2, closed: 1, percent: 50, projects: [],
      state: 'active', why: 'Цель', audience: 'Все', success: 'Метрика',
      owner: { id: 5, name: 'Антон', active: true }, startedAt: '2026-12-01T09:00:00Z',
      releasedAt: null, missing: [], changes: null, forecast: null, canRun: true,
    };
    const board = {
      id: 10, projectId: 1, projectName: 'Портал', name: 'Релиз 2.0', kind: 'milestones',
      closedAt: null, endsOn: '2026-12-30', goal: null, columns: [], release: { id: 100, version: '2.0' },
      projectIsProduct: true, canManage: true,
    } as unknown as Board;

    mocks.ofBoard.mockResolvedValue({ release: releaseCard });
    mocks.tasksOf.mockResolvedValue({ tasks: [], gone: [] });
    mocks.list.mockResolvedValue({ items: [], canManage: true });
    mocks.securitySummary.mockResolvedValue({
      totalOpen: 2,
      criticalCount: 1,
      highCount: 1,
      items: [{
        id: 901, key: 'ERP-901', title: '[P0] express: CVE-2026-0001', advisoryId: 'CVE-2026-0001',
        packageName: 'express', ecosystem: 'npm', severity: 'P0', fixedVersion: '5.1.0',
        advisoryUrl: null, projectId: 1, projectName: 'Портал', statusName: 'Новая',
        createdAt: '2026-12-15T10:00:00Z',
      }],
    });

    app = createApp({ render: () => h(DevReleaseCard, { board, cards: [] }) });
    app.mount(host);
    await flush();

    expect(host.querySelector('[data-test="release-security-badge"]')?.textContent).toContain('Уязвимости: 2');
    expect(host.querySelector('[data-test="release-security-banner"]')?.textContent).toContain('P0 критических: 1');

    // При totalOpen = 0 никакого шума нет.
    app.unmount();
    mocks.securitySummary.mockResolvedValue({ totalOpen: 0, criticalCount: 0, highCount: 0, items: [] });
    app = createApp({ render: () => h(DevReleaseCard, { board, cards: [] }) });
    app.mount(host);
    await flush();

    expect(host.querySelector('[data-test="release-security-badge"]')).toBeNull();
    expect(host.querySelector('[data-test="release-security-banner"]')).toBeNull();
  });

  it('DevReleaseCard группирует задачи по эпикам и выводит блок «Без эпика»', async () => {
    const releaseCard: ReleaseCard = {
      id: 100, boardId: 10, name: 'Релиз 2.0', version: '2.0', endsOn: '2026-12-30', closedAt: null,
      productId: 1, productName: 'Портал', total: 2, closed: 1, percent: 50, projects: [],
      state: 'active', why: 'Цель', audience: 'Все', success: 'Метрика',
      owner: { id: 5, name: 'Антон', active: true }, startedAt: '2026-12-01T09:00:00Z',
      releasedAt: null, missing: [], changes: null, forecast: null, canRun: true,
    };
    const board = {
      id: 10, projectId: 1, projectName: 'Портал', name: 'Релиз 2.0', kind: 'milestones',
      closedAt: null, endsOn: '2026-12-30', goal: null, columns: [], release: { id: 100, version: '2.0' },
      projectIsProduct: true, canManage: true,
    } as unknown as Board;

    mocks.ofBoard.mockResolvedValue({ release: releaseCard });
    mocks.list.mockResolvedValue({ items: [makeEpic()], canManage: true });
    mocks.securitySummary.mockResolvedValue({ totalOpen: 0, criticalCount: 0, highCount: 0, items: [] });
    mocks.tasksOf.mockResolvedValue({
      tasks: [
        {
          id: 501, key: 'ERP-501', title: 'API счетов', projectName: 'Портал',
          statusKey: 'done', statusName: 'Выполнена', closed: true, closedAt: null, assignee: null,
          sprintName: 'Спринт 12', labels: [], severity: null, component: null, estimate: null,
          plannedEstimate: null, returns: 0, planned: true, carriedFrom: null, foundIn: null,
          addedAt: null, addedBy: null, reason: null, code: null,
        },
        {
          id: 599, key: 'ERP-599', title: 'Отдельная задача вне эпика', projectName: 'Портал',
          statusKey: 'new', statusName: 'Новая', closed: false, closedAt: null, assignee: null,
          sprintName: null, labels: [], severity: null, component: null, estimate: null,
          plannedEstimate: null, returns: 0, planned: true, carriedFrom: null, foundIn: null,
          addedAt: null, addedBy: null, reason: null, code: null,
        },
      ],
      gone: [],
    });

    app = createApp({ render: () => h(DevReleaseCard, { board, cards: [] }) });
    app.mount(host);
    await flush();

    expect(host.querySelector('[data-test="release-epic-groups"]')).not.toBeNull();
    expect(host.querySelector('[data-test="release-group-epic-10"]')?.textContent).toContain('Эпик · Единый биллинг');
    expect(host.querySelector('[data-test="release-group-epic-10"]')?.textContent).toContain('API счетов');
    expect(host.querySelector('[data-test="release-group-epic-ungrouped"]')?.textContent).toContain('Без эпика');
    expect(host.querySelector('[data-test="release-group-epic-ungrouped"]')?.textContent).toContain('Отдельная задача вне эпика');
  });
});
