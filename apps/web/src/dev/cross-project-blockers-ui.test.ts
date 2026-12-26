// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { Board } from '../api';
import {
  formatBlockedBadgeLabel,
  formatBlockedBadgeTitle,
  formatCrossProjectBlockerLabel,
  formatCrossProjectBlockerTitle,
} from './board-cards';

const mocks = vi.hoisted(() => ({
  ofBoard: vi.fn(),
  tasksOf: vi.fn(),
  docsOfRelease: vi.fn(),
  securitySummary: vi.fn(),
  epicsList: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    devProductReleases: {
      ofBoard: mocks.ofBoard,
      tasksOf: mocks.tasksOf,
      save: vi.fn(),
      start: vi.fn(),
    },
    devDocsReminder: {
      ofRelease: mocks.docsOfRelease,
    },
    devSecurity: {
      summary: mocks.securitySummary,
    },
    devEpics: {
      list: mocks.epicsList,
    },
  },
}));
vi.mock('@/components/ui/sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));
vi.mock('./DevEpicsSection.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./DevReleaseAddTask.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./DevReleaseCloseDialog.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./DevReleaseProgress.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./DevReleaseTasks.vue', () => ({ default: { template: '<div />' } }));

import DevReleaseCard from './DevReleaseCard.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

describe('Cross-project blockers (#432) & Release docs reminders (#434) UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    app?.unmount();
    app = undefined;
    host?.remove();
    host = undefined;
  });

  it('board-cards форматирует видимый и скрытый кросс-проектный блокер без утечки', () => {
    const visibleCard = {
      blockedByCount: 1,
      blockedBy: [{
        id: 200,
        key: 'API-200',
        title: 'Новый эндпоинт',
        projectId: 20,
        projectName: 'Ядро API',
        crossProject: true,
        hidden: false,
      }],
    };
    expect(formatCrossProjectBlockerLabel(visibleCard)).toBe('Другой проект: Ядро API');
    expect(formatCrossProjectBlockerTitle(visibleCard)).toContain('Ядро API: API-200 — Новый эндпоинт');
    expect(formatBlockedBadgeTitle(visibleCard)).toContain('(Ядро API)');

    const hiddenCard = {
      blockedByCount: 1,
      blockedBy: [{
        id: 0,
        key: 'Скрыто',
        title: 'Скрытая задача другого проекта',
        projectId: null,
        projectName: null,
        crossProject: true,
        hidden: true,
      }],
    };
    expect(formatBlockedBadgeLabel(hiddenCard)).toBe('Ждёт скрытый проект');
    expect(formatCrossProjectBlockerLabel(hiddenCard)).toBe('Скрытый проект');
    expect(formatCrossProjectBlockerTitle(hiddenCard)).toContain('Скрытая задача другого проекта');
  });

  it('DevReleaseCard рендерит секции «Блокеры из других проектов» и «Страницы вики к обновлению»', async () => {
    mocks.ofBoard.mockResolvedValue({
      release: {
        id: 55,
        boardId: 500,
        name: 'Релиз 2.0',
        version: '2.0',
        endsOn: '2026-12-30',
        closedAt: null,
        productId: 10,
        productName: 'Портал Web',
        total: 5,
        closed: 2,
        percent: 40,
        projects: [],
        state: 'active',
        why: 'Запуск оплаты',
        audience: 'Клиенты',
        success: 'Конверсия +10%',
        owner: { id: 1, name: 'Анна', active: true },
        startedAt: '2026-12-01T10:00:00.000Z',
        releasedAt: null,
        missing: [],
        changes: null,
        forecast: null,
        canRun: true,
        crossProjectBlockers: [
          {
            taskId: 100,
            taskKey: 'WEB-100',
            taskTitle: 'Форма оплаты',
            taskProjectId: 10,
            taskProjectName: 'Портал Web',
            blocker: {
              id: 200,
              key: 'API-200',
              title: 'Методы эквайринга',
              projectId: 20,
              projectName: 'Ядро API',
              crossProject: true,
              hidden: false,
            },
          },
          {
            taskId: 101,
            taskKey: 'WEB-101',
            taskTitle: 'Проверка доступа',
            taskProjectId: 10,
            taskProjectName: 'Портал Web',
            blocker: {
              id: null,
              key: 'Скрыто',
              title: 'Скрытая задача другого проекта',
              projectId: null,
              projectName: null,
              crossProject: true,
              hidden: true,
            },
          },
        ],
      },
    });
    mocks.tasksOf.mockResolvedValue({ tasks: [], gone: [] });
    mocks.securitySummary.mockResolvedValue(null);
    mocks.docsOfRelease.mockResolvedValue({
      boardId: 500,
      releaseId: 55,
      pendingCount: 1,
      totalCount: 1,
      items: [
        {
          wikiPageId: 40,
          title: 'Документация оплаты',
          allUpdated: false,
          pendingTasksCount: 1,
          totalTasksCount: 1,
          wikiVisible: true,
          tasks: [{ recordId: 100, key: 'WEB-100', title: 'Форма оплаты', closed: false, updated: false }],
        },
      ],
    });

    const board = {
      id: 500,
      name: 'Релиз 2.0',
      kind: 'milestones',
      projectId: 10,
      projectName: 'Портал Web',
      release: { id: 55, version: '2.0' },
      closedAt: null,
      canManage: true,
      columns: [],
    } as unknown as Board;

    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ setup: () => () => h(DevReleaseCard, { board, cards: [] }) });
    app.mount(host);
    await flush();

    const blockersSection = host.querySelector('[data-test="release-cross-blockers"]');
    expect(blockersSection?.textContent).toContain('Блокеры из других проектов');
    expect(blockersSection?.textContent).toContain('Ядро API');
    expect(host.querySelector('[data-test="release-cross-blocker-hidden"]')?.textContent)
      .toContain('Скрытая задача другого проекта');

    const docsSection = host.querySelector('[data-test="release-docs-reminders"]');
    expect(docsSection?.textContent).toContain('Страницы вики к обновлению');
    expect(docsSection?.textContent).toContain('Документация оплаты');
    expect(docsSection?.textContent).toContain('WEB-100');
  });
});
