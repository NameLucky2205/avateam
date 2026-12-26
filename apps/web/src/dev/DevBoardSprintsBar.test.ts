// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import type { Board, BoardCard, BoardSprint, ClosedBoardSprintResponse } from '../api';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  start: vi.fn(),
  assignRecords: vi.fn(),
  removeRecords: vi.fn(),
  close: vi.fn(),
  facts: vi.fn(),
  cards: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    devSprints: {
      list: mocks.list,
      create: mocks.create,
      update: mocks.update,
      start: mocks.start,
      assignRecords: mocks.assignRecords,
      removeRecords: mocks.removeRecords,
      close: mocks.close,
      facts: mocks.facts,
    },
    boards: { cards: mocks.cards },
  },
}));

vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError, info: vi.fn() },
}));

vi.mock('@/components/ui/dialog', () => {
  const Pass = defineComponent({ setup(_, { slots }) { return () => h('div', slots.default?.()); } });
  const Dialog = defineComponent({
    props: { open: Boolean },
    emits: ['update:open'],
    setup(props, { slots }) {
      return () => (props.open ? h('div', { 'data-test': 'dialog-portal' }, slots.default?.()) : null);
    },
  });
  return {
    Dialog,
    DialogContent: Pass,
    DialogHeader: Pass,
    DialogTitle: Pass,
    DialogFooter: Pass,
  };
});

import DevBoardSprintsBar from './DevBoardSprintsBar.vue';

const makeBoard = (over: Partial<Board> = {}): Board => ({
  id: 42,
  projectId: 7,
  projectName: 'TeamERP',
  name: 'Основная доска',
  kind: 'standard',
  startsOn: null,
  endsOn: null,
  goal: null,
  position: 0,
  closedAt: null,
  moveOnStatus: true,
  autoCloseParent: false,
  autoCloseChildren: false,
  estimateScale: 'number',
  gitMrRules: null,
  cardCount: 3,
  totalCount: 3,
  columns: [],
  ...over,
});

const makeCard = (id: number, title: string): BoardCard => ({
  id,
  seq: id,
  columnId: 10,
  rank: id,
  title,
  typeKey: 'task',
  statusKey: 'in_progress',
  statusName: 'В работе',
  statusActive: true,
  dueAt: null,
  estimate: 3,
  priority: null,
  frozen: false,
  subtasks: 0,
  subtasksDone: 0,
  subtaskPreview: [],
  parentId: null,
  assignees: [],
  tags: [],
  ttype: null,
  canChange: true,
} as unknown as BoardCard);

const makeSprint = (over: Partial<BoardSprint>): BoardSprint => ({
  id: 1,
  boardId: 42,
  name: 'Спринт 1',
  goal: '',
  startsOn: '2026-12-01',
  endsOn: '2026-12-14',
  capacity: null,
  state: 'planned',
  startedAt: null,
  closedAt: null,
  goalAchieved: null,
  retrospective: '',
  summary: {},
  createdBy: 1,
  createdAt: '2026-12-01T09:00:00.000Z',
  updatedAt: '2026-12-01T09:00:00.000Z',
  totalTasks: 0,
  doneTasks: 0,
  openTasks: 0,
  totalEstimate: 0,
  doneEstimate: 0,
  recordIds: [],
  ...over,
});

let app: App | null = null;
let host: HTMLDivElement;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

