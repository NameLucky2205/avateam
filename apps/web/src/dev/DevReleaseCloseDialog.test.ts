// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import type { Board, ReleaseCard } from '../api';

const mocks = vi.hoisted(() => ({
  closeReleaseCheck: vi.fn(),
  closeRelease: vi.fn(),
  ofBoard: vi.fn(),
  tasksOf: vi.fn(),
  agentAnalyticsRead: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    boards: {
      closeReleaseCheck: mocks.closeReleaseCheck,
      closeRelease: mocks.closeRelease,
    },
    devProductReleases: {
      ofBoard: mocks.ofBoard,
      tasksOf: mocks.tasksOf,
    },
    devAgentAnalytics: {
      read: mocks.agentAnalyticsRead,
    },
    users: vi.fn().mockResolvedValue([]),
  },
}));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));
vi.mock('@/components/ui/dialog', () => {
  const pass = defineComponent({
    props: ['open'],
    setup: (props, { slots }) => () => (props.open === false ? null : h('div', slots.default?.())),
  });
  const wrap = defineComponent({ setup: (_p, { slots }) => () => h('div', slots.default?.()) });
  return {
    Dialog: pass,
    DialogContent: wrap,
    DialogHeader: wrap,
    DialogTitle: wrap,
    DialogFooter: wrap,
  };
});

import DevReleaseCloseDialog from './DevReleaseCloseDialog.vue';
import DevReleaseCard from './DevReleaseCard.vue';
import { chooseOption } from './dev-select.test-helper';

const board = {
  id: 10,
  name: 'Релиз v1.0',
  kind: 'milestones',
  projectId: 5,
  projectName: 'Пример',
  closedAt: null,
  cardCount: 2,
  totalCount: 3,
  columns: [],
} as unknown as Board;

let app: App | null = null;
let host: HTMLDivElement;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  vi.clearAllMocks();
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