describe('DevBoardSprintsBar (#150)', () => {
  it('фильтрует карточки по плашкам («Все карточки», «Вне спринта», активный/планируемый спринт) и раскрывает историю закрытых спринтов', async () => {
    const cards = [
      makeCard(101, 'Задача активного спринта'),
      makeCard(102, 'Задача следующего спринта'),
      makeCard(103, 'Задача в бэклоге доски'),
    ];
    mocks.list.mockResolvedValue([
      makeSprint({
        id: 11,
        name: 'Спринт 11',
        state: 'active',
        goal: 'Запустить спринты внутри доски',
        totalTasks: 2,
        doneTasks: 1,
        openTasks: 1,
        recordIds: [101],
      }),
      makeSprint({
        id: 12,
        name: 'Спринт 12',
        state: 'planned',
        totalTasks: 1,
        doneTasks: 0,
        openTasks: 1,
        recordIds: [102],
      }),
      makeSprint({
        id: 10,
        name: 'Спринт 10',
        state: 'closed',
        goalAchieved: true,
        retrospective: 'Успешно сдали вовремя',
        summary: {
          totalTasks: 5,
          completedTasks: 4,
          incompleteTasks: 1,
          carriedOverTasks: 1,
          carryTargetSprintId: 11,
          completedEstimate: 12,
          totalEstimate: 15,
          completedRecordIds: [91, 92, 93, 94],
          carriedRecordIds: [101],
        },
        recordIds: [91, 92, 93, 94, 101],
      }),
    ]);

    const emittedFilters: Array<number[] | null> = [];
    app = createApp({
      render: () => h(DevBoardSprintsBar, {
        board: makeBoard(),
        cards,
        canManage: true,
        'onUpdate:filterRecordIds': (ids: number[] | null) => emittedFilters.push(ids),
      }),
    });
    app.mount(host);
    await flush();

    expect(mocks.list).toHaveBeenCalledWith(42);
    // Доску открывают ради идущего спринта (#391).
    expect(emittedFilters.at(-1)).toEqual([101]);
    expect(host.querySelector('[data-test="sprint-active-progress"]')?.textContent?.trim()).toBe('1/2');
    expect(host.querySelector('[data-test="sprint-goal-subline"]')?.textContent).toContain('Запустить спринты внутри доски');

    // Выбор «Вне спринта (бэклог)» -> только карточка 103
    host.querySelector<HTMLButtonElement>('[data-test="sprint-filter-backlog"]')!.click();
    await flush();
    expect(emittedFilters.at(-1)).toEqual([103]);

    // Выбор активного спринта -> карточка 101
    host.querySelector<HTMLButtonElement>('[data-test="sprint-pill-active"]')!.click();
    await flush();
    expect(emittedFilters.at(-1)).toEqual([101]);

    // Выбор планируемого спринта -> карточка 102
    host.querySelector<HTMLButtonElement>('[data-test="sprint-pill-planned"]')!.click();
    await flush();
    expect(emittedFilters.at(-1)).toEqual([102]);

    // Возврат на «Все карточки» -> null
    host.querySelector<HTMLButtonElement>('[data-test="sprint-filter-all"]')!.click();
    await flush();
    expect(emittedFilters.at(-1)).toBeNull();

    // Раскрытие истории спринтов
    const historyBtn = host.querySelector<HTMLButtonElement>('[data-test="sprint-history-toggle"]')!;
    expect(historyBtn.textContent).toContain('История спринтов (1)');
    historyBtn.click();
    await flush();

    const historyPanel = host.querySelector('[data-test="sprint-history-panel"]')!;
    expect(historyPanel.textContent).toContain('Спринт 10');
    expect(historyPanel.textContent).toContain('Завершено 4 из 5');
    expect(historyPanel.textContent).toContain('Перенесено 1');
    expect(historyPanel.textContent).toContain('Цель достигнута');
    expect(historyPanel.textContent).toContain('Успешно сдали вовремя');
  });

  it('создаёт спринт, запускает запланированный спринт, добавляет задачи и завершает спринт с автопереносом', async () => {
    const cards = ref([makeCard(201, 'Первая задача'), makeCard(202, 'Вторая задача')]);
    const plannedSprint = makeSprint({
      id: 21,
      name: 'Спринт 21',
      state: 'planned',
      totalTasks: 0,
      doneTasks: 0,
      openTasks: 0,
      recordIds: [],
    });
    const activeSprint = makeSprint({
      id: 21,
      name: 'Спринт 21',
      state: 'active',
      goal: 'Закрыть волну 2',
      totalTasks: 4,
      doneTasks: 1,
      openTasks: 3,
      recordIds: [201, 202, 203, 204],
    });

    // 1) Изначально спринтов нет -> пустая полоса не рендерится, но диалог создания открывается через openCreate()
    mocks.list.mockResolvedValueOnce([]);
    mocks.create.mockResolvedValueOnce(plannedSprint);
    mocks.list.mockResolvedValueOnce([plannedSprint]);

    const barRef = ref<InstanceType<typeof DevBoardSprintsBar> | null>(null);
    app = createApp({
      setup() {
        return () => h(DevBoardSprintsBar, {
          ref: barRef,
          board: makeBoard(),
          cards: cards.value,
          canManage: true,
        });
      },
    });
    app.mount(host);
    await flush();

    expect(host.querySelector('[data-test="board-sprints-bar"]')).toBeNull();
    barRef.value!.openCreate();
    await flush();

    const nameInput = host.querySelector<HTMLInputElement>('[data-test="sprint-create-name"]')!;
    nameInput.value = 'Спринт 21';
    nameInput.dispatchEvent(new Event('input'));
    const goalInput = host.querySelector<HTMLTextAreaElement>('[data-test="sprint-create-goal"]')!;
    goalInput.value = 'Закрыть волну 2';
    goalInput.dispatchEvent(new Event('input'));
    await flush();

    host.querySelector<HTMLButtonElement>('[data-test="sprint-create-submit"]')!.click();
    await flush();

    expect(mocks.create).toHaveBeenCalledWith(42, {
      name: 'Спринт 21',
      goal: 'Закрыть волну 2',
      startsOn: null,
      endsOn: null,
      capacity: null,
    });

    // 2) Когда активного спринта нет — доступна кнопка «Запустить спринт».
    // Цели и ёмкости ещё нет: сначала форма, без них запуск не уходит (#391).
    mocks.update.mockResolvedValueOnce(plannedSprint);
    mocks.start.mockResolvedValueOnce({ ...plannedSprint, state: 'active' });
    mocks.list.mockResolvedValueOnce([{ ...plannedSprint, state: 'active' }]);

    const startBtn = host.querySelector<HTMLButtonElement>('[data-test="sprint-start-btn"]')!;
    expect(startBtn).toBeTruthy();
    startBtn.click();
    await flush();
    const submit = host.querySelector<HTMLButtonElement>('[data-test="sprint-create-submit"]')!;
    expect(submit.disabled).toBe(true);
    expect(host.querySelector('[data-test="sprint-form-problem"]')?.textContent).toContain('заполните: цель, ёмкость');
    for (const [key, value] of [['goal', 'Закрыть волну 2'], ['capacity', '12,5']] as const) {
      const input = host.querySelector<HTMLInputElement>(`[data-test="sprint-create-${key}"]`)!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
    }
    await flush();
    submit.click();
    await flush();
    expect(mocks.update).toHaveBeenCalledWith(42, 21, {
      name: 'Спринт 21', goal: 'Закрыть волну 2', startsOn: '2026-12-01', endsOn: '2026-12-14', capacity: 12.5,
    });
    expect(mocks.start).toHaveBeenCalledWith(42, 21);

    // При наличии активного спринта кнопка «Запустить спринт» скрыта
    expect(host.querySelector('[data-test="sprint-start-btn"]')).toBeNull();

    // 3) Назначаем карточки через «В спринт…»
    mocks.assignRecords.mockResolvedValueOnce(activeSprint);
    mocks.list.mockResolvedValueOnce([activeSprint]);

    host.querySelector<HTMLButtonElement>('[data-test="sprint-assign-btn"]')!.click();
    await flush();

    host.querySelector<HTMLInputElement>('[data-test="sprint-pick-card-201"]')!.click();
    host.querySelector<HTMLInputElement>('[data-test="sprint-pick-card-202"]')!.click();
    await flush();

    host.querySelector<HTMLButtonElement>('[data-test="sprint-assign-submit"]')!.click();
    await flush();
    expect(mocks.assignRecords).toHaveBeenCalledWith(42, 21, [201, 202]);

    // 4) Завершаем активный спринт с созданием нового спринта и ретроспективой
    const closedResp: ClosedBoardSprintResponse = {
      ...activeSprint,
      state: 'closed',
      goalAchieved: true,
      retrospective: 'Отличный темп',
      summary: {
        totalTasks: 2,
        completedTasks: 1,
        incompleteTasks: 1,
        carriedOverTasks: 1,
        carryTargetSprintId: 22,
        completedEstimate: 3,
        totalEstimate: 6,
        completedRecordIds: [201],
        carriedRecordIds: [201],
        decisions: [{ recordId: 202, to: 'backlog' }, { recordId: 201, to: 'sprint' }, { recordId: 203, to: 'drop', reason: 'duplicate' }],
      },
      carryTargetSprint: makeSprint({ id: 22, name: 'Спринт 22', state: 'planned', recordIds: [202], totalTasks: 1, openTasks: 1 }),
    };
    mocks.close.mockResolvedValueOnce(closedResp);
    mocks.list.mockResolvedValueOnce([
      closedResp.carryTargetSprint!,
      closedResp,
    ]);

    mocks.facts.mockResolvedValue({ velocity: null, returns: [], carries: [{ recordId: 202, count: 2 }] });
    mocks.cards.mockResolvedValue([...cards.value, { ...makeCard(203, 'Третья задача'), subtasks: 2, subtasksDone: 1 }]);
    const click = async (key: string): Promise<void> => {
      host.querySelector<HTMLButtonElement>(`[data-test="${key}"]`)!.click();
      await flush();
    };
    const submitButton = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('[data-test="sprint-close-submit"]')!;
    await click('sprint-close-btn');

    // Список — по всей доске, а не по карточкам на экране; дважды не успевшая — сверху и в бэклог.
    expect(mocks.cards).toHaveBeenCalledWith(42, true);
    expect(host.querySelector('[data-test="sprint-close-headline"]')?.textContent).toContain('сделано 1 из 4 задач');
    const rows = [...host.querySelectorAll('[data-test^="sprint-close-row-"]')].map((r) => r.getAttribute('data-test'));
    expect(rows).toEqual(['sprint-close-row-202', 'sprint-close-row-201', 'sprint-close-row-203']);
    expect(host.querySelector('[data-test="sprint-close-row-202"]')?.textContent).toContain('не успели 2 раза');
    expect(host.querySelector('[data-test="sprint-close-backlog-202"]')?.getAttribute('aria-pressed')).toBe('true');

    // «Не делаем» без причины закрыть не даёт.
    await click('sprint-close-drop-203');
    expect(submitButton().disabled).toBe(true);
    expect(host.querySelector('[data-test="sprint-close-row-203"]')?.textContent).toContain('Вместе с открытыми подзадачами: 1');
    await click('sprint-close-reason-duplicate-203');
    expect(host.querySelector('[data-test="sprint-close-total-drop"]')?.textContent).toContain('1 задача · 3 очка');

    const retroInput = host.querySelector<HTMLTextAreaElement>('[data-test="sprint-close-retro"]')!;
    retroInput.value = 'Отличный темп';
    retroInput.dispatchEvent(new Event('input'));
    await flush();
    await click('sprint-close-submit');

    expect(mocks.close).toHaveBeenCalledWith(42, 21, {
      carryTo: 'new_sprint',
      newSprintName: 'Спринт 22',
      goalAchieved: true,
      retrospective: 'Отличный темп',
      decisions: [
        { recordId: 202, to: 'backlog' }, { recordId: 201, to: 'sprint' },
        { recordId: 203, to: 'drop', reason: 'duplicate', closeChildren: true },
      ],
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Спринт закрыт · в «Спринт 22» — 1 · в бэклог — 1 · не делаем — 1');
  });

  it('при добавлении в активный спринт показывает блок «вне плана» с причиной и вытеснением (#406)', async () => {
    const activeSprint = makeSprint({
      id: 21,
      name: 'Спринт 24',
      state: 'active',
      startedAt: '2026-12-07T09:00:00.000Z',
      recordIds: [201],
      totalTasks: 1,
      openTasks: 1,
    });
    const updatedSprint = makeSprint({
      ...activeSprint,
      recordIds: [202],
      lateRecordIds: [202],
    });
    mocks.list.mockResolvedValueOnce([activeSprint]);
    const cards: BoardCard[] = [makeCard(201, 'Плановая задача'), makeCard(202, 'Срочный фикс')];
    app = createApp({
      render: () => h(DevBoardSprintsBar, {
        board: makeBoard(),
        cards,
        canManage: true,
      }),
    });
    app.mount(host);
    await flush();

    mocks.assignRecords.mockResolvedValueOnce(updatedSprint);
    mocks.list.mockResolvedValueOnce([updatedSprint]);

    host.querySelector<HTMLButtonElement>('[data-test="sprint-assign-btn"]')!.click();
    await flush();

    // Выбираем карточку 202 для добавления в активный спринт
    host.querySelector<HTMLInputElement>('[data-test="sprint-pick-card-202"]')!.click();
    await flush();

    expect(host.querySelector('[data-test="sprint-unplanned-box"]')).not.toBeNull();
    const reasonInput = host.querySelector<HTMLInputElement>('[data-test="sprint-unplanned-reason"]')!;
    reasonInput.value = 'Срочный баг у клиента';
    reasonInput.dispatchEvent(new Event('input'));
    host.querySelector<HTMLInputElement>('[data-test="sprint-displace-card-201"]')!.click();
    await flush();

    host.querySelector<HTMLButtonElement>('[data-test="sprint-assign-submit"]')!.click();
    await flush();

    expect(mocks.assignRecords).toHaveBeenCalledWith(42, 21, [202], {
      reason: 'Срочный баг у клиента',
      displacedRecordIds: [201],
    });
  });
});