describe('DevReleaseCloseDialog (#342, #427)', () => {
  it('показывает открытые задачи, список целей (без нативного select) и переносит задачи при закрытии релиза', async () => {
    mocks.closeReleaseCheck.mockResolvedValue({
      boardId: 10,
      boardName: 'Релиз v1.0',
      openCount: 2,
      openTasks: [
        { id: 101, key: 'AVA-101', title: 'Починить экспорт', statusName: 'В работе', canChange: true },
        { id: 102, key: 'AVA-102', title: 'Дописать тесты', statusName: 'Новая', canChange: true },
      ],
      targetOptions: [
        { id: 11, name: 'Релиз v1.1', kind: 'milestones', projectId: 5, projectName: 'Пример' },
        { id: 12, name: 'Бэклог', kind: 'standard', projectId: 5, projectName: 'Пример' },
      ],
    });
    mocks.closeRelease.mockResolvedValue({
      boardId: 10,
      name: 'Релиз v1.0',
      closedAt: '2026-12-11T17:00:00.000Z',
      plannedPoints: 5,
      donePoints: 2,
      plannedCards: 3,
      doneCards: 1,
      carriedCards: 2,
      goalAchieved: null,
    });

    let closed = 0;
    let updatedOpen: boolean | undefined;
    app = createApp({
      render: () => h(DevReleaseCloseDialog, {
        open: true,
        board,
        boards: [],
        onClosed: () => { closed += 1; },
        'onUpdate:open': (v: boolean) => { updatedOpen = v; },
      }),
    });
    app.mount(host);
    await flush();

    expect(mocks.closeReleaseCheck).toHaveBeenCalledWith(10);
    expect(host.querySelector('select')).toBeNull();
    expect(host.textContent).toContain('В релизе осталось 2 открытых задачи');
    expect(host.textContent).toContain('Починить экспорт');
    expect(host.textContent).toContain('Дописать тесты');

    await chooseOption('release-carryover-select', 'Пример · Бэклог (бэклог/доска)');
    await flush();

    const submit = host.querySelector<HTMLButtonElement>('[data-test="release-close-submit"]')!;
    expect(submit.textContent).toContain('Перенести и закрыть релиз');
    submit.click();
    await flush();

    expect(mocks.closeRelease).toHaveBeenCalledWith(10, {
      carryoverBoardId: 12,
      decisions: [
        { recordId: 101, action: 'next_release', targetBoardId: 12 },
        { recordId: 102, action: 'next_release', targetBoardId: 12 },
      ],
    });
    expect(closed).toBe(1);
    expect(updatedOpen).toBe(false);
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Релиз закрыт, перенесено задач: 2');
  });

  it('блокирует кнопку закрытия при переносе без целевых досок, но позволяет вернуть в бэклог', async () => {
    mocks.closeReleaseCheck.mockResolvedValue({
      boardId: 10,
      boardName: 'Релиз v1.0',
      openCount: 1,
      openTasks: [{ id: 101, title: 'Хвост', statusName: 'Новая', canChange: true }],
      targetOptions: [],
    });
    mocks.closeRelease.mockResolvedValue({ carriedCards: 0 });

    app = createApp({
      render: () => h(DevReleaseCloseDialog, { open: true, board, boards: [] }),
    });
    app.mount(host);
    await flush();

    const submit = host.querySelector<HTMLButtonElement>('[data-test="release-close-submit"]')!;
    expect(submit.disabled).toBe(true);
    expect(host.textContent).toContain('Нет открытых релизов или досок для переноса');

    // Переключаем задачу в бэклог — закрытие разблокируется.
    host.querySelector<HTMLButtonElement>('[data-test="release-close-backlog-101"]')!.click();
    await flush();
    expect(submit.disabled).toBe(false);

    submit.click();
    await flush();
    expect(mocks.closeRelease).toHaveBeenCalledWith(10, {
      carryoverBoardId: null,
      decisions: [{ recordId: 101, action: 'backlog' }],
    });
  });

  it('позволяет принять индивидуальное решение по каждой незакрытой задаче и требует причину для «Не делаем» (#427)', async () => {
    const productBoard = { ...board, release: { id: 3, version: '1.0' } } as unknown as Board;
    mocks.closeReleaseCheck.mockResolvedValue({
      boardId: 10,
      boardName: 'Релиз v1.0',
      openCount: 0,
      openTasks: [],
      targetOptions: [],
      release: {
        id: 3,
        version: '1.0',
        openVisible: 3,
        openTasks: [
          { id: 201, key: 'AVA-201', title: 'Задача в след. релиз', statusName: 'В работе', projectName: 'Ядро', canChange: true },
          { id: 202, key: 'AVA-202', title: 'Задача в бэклог', statusName: 'Новая', projectName: 'Ядро', canChange: true },
          { id: 203, key: 'AVA-203', title: 'Задача не делаем', statusName: 'Новая', projectName: 'Ядро', openChildren: 2, canChange: true },
        ],
        targets: [
          { id: 4, boardId: 11, name: 'Релиз v1.1', version: '1.1' },
          { id: 5, boardId: 12, name: 'Релиз v1.2', version: '1.2' },
        ],
      },
    });
    mocks.closeRelease.mockResolvedValue({ carriedCards: 0 });

    app = createApp({
      render: () => h(DevReleaseCloseDialog, { open: true, board: productBoard, boards: [] }),
    });
    app.mount(host);
    await flush();

    // Массовое «Всем сразу: В бэклог»
    host.querySelector<HTMLButtonElement>('[data-test="release-close-all-backlog"]')!.click();
    await flush();
    expect(host.querySelector('[data-test="release-close-summary"]')?.textContent).toContain('В бэклог: 3');

    // Индивидуальные решения: 201 → next_release, 202 → backlog, 203 → drop.
    host.querySelector<HTMLButtonElement>('[data-test="release-close-next_release-201"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-test="release-close-drop-203"]')!.click();
    await flush();

    // Без выбранной причины для «Не делаем» кнопка заблокирована и показана подсказка.
    const submit = host.querySelector<HTMLButtonElement>('[data-test="release-close-submit"]')!;
    expect(submit.disabled).toBe(true);
    expect(host.querySelector('[data-test="release-close-problem"]')?.textContent).toContain('Укажите, почему не делаем');

    // Выбираем причину и вводим пояснение.
    host.querySelector<HTMLButtonElement>('[data-test="release-close-reason-outdated-203"]')!.click();
    await flush();
    const note = host.querySelector<HTMLInputElement>('[data-test="release-close-note-203"]')!;
    note.value = 'Заменено новым подходом';
    note.dispatchEvent(new Event('input'));
    await flush();

    expect(submit.disabled).toBe(false);
    expect(host.querySelector('[data-test="release-close-summary"]')?.textContent).toContain('В следующий релиз: 1');
    expect(host.querySelector('[data-test="release-close-summary"]')?.textContent).toContain('В бэклог: 1');
    expect(host.querySelector('[data-test="release-close-summary"]')?.textContent).toContain('Не делаем: 1');

    submit.click();
    await flush();

    expect(mocks.closeRelease).toHaveBeenCalledWith(10, {
      carryoverBoardId: null,
      carryoverReleaseId: 4,
      decisions: [
        { recordId: 201, action: 'next_release', targetReleaseId: 4 },
        { recordId: 202, action: 'backlog' },
        {
          recordId: 203,
          action: 'drop',
          dropReason: 'outdated',
          dropNote: 'Заменено новым подходом',
          closeChildren: true,
        },
      ],
    });
  });

  it('смена «Следующий релиз» в шапке обновляет задачи, наследовавшие дефолт, но сохраняет ручной выбор', async () => {
    const productBoard = { ...board, release: { id: 3, version: '1.0' } } as unknown as Board;
    mocks.closeReleaseCheck.mockResolvedValue({
      boardId: 10,
      boardName: 'Релиз v1.0',
      openCount: 0,
      openTasks: [],
      targetOptions: [],
      release: {
        id: 3,
        version: '1.0',
        openVisible: 2,
        openTasks: [
          { id: 201, key: 'AVA-201', title: 'Задача А', statusName: 'В работе', canChange: true },
          { id: 202, key: 'AVA-202', title: 'Задача Б', statusName: 'Новая', canChange: true },
        ],
        targets: [
          { id: 4, boardId: 11, name: 'Релиз v1.1', version: '1.1' },
          { id: 5, boardId: 12, name: 'Релиз v1.2', version: '1.2' },
          { id: 6, boardId: 13, name: 'Релиз v1.3', version: '1.3' },
        ],
      },
    });
    mocks.closeRelease.mockResolvedValue({ carriedCards: 0 });

    app = createApp({
      render: () => h(DevReleaseCloseDialog, { open: true, board: productBoard, boards: [] }),
    });
    app.mount(host);
    await flush();

    // Для задачи 202 вручную выбираем v1.3, задача 201 наследует шапку.
    await chooseOption('release-close-target-202', 'Релиз v1.3 · 1.3');
    await flush();

    // Меняем общий «Следующий релиз» в шапке с v1.1 на v1.2.
    await chooseOption('release-next-select', 'Релиз v1.2 · 1.2');
    await flush();

    host.querySelector<HTMLButtonElement>('[data-test="release-close-submit"]')!.click();
    await flush();

    expect(mocks.closeRelease).toHaveBeenCalledWith(10, {
      carryoverBoardId: null,
      carryoverReleaseId: 5,
      decisions: [
        { recordId: 201, action: 'next_release', targetReleaseId: 5 },
        { recordId: 202, action: 'next_release', targetReleaseId: 6 },
      ],
    });
  });

  it('#660: при >200 открытых задач в релизе продукта предупреждает об усечении и шлёт defaultDecision + carryoverReleaseId: null при «Всем сразу → В бэклог»', async () => {
    const productBoard = { ...board, release: { id: 3, version: '1.0' } } as unknown as Board;
    const previewTasks = Array.from({ length: 3 }, (_, i) => ({
      id: 500 + i,
      key: `AVA-${500 + i}`,
      title: `Задача ${i + 1}`,
      statusName: 'В работе',
      canChange: true,
    }));
    mocks.closeReleaseCheck.mockResolvedValue({
      boardId: 10,
      boardName: 'Релиз v1.0',
      openCount: 0,
      openTasks: [],
      openTasksTruncated: false,
      targetOptions: [],
      release: {
        id: 3,
        version: '1.0',
        openVisible: 205,
        openTasks: previewTasks,
        openTasksTruncated: true,
        targets: [{ id: 4, boardId: 11, name: 'Релиз v1.1', version: '1.1' }],
      },
    });
    mocks.closeRelease.mockResolvedValue({ carriedCards: 0 });

    app = createApp({
      render: () => h(DevReleaseCloseDialog, { open: true, board: productBoard, boards: [] }),
    });
    app.mount(host);
    await flush();

    // Показывает общее число 205 и предупреждение об усечении.
    expect(host.textContent).toContain('В релизе осталось 205');
    expect(host.querySelector('[data-test="release-close-truncated-notice"]')?.textContent).toContain('205');
    expect(host.querySelector('[data-test="release-close-summary"]')?.textContent).toContain('В следующий релиз: 205');

    // «Всем сразу → В бэклог» переводит все 205 задач и выставляет defaultDecision + carryoverReleaseId: null.
    host.querySelector<HTMLButtonElement>('[data-test="release-close-all-backlog"]')!.click();
    await flush();
    expect(host.querySelector('[data-test="release-close-summary"]')?.textContent).toContain('В бэклог: 205');

    host.querySelector<HTMLButtonElement>('[data-test="release-close-submit"]')!.click();
    await flush();

    expect(mocks.closeRelease).toHaveBeenCalledWith(10, {
      carryoverBoardId: null,
      carryoverReleaseId: null,
      decisions: previewTasks.map((t) => ({ recordId: t.id, action: 'backlog' })),
      defaultDecision: { action: 'backlog' },
    });
  });

  it('#660: на обычной доске вех с >200 открытых карточек «Всем сразу → В бэклог» и «Не делаем» передают defaultDecision', async () => {
    const previewTasks = [
      { id: 601, key: 'AVA-601', title: 'Карточка 1', statusName: 'Новая', canChange: true },
      { id: 602, key: 'AVA-602', title: 'Карточка 2', statusName: 'Новая', canChange: true },
    ];
    mocks.closeReleaseCheck.mockResolvedValue({
      boardId: 10,
      boardName: 'Релиз v1.0',
      openCount: 205,
      openTasks: previewTasks,
      openTasksTruncated: true,
      targetOptions: [{ id: 11, name: 'Релиз v1.1', kind: 'milestones', projectId: 5, projectName: 'Пример' }],
    });
    mocks.closeRelease.mockResolvedValue({ carriedCards: 0 });

    app = createApp({
      render: () => h(DevReleaseCloseDialog, { open: true, board, boards: [] }),
    });
    app.mount(host);
    await flush();

    expect(host.querySelector('[data-test="release-close-truncated-notice"]')?.textContent).toContain('205');

    // «Всем сразу → Не делаем» требует причину для остальных, выбор причины заполняет и видимые.
    host.querySelector<HTMLButtonElement>('[data-test="release-close-all-drop"]')!.click();
    await flush();
    const submit = host.querySelector<HTMLButtonElement>('[data-test="release-close-submit"]')!;
    expect(submit.disabled).toBe(true);
    expect(host.querySelector('[data-test="release-close-bulk-drop"]')).not.toBeNull();

    host.querySelector<HTMLButtonElement>('[data-test="release-close-bulk-reason-outdated"]')!.click();
    await flush();
    expect(submit.disabled).toBe(false);
    expect(host.querySelector('[data-test="release-close-summary"]')?.textContent).toContain('Не делаем: 205');

    submit.click();
    await flush();
    expect(mocks.closeRelease).toHaveBeenCalledWith(10, {
      carryoverBoardId: null,
      decisions: [
        { recordId: 601, action: 'drop', dropReason: 'outdated' },
        { recordId: 602, action: 'drop', dropReason: 'outdated' },
      ],
      defaultDecision: { action: 'drop', dropReason: 'outdated', closeChildren: true },
    });
  });
});

describe('закрытие релиза продукта без видимых открытых задач (#386)', () => {
  const productBoard = { ...board, release: { id: 3, version: '1.0' } } as unknown as Board;
  const preview = {
    boardId: 10, boardName: 'Релиз v1.0', openCount: 0, openTasks: [], targetOptions: [],
    release: { id: 3, version: '1.0', openVisible: 0, openTasks: [], targets: [{ id: 4, boardId: 11, name: 'Релиз v1.1', version: null }] },
  };
  const pick = async (name: string): Promise<void> => {
    const el = host.querySelector<HTMLInputElement>(`[data-test="${name}"]`)!;
    el.checked = true;
    el.dispatchEvent(new Event('change'));
    await flush();
  };
  const submit = () => host.querySelector<HTMLButtonElement>('[data-test="release-close-submit"]')!;
  async function show(): Promise<void> {
    app = createApp({ render: () => h(DevReleaseCloseDialog, { open: true, board: productBoard, boards: [] }) });
    app.mount(host);
    await flush();
  }

  it('куда деть незакрытые задачи проектов, спрашивает всегда — даже если не видно ни одной', async () => {
    mocks.closeReleaseCheck.mockResolvedValue(preview);
    mocks.closeRelease.mockResolvedValue({ carriedCards: 0 });
    await show();
    expect(host.textContent).toContain('0 по доступным вам задачам');
    expect(submit().disabled).toBe(true);
    await pick('release-next-4');
    expect(submit().disabled).toBe(false);
    submit().click();
    await flush();
    expect(mocks.closeRelease).toHaveBeenCalledWith(10, { carryoverBoardId: null, carryoverReleaseId: 4 });
  });

  it('«в бэклог» уходит пустым релизом', async () => {
    mocks.closeReleaseCheck.mockResolvedValue(preview);
    mocks.closeRelease.mockResolvedValue({ carriedCards: 0 });
    await show();
    await pick('release-next-backlog');
    submit().click();
    await flush();
    expect(mocks.closeRelease).toHaveBeenCalledWith(10, { carryoverBoardId: null, carryoverReleaseId: null });
  });

  it('не удалось узнать состав — закрыть вслепую нельзя', async () => {
    mocks.closeReleaseCheck.mockRejectedValue(new Error('сеть'));
    await show();
    expect(submit().disabled).toBe(true);
  });
});

describe('DevReleaseCard: итоги закрытия (#427) и индикатор QA (#429)', () => {
  const baseCard = (over: Partial<ReleaseCard> = {}): ReleaseCard => ({
    id: 3,
    boardId: 10,
    name: 'Релиз v1.0',
    version: '1.0',
    endsOn: '2026-12-30',
    closedAt: null,
    productId: 5,
    productName: 'Пример',
    total: 5,
    closed: 3,
    percent: 60,
    unverifiedCount: 0,
    projects: [],
    state: 'active',
    why: 'Зачем',
    audience: 'Команда',
    success: 'Метрика',
    owner: { id: 1, name: 'Анна', active: true },
    startedAt: '2026-12-01T10:00:00Z',
    releasedAt: null,
    missing: [],
    changes: null,
    forecast: null,
    canRun: true,
    closeDecisions: null,
    ...over,
  });

  it('показывает сводку и список решений закрытия на закрытой карточке релиза (#427)', async () => {
    const closedBoard = { ...board, closedAt: '2026-12-15T10:00:00Z', release: { id: 3, version: '1.0' } } as unknown as Board;
    mocks.ofBoard.mockResolvedValue({
      release: baseCard({
        state: 'released',
        closedAt: '2026-12-15T10:00:00Z',
        releasedAt: '2026-12-15T10:00:00Z',
        closeDecisions: {
          decisions: [
            { recordId: 301, title: 'Перенесённая фича', action: 'next_release', targetReleaseId: 4, targetReleaseName: 'Релиз v1.1 · 1.1' },
            { recordId: 302, title: 'Отложенная задача', action: 'backlog' },
            { recordId: 303, title: 'Отменённая задача', action: 'drop', dropReason: 'outdated', dropNote: 'устарело' },
          ],
          summary: { done: 3, movedToNext: 1, returnedToBacklog: 1, dropped: 1 },
          closedAt: '2026-12-15T10:00:00Z',
          closedBy: 1,
        },
      }),
    });
    mocks.tasksOf.mockResolvedValue({ tasks: [], gone: [] });

    const opened: number[] = [];
    app = createApp({
      render: () => h(DevReleaseCard, {
        board: closedBoard,
        cards: [],
        onOpenRecord: (id: number) => { opened.push(id); },
      }),
    });
    app.mount(host);
    await flush();

    const block = host.querySelector('[data-test="release-close-decisions"]');
    expect(block).not.toBeNull();
    expect(block!.textContent).toContain('Выполнено: 3');
    expect(block!.textContent).toContain('В следующий релиз: 1');
    expect(block!.textContent).toContain('В бэклог: 1');
    expect(block!.textContent).toContain('Не делаем: 1');
    expect(block!.textContent).toContain('Перенесённая фича');
    expect(block!.textContent).toContain('Релиз v1.1 · 1.1');
    expect(block!.textContent).toContain('Не делаем · Неактуально');
    expect(block!.textContent).toContain('устарело');

    host.querySelector<HTMLButtonElement>('[data-test="release-decision-item-301"] button')!.click();
    expect(opened).toEqual([301]);
  });

  it('показывает кликабельный индикатор unverifiedCount и переходит в «Проверку» (#429)', async () => {
    const activeBoard = { ...board, release: { id: 3, version: '1.0' } } as unknown as Board;
    mocks.ofBoard.mockResolvedValue({ release: baseCard({ unverifiedCount: 2 }) });
    mocks.tasksOf.mockResolvedValue({ tasks: [], gone: [] });

    const openedQa: number[] = [];
    app = createApp({
      render: () => h(DevReleaseCard, {
        board: activeBoard,
        cards: [],
        onOpenQa: (releaseId: number) => { openedQa.push(releaseId); },
      }),
    });
    app.mount(host);
    await flush();

    const banner = host.querySelector('[data-test="release-unverified-banner"]');
    expect(banner).not.toBeNull();
    expect(banner!.textContent).toContain('2');
    host.querySelector<HTMLButtonElement>('[data-test="release-unverified-btn"]')!.click();
    expect(openedQa).toEqual([3]);
  });

  it('#661: в «Вклад агентов» при 0 завершённых задач показывает «2 из 4 задач (50%)», а не «0 из 4 задач (50%)»', async () => {
    const activeBoard = { ...board, release: { id: 3, version: '1.0' } } as unknown as Board;
    mocks.ofBoard.mockResolvedValue({ release: baseCard({ total: 4, closed: 0, percent: 0 }) });
    mocks.tasksOf.mockResolvedValue({ tasks: [], gone: [] });
    mocks.agentAnalyticsRead.mockResolvedValue({
      releaseSummary: {
        releaseId: 3,
        boardId: 10,
        name: 'Релиз v1.0',
        version: '1.0',
        totalTasks: 4,
        doneTasks: 0,
        agentDoneTasks: 0,
        agentTaskCount: 2,
        agentSharePct: 50,
        tokensIn: 100_000,
        tokensOut: 20_000,
        tokensCached: 0,
        totalTokens: 120_000,
        costUsd: 0.6,
        costRub: 57,
        agentTaskIds: [],
        allAgentTaskIds: [401, 402],
      },
      releases: [],
      agents: [],
    });

    app = createApp({
      render: () => h(DevReleaseCard, { board: activeBoard, cards: [] }),
    });
    app.mount(host);
    await flush();

    const bar = host.querySelector('[data-test="release-agent-contribution"]');
    expect(bar).not.toBeNull();
    expect(bar!.textContent).toContain('2 из 4 задач (50%)');
    expect(bar!.textContent).not.toContain('0 из 4');
  });
});
