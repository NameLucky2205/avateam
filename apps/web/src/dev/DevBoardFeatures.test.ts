// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import type { Board, BoardCard, BoardStatusTransitions, BoardSummary } from '../api';

vi.hoisted(() => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
});

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  results: vi.fn(),
  cards: vi.fn(),
  summary: vi.fn(),
  transitions: vi.fn(),
  move: vi.fn(),
  setStatus: vi.fn(),
  setEstimate: vi.fn(),
  addTaskLink: vi.fn(),
  users: vi.fn(),
  record: vi.fn(),
  recordChildren: vi.fn(),
  recordAttachments: vi.fn(),
  recordChanges: vi.fn(),
  recordTokens: vi.fn(),
  recordGit: vi.fn(),
  recordLinks: vi.fn(),
  deleteLink: vi.fn(),
  search: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    boards: {
      list: mocks.list,
      results: mocks.results,
      cards: mocks.cards,
      summary: mocks.summary,
      transitions: mocks.transitions,
      move: mocks.move,
      setEstimate: mocks.setEstimate,
      addTaskLink: mocks.addTaskLink,
    },
    users: mocks.users,
    setStatus: mocks.setStatus,
    record: mocks.record,
    recordChildren: mocks.recordChildren,
    recordAttachments: mocks.recordAttachments,
    recordChanges: mocks.recordChanges,
    recordTokens: mocks.recordTokens,
    recordGit: mocks.recordGit,
    recordLinks: mocks.recordLinks,
    deleteLink: mocks.deleteLink,
    search: mocks.search,
  },
}));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError, info: vi.fn() },
}));
vi.mock('../auth', () => ({ currentUser: { value: { id: 1, role: 'admin', isStaff: true } } }));
vi.mock('./DevDisciplineTransferModal.vue', () => ({ default: { render: () => null } }));
vi.mock('../tags', () => ({ tagStyle: () => ({}), loadTags: vi.fn() }));
vi.mock('../ui-prefs', () => ({ saveUiPrefs: vi.fn() }));
vi.mock('../composables/useVisiblePolling', () => ({ useVisiblePolling: vi.fn() }));
vi.mock('../time/TimeSpentCard.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../records/RecordPageEditor.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../records/RecordLinks.vue', () => ({
  default: { props: ['recordId', 'revision'], template: '<div data-test="record-links">links-{{ recordId }}</div>' },
}));
vi.mock('../records/RecordPresence.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./DevReports.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevProjects.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevMyWork.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevIntakeView.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevWiki.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevBoardCreate.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevProjectDialog.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevBoardSettings.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevBoardAutomation.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevAddCard.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevSprintPanel.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevVelocity.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevSprintClose.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevQuickCard.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevBoardList.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevBoardSavedViews.vue', () => ({
  default: defineComponent({
    props: ['filters'],
    emits: ['apply'],
    setup: (props, { emit }) => () => h('div', [
      h('output', { 'data-test': 'captured-filters' }, JSON.stringify(props.filters)),
      h('button', { 'data-test': 'apply-full-view', onClick: () => emit('apply', {
        assigneeId: 7, assigneeIds: [7, 8], blocker: 'blocked', git: 'has-mr',
      }) }, 'Вид'),
      h('button', { 'data-test': 'apply-legacy-view', onClick: () => emit('apply', { assigneeId: 7 }) }, 'Прежний вид'),
      h('button', { 'data-test': 'apply-no-discipline-view', onClick: () => emit('apply', { discipline: 'none' }) }, 'Без направления'),
    ]),
  }),
}));
vi.mock('@/components/ui/dropdown-menu', () => {
  const pass = defineComponent({ setup: (_p, { slots }) => () => h('div', slots.default?.()) });
  const none = defineComponent({ render: () => null });
  return {
    DropdownMenu: pass, DropdownMenuTrigger: pass, DropdownMenuContent: none,
    DropdownMenuLabel: none, DropdownMenuSeparator: none, DropdownMenuItem: none,
  };
});
// Модалки без порталов — рендерим прямо внутри дерева для проверки комментария перехода.
vi.mock('@/components/ui/dialog', () => {
  const Dialog = defineComponent({
    props: { open: Boolean },
    setup(props, { slots }) { return () => (props.open ? h('div', { 'data-test': 'dialog-root' }, slots.default?.()) : null); },
  });
  const pass = defineComponent({ setup: (_p, { slots }) => () => h('div', slots.default?.()) });
  return { Dialog, DialogContent: pass, DialogHeader: pass, DialogTitle: pass, DialogFooter: pass };
});

vi.mock('./DevExportMenu.vue', () => ({
  default: defineComponent({
    props: ['cards', 'params', 'disabled', 'endpoint'],
    setup: (props) => () => h('output', {
      'data-export': props.params.columnId ?? 'board',
      'data-endpoint': props.endpoint,
      'data-disabled': String(props.disabled),
    }, JSON.stringify({ ...props.params, ids: props.cards.map((c: BoardCard) => c.id) })),
  }),
}));

import { resetTaskViewScope, setTaskViewScope } from '../tasks/task-view-scope';
import DevBoardView from './DevBoardView.vue';
import { chooseOption, selectText } from './dev-select.test-helper';
import DevTaskPanel from './DevTaskPanel.vue';

const emptySummary: BoardSummary = {
  totalPoints: 0, donePoints: 0, totalCards: 0, doneCards: 0, unestimated: 0,
  startsOn: null, endsOn: null, burn: [], closing: null,
};

const makeBoard = (over: Partial<Board> = {}): Board => ({
  id: 10,
  projectId: null,
  projectName: null,
  name: 'Спринт 1',
  kind: 'standard',
  startsOn: null,
  endsOn: null,
  goal: null,
  position: 0,
  closedAt: null,
  moveOnStatus: false,
  estimateScale: 'number',
  cardCount: 1,
  totalCount: 1,
  columns: [
    { id: 101, name: 'Бэклог', color: null, position: 0, statusKey: 'new', stage: 'backlog', wipLimit: null, wipMinutes: null },
    { id: 102, name: 'В работе', color: null, position: 1, statusKey: 'in_progress', stage: 'active', wipLimit: null, wipMinutes: null },
    { id: 103, name: 'Готово', color: null, position: 2, statusKey: 'done', stage: 'done', wipLimit: null, wipMinutes: null },
  ],
  ...over,
});

const makeCard = (over: Partial<BoardCard> = {}): BoardCard => ({
  id: 501,
  columnId: 101,
  rank: 1,
  title: 'Задача 501',
  seq: 501,
  typeKey: 'task',
  statusKey: 'new',
  statusName: 'Новая',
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
  isPrimary: true,
  blockedByCount: 0,
  ...over,
});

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
  localStorage.clear();
  mocks.results.mockResolvedValue([]);
  mocks.users.mockResolvedValue([]);
  mocks.summary.mockResolvedValue(emptySummary);
  mocks.transitions.mockResolvedValue({ hasGraph: false, byFromStatusId: {}, byFromStatusKey: {}, wildcard: [] });
  mocks.move.mockResolvedValue({ statusChanged: true });
  mocks.setStatus.mockResolvedValue({});
  mocks.setEstimate.mockResolvedValue({ ok: true });
  mocks.recordChildren.mockResolvedValue([]);
  mocks.recordAttachments.mockResolvedValue([]);
  mocks.recordChanges.mockResolvedValue([]);
  mocks.recordTokens.mockResolvedValue(null);
  mocks.recordGit.mockResolvedValue(null);
  mocks.recordLinks.mockResolvedValue([]);
  mocks.deleteLink.mockResolvedValue([]);
  mocks.search.mockResolvedValue([]);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  resetTaskViewScope(true);
  history.replaceState(null, '', '/');
});

describe('DevBoardView — переходы при перетаскивании, бейдж блокировки и шкала оценки', () => {
  it('Issue #153: подсвечивает запрещённые колонки, блокирует drop и спрашивает комментарий при requireComment', async () => {
    const tr: BoardStatusTransitions = {
      hasGraph: true,
      byFromStatusId: { 1: [{ toStatusId: 2, toStatusKey: 'in_progress', requireComment: true }] },
      byFromStatusKey: { new: [{ toStatusId: 2, toStatusKey: 'in_progress', requireComment: true }] },
      wildcard: [],
    };
    mocks.list.mockResolvedValue([makeBoard()]);
    mocks.cards.mockResolvedValue([makeCard()]);
    mocks.transitions.mockResolvedValue(tr);

    history.replaceState(null, '', '/#view=dev&board=10');
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevBoardView);
    app.mount(host);
    await flush();

    const cardEl = host.querySelector('article')!;
    cardEl.dispatchEvent(new Event('dragstart'));
    await nextTick();

    const colDone = host.querySelector<HTMLElement>('section[data-column-id="103"]')!;
    const colWork = host.querySelector<HTMLElement>('section[data-column-id="102"]')!;
    expect(colDone.getAttribute('data-drop-allowed')).toBe('false');
    expect(colDone.getAttribute('title')).toBe('Переход запрещён');
    expect(colDone.querySelector('[data-test="column-transition-forbidden"]')?.textContent).toContain('Переход запрещён');
    expect(colWork.getAttribute('data-drop-allowed')).toBe('true');

    // Попытка сбросить в запрещённую колонку — move НЕ вызывается
    colDone.dispatchEvent(new Event('drop'));
    await flush();
    expect(mocks.move).not.toHaveBeenCalled();

    // Перетаскиваем в разрешённую колонку с requireComment=true — открывается диалог
    cardEl.dispatchEvent(new Event('dragstart'));
    await nextTick();
    colWork.dispatchEvent(new Event('drop'));
    await flush();
    expect(mocks.move).not.toHaveBeenCalled();

    const textarea = host.querySelector<HTMLTextAreaElement>('[data-test="transition-comment-input"]')!;
    expect(textarea).toBeTruthy();
    textarea.value = 'Беру задачу в разработку';
    textarea.dispatchEvent(new Event('input'));
    await nextTick();

    const submitBtn = host.querySelector<HTMLButtonElement>('[data-test="transition-comment-submit"]')!;
    submitBtn.click();
    await flush();

    expect(mocks.move).toHaveBeenCalledTimes(1);
    expect(mocks.move).toHaveBeenCalledWith(
      501,
      102,
      expect.any(Number),
      undefined,
      expect.objectContaining({ comment: 'Беру задачу в разработку' }),
    );
  });

  it('#338: применяет всех исполнителей, блокировки и Git, сбрасывает новые фильтры для старого вида', async () => {
    mocks.list.mockResolvedValue([makeBoard()]);
    const git: BoardCard['git'] = { mr: 'opened', pipeline: null, stages: [], deployFailed: false };
    const assignedTo = (id: number) => [{ id, name: `Сотрудник ${id}` }];
    mocks.cards.mockResolvedValue([
      makeCard({ id: 501, title: 'Первая', assignees: assignedTo(7), blockedByCount: 1, git }),
      makeCard({ id: 502, title: 'Вторая', assignees: assignedTo(8), blockedByCount: 1, git }),
      makeCard({ id: 503, title: 'Без блокера', assignees: assignedTo(7), git }),
      makeCard({ id: 504, title: 'Без MR', assignees: assignedTo(7), blockedByCount: 1 }),
      makeCard({ id: 505, title: 'Чужая', assignees: assignedTo(9), blockedByCount: 1, git }),
    ]);
    history.replaceState(null, '', '/#view=dev&board=10');
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevBoardView);
    app.mount(host);
    await flush();

    const filters = () => JSON.parse(host.querySelector('[data-test="captured-filters"]')!.textContent!);
    host.querySelector<HTMLButtonElement>('[data-test="apply-full-view"]')!.click();
    await nextTick();
    expect(filters()).toMatchObject({ assigneeIds: [7, 8], blocker: 'blocked', git: 'has-mr' });
    expect(host.querySelectorAll('article')).toHaveLength(2);
    expect(host.textContent).toContain('Первая');
    expect(host.textContent).toContain('Вторая');
    host.querySelector<HTMLButtonElement>('[data-test="apply-legacy-view"]')!.click();
    await nextTick();
    expect(filters()).toMatchObject({ assigneeIds: [7], blocker: 'all', git: 'all' });
    expect(host.querySelectorAll('article')).toHaveLength(3);
    expect(host.textContent).toContain('Без блокера');
    expect(host.textContent).toContain('Без MR');
  });

  it('Issue #155, #335: показывает бейдж «Ждёт AVA-…» с подсказкой и фильтрует «Заблокированные» / «Блокирует»', async () => {
    mocks.list.mockResolvedValue([makeBoard()]);
    mocks.cards.mockResolvedValue([
      makeCard({
        id: 501, title: 'Заблокированная', blockedByCount: 2,
        blockedByTitles: ['Баг API', 'Схема БД'],
        blockedByKeys: ['AVA-61234', 'AVA-61235'],
        blockedBy: [
          { id: 61234, key: 'AVA-61234', title: 'Баг API' },
          { id: 61235, key: 'AVA-61235', title: 'Схема БД' },
        ],
        blockingCount: 0,
      }),
      makeCard({ id: 502, title: 'Блокирующая', blockedByCount: 0, blockingCount: 1 }),
      makeCard({ id: 503, title: 'Обычная', blockedByCount: 0, blockingCount: 0 }),
    ]);

    history.replaceState(null, '', '/#view=dev&board=10');
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevBoardView);
    app.mount(host);
    await flush();

    const badges = host.querySelectorAll('[data-test="card-blocked-badge"]');
    expect(badges).toHaveLength(1);
    expect(badges[0]!.textContent?.trim()).toBe('Ждёт AVA-61234 +1');
    expect(badges[0]!.getAttribute('title')).toBe('Заблокирована (2): AVA-61234 — Баг API, AVA-61235 — Схема БД');

    expect(host.querySelectorAll('article')).toHaveLength(3);

    // Фильтр «Заблокированные» оставляет только 501
    host.querySelector<HTMLButtonElement>('[data-test="filter-blocked"]')!.click();
    await nextTick();
    expect(host.querySelectorAll('article')).toHaveLength(1);
    expect(host.querySelector('article')!.textContent).toContain('Заблокированная');

    // Фильтр «Блокирует» оставляет только 502
    host.querySelector<HTMLButtonElement>('[data-test="filter-blocking"]')!.click();
    await nextTick();
    expect(host.querySelectorAll('article')).toHaveLength(1);
    expect(host.querySelector('article')!.textContent).toContain('Блокирующая');

    // Повторный клик снимает фильтр
    host.querySelector<HTMLButtonElement>('[data-test="filter-blocking"]')!.click();
    await nextTick();
    expect(host.querySelectorAll('article')).toHaveLength(3);
  });

  it('Issue #335: при переносе заблокированной карточки в «Готово» показывает предупреждение и переносит после подтверждения', async () => {
    mocks.list.mockResolvedValue([makeBoard()]);
    mocks.cards.mockResolvedValue([
      makeCard({
        id: 501, columnId: 101, title: 'Заблокированная задача',
        blockedByCount: 1, blockedByKeys: ['AVA-61234'],
        blockedBy: [{ id: 61234, key: 'AVA-61234', title: 'Починить миграцию' }],
      }),
    ]);

    history.replaceState(null, '', '/#view=dev&board=10');
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevBoardView);
    app.mount(host);
    await flush();

    const cardEl = host.querySelector('article')!;
    const colDone = host.querySelector<HTMLElement>('section[data-column-id="103"]')!;
    cardEl.dispatchEvent(new Event('dragstart'));
    await nextTick();
    colDone.dispatchEvent(new Event('drop'));
    await flush();

    // Без подтверждения перенос ещё не вызван, открыт диалог предупреждения
    expect(mocks.move).not.toHaveBeenCalled();
    const dialog = host.querySelector('[data-test="blocked-drop-dialog"]')!;
    expect(dialog.textContent).toContain('Задача заблокирована: Ждёт AVA-61234. Всё равно перенести в «Готово»?');
    expect(dialog.textContent).toContain('AVA-61234 — Починить миграцию');

    // Отмена закрывает диалог без вызова move
    host.querySelector<HTMLButtonElement>('[data-test="blocked-drop-cancel"]')!.click();
    await nextTick();
    expect(host.querySelector('[data-test="blocked-drop-dialog"]')).toBeNull();
    expect(mocks.move).not.toHaveBeenCalled();

    // Повторный drop + подтверждение вызывает move
    cardEl.dispatchEvent(new Event('dragstart'));
    await nextTick();
    colDone.dispatchEvent(new Event('drop'));
    await flush();
    host.querySelector<HTMLButtonElement>('[data-test="blocked-drop-confirm"]')!.click();
    await flush();
    expect(mocks.move).toHaveBeenCalledTimes(1);
    expect(mocks.move).toHaveBeenCalledWith(501, 103, expect.any(Number), undefined, {});
  });

  it.each([true, false])('#335: завершение с плитки спрашивает один раз, автоперенос %s', async (moveOnStatus) => {
    mocks.list.mockResolvedValue([makeBoard({ moveOnStatus })]);
    mocks.cards.mockResolvedValue([makeCard({ seq: 42, blockedByCount: 1, blockedByKeys: ['AVA-61234'] })]);
    history.replaceState(null, '', '/#view=dev&board=10');
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevBoardView);
    app.mount(host);
    await flush();
    expect(host.querySelector('article')?.textContent).toContain('AVA-501 · #42');
    const complete = host.querySelector<HTMLButtonElement>('article button[title="Выполнить задачу"]')!;
    complete.click();
    await flush();
    expect(host.querySelector('[data-test="blocked-drop-dialog"]')?.textContent).toContain('Ждёт AVA-61234');
    host.querySelector<HTMLButtonElement>('[data-test="blocked-drop-cancel"]')!.click();
    await flush();
    expect(mocks.move).not.toHaveBeenCalled();
    expect(mocks.setStatus).not.toHaveBeenCalled();
    expect(host.querySelector('[data-column-id="101"] article')).not.toBeNull();
    complete.click();
    await flush();
    host.querySelector<HTMLButtonElement>('[data-test="blocked-drop-confirm"]')!.click();
    await flush();
    expect(mocks.move).toHaveBeenCalledTimes(moveOnStatus ? 1 : 0);
    expect(mocks.setStatus).toHaveBeenCalledTimes(moveOnStatus ? 0 : 1);
    expect(host.querySelector('[data-test="blocked-drop-dialog"]')).toBeNull();
  });

  it('Issue #156: показывает оценку как M при шкале tshirt и как 3 при шкале number', async () => {
    mocks.list.mockResolvedValue([makeBoard({ estimateScale: 'tshirt' })]);
    mocks.cards.mockResolvedValue([makeCard({ estimate: 3 })]);

    history.replaceState(null, '', '/#view=dev&board=10');
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevBoardView);
    app.mount(host);
    await flush();

    const est = host.querySelector('[data-test="card-estimate"]')!;
    expect(est.textContent?.trim()).toBe('M');
    expect(est.getAttribute('title')).toBe('Оценка: M (3 оч.)');
  });

  it('#347: у читателя экспорт колонки и доски повторяет отбор по полям, Git и части номера', async () => {
    setTaskViewScope({ mode: 'user', userId: 23 });
    mocks.list.mockResolvedValue([makeBoard({ canManage: false })]);
    const sample: Partial<BoardCard> = {
      seq: 12345, severity: 'P0', component: 'api', environment: 'prod',
      git: { mr: null, pipeline: 'failed', stages: [], deployFailed: false },
    };
    mocks.cards.mockResolvedValue([
      makeCard({ ...sample, id: 1, rank: 2 }),
      makeCard({ ...sample, id: 2, rank: 1 }),
      makeCard({ ...sample, id: 3, columnId: 102 }),
      makeCard({ ...sample, id: 4, severity: 'P1' }),
      makeCard({ ...sample, id: 5, component: 'web' }),
      makeCard({ ...sample, id: 6, environment: 'test' }),
      makeCard({ ...sample, id: 7, git: undefined }),
      makeCard({ ...sample, id: 8, seq: 500 }),
    ]);
    history.replaceState(null, '', '/#view=dev&board=10');
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevBoardView);
    app.mount(host);
    await flush();

    for (const [testId, label] of [
      ['filter-severity', 'P0 — Критичный'],
      ['filter-component', 'api'],
      ['filter-environment', 'prod'],
      ['filter-git', 'Упал пайплайн'],
    ] as const) {
      await chooseOption(testId, label);
    }
    const search = host.querySelector<HTMLInputElement>('input[placeholder="Найти по названию или №"]')!;
    search.value = '234';
    search.dispatchEvent(new Event('input'));
    await nextTick();

    const selection = (key: string) => {
      const menu = host.querySelector<HTMLOutputElement>(`[data-export="${key}"]`)!;
      expect(menu.dataset.endpoint).toBe('/api/dev/export/board/10');
      expect(menu.dataset.disabled).toBe('false');
      return JSON.parse(menu.textContent!);
    };
    const scope = { taskScope: 'user', taskUserId: 23 };
    expect(selection('board')).toEqual({ ...scope, ids: [1, 2, 3] });
    expect(selection('101')).toEqual({ ...scope, columnId: 101, ids: [2, 1] });
    expect(selection('102')).toEqual({ ...scope, columnId: 102, ids: [3] });
    expect(selection('103')).toEqual({ ...scope, columnId: 103, ids: [] });
  });

  it('направление работы: пилюля на карточке и фильтр, включая «Без направления»', async () => {
    mocks.list.mockResolvedValue([makeBoard()]);
    mocks.cards.mockResolvedValue([
      makeCard({ id: 601, title: 'Вёрстка формы', discipline: 'frontend' }),
      makeCard({ id: 602, title: 'Презентация для клиента', discipline: 'management' }),
      makeCard({ id: 603, title: 'Неразобранная задача' }),
    ]);

    history.replaceState(null, '', '/#view=dev&board=10');
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevBoardView);
    app.mount(host);
    await flush();

    expect([...host.querySelectorAll('[data-test="card-discipline"]')].map((e) => e.textContent?.trim()))
      .toEqual(['Frontend', 'Management']);
    // Перенос из тегов открывает окно с предпросмотром; кнопку видит владелец и администратор.
    expect(host.querySelector('[data-test="discipline-transfer-open"]')).not.toBeNull();

    await chooseOption('filter-discipline', 'Management');
    expect(host.querySelectorAll('article')).toHaveLength(1);
    expect(host.querySelector('article')!.textContent).toContain('Презентация для клиента');

    await chooseOption('filter-discipline', 'Без направления');
    expect(host.querySelectorAll('article')).toHaveLength(1);
    expect(host.querySelector('article')!.textContent).toContain('Неразобранная задача');
    // #599: фильтр «Без направления» попадает в условия сохранённого вида, а не отбрасывается.
    expect(JSON.parse(host.querySelector('[data-test="captured-filters"]')!.textContent!).discipline).toBe('none');

    await chooseOption('filter-discipline', 'Направление: все');
    expect(host.querySelectorAll('article')).toHaveLength(3);

    // #599: применение сохранённого вида с discipline: 'none' возвращает фильтр «Без направления».
    host.querySelector<HTMLButtonElement>('[data-test="apply-no-discipline-view"]')!.click();
    await flush();
    expect(host.querySelectorAll('article')).toHaveLength(1);
    expect(host.querySelector('article')!.textContent).toContain('Неразобранная задача');
    expect(JSON.parse(host.querySelector('[data-test="captured-filters"]')!.textContent!).discipline).toBe('none');
  });

  it('Issue #338: показывает чипы серьёзности (цвет только у P0/P1), компонента, окружения, фильтры и легенду под доской', async () => {
    mocks.list.mockResolvedValue([makeBoard()]);
    mocks.cards.mockResolvedValue([
      makeCard({ id: 501, title: 'Критичный баг API', severity: 'P0', component: 'api', environment: 'prod' }),
      makeCard({ id: 502, title: 'Высокий баг Web', severity: 'P1', component: 'web', environment: 'staging' }),
      makeCard({ id: 503, title: 'Мелкая правка QA', severity: 'P3', component: 'qa', environment: 'saastest' }),
    ]);

    history.replaceState(null, '', '/#view=dev&board=10');
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevBoardView);
    app.mount(host);
    await flush();

    // Чипы серьёзности: цвет только у P0 и P1, P3 — нейтральный
    const sevP0 = host.querySelector('[data-test="card-severity"][data-severity="P0"]')!;
    const sevP1 = host.querySelector('[data-test="card-severity"][data-severity="P1"]')!;
    const sevP3 = host.querySelector('[data-test="card-severity"][data-severity="P3"]')!;
    expect(sevP0.className).toContain('bg-status-danger-bg');
    expect(sevP1.className).toContain('bg-[var(--tone-warning-bg)]');
    expect(sevP3.className).toContain('text-muted-foreground');
    expect(sevP3.className).not.toContain('danger');
    expect(sevP3.className).not.toContain('warning');
    expect(sevP3.className).not.toContain('amber');

    // Компонент и окружение отображаются на карточках
    expect([...host.querySelectorAll('[data-test="card-component"]')].map((e) => e.textContent?.trim()))
      .toEqual(['api', 'web', 'qa']);
    expect([...host.querySelectorAll('[data-test="card-environment"]')].map((e) => e.textContent?.trim()))
      .toEqual(['prod', 'staging', 'saastest']);

    // Фильтры доски: Серьёзность, Компонент, Окружение
    await chooseOption('filter-severity', 'P0 — Критичный');
    expect(host.querySelectorAll('article')).toHaveLength(1);
    expect(host.querySelector('article')!.textContent).toContain('Критичный баг API');

    await chooseOption('filter-severity', 'Серьёзность: все');

    await chooseOption('filter-component', 'web');
    expect(host.querySelectorAll('article')).toHaveLength(1);
    expect(host.querySelector('article')!.textContent).toContain('Высокий баг Web');

    await chooseOption('filter-component', 'Компонент: все');

    await chooseOption('filter-environment', 'saastest');
    expect(host.querySelectorAll('article')).toHaveLength(1);
    expect(host.querySelector('article')!.textContent).toContain('Мелкая правка QA');

    // Легенда под доской: по умолчанию скрыта за кнопкой «?», по клику объясняет P0/P1/P2–P3, связи и GitLab
    expect(host.querySelector('[data-test="board-legend"]')).toBeNull();
    const openLegendBtn = host.querySelector<HTMLButtonElement>('[data-test="board-legend-toggle"]')!;
    expect(openLegendBtn.getAttribute('aria-expanded')).toBe('false');
    openLegendBtn.click();
    await nextTick();

    const legend = host.querySelector('[data-test="board-legend"]')!;
    expect(legend.textContent).toContain('P0');
    expect(legend.textContent).toContain('P1');
    expect(legend.textContent).toContain('P2–P3');
    expect(legend.textContent).toContain('Ждёт AVA-…');
    expect(legend.textContent).toContain('Блокирует N');
    expect(legend.textContent).toContain('Сбой выкладки');

    const legendToggle = host.querySelector<HTMLButtonElement>('[data-test="board-legend-toggle"]')!;
    expect(legendToggle.getAttribute('aria-expanded')).toBe('true');
    legendToggle.click();
    await nextTick();
    expect(host.querySelector<HTMLButtonElement>('[data-test="board-legend-toggle"]')!.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('[data-test="legend-severity"]')).toBeNull();
  });
});

describe('DevTaskPanel — связи задач и пикер оценки по шкале доски', () => {
  it('#335: при переносе из карточки показывает только открытые блокеры, отмена сохраняет колонку', async () => {
    mocks.record.mockResolvedValue({
      id: 601, title: 'Проверка', data: {}, actions: [], assignees: [], statusKey: 'new',
      locations: [{ boardId: 10, boardName: 'Спринт 1', columnId: 101, columnName: 'Бэклог', isPrimary: true }],
    });
    mocks.list.mockResolvedValue([makeBoard()]);
    mocks.recordLinks.mockResolvedValue([
      { id: 1, kind: 'blocks', dir: 'in', otherId: 602, otherTitle: 'Ждём', otherOpen: true },
      { id: 2, kind: 'depends', dir: 'out', otherId: 602, otherTitle: 'Ждём', otherOpen: true },
      { id: 3, kind: 'depends', dir: 'out', otherId: 603, otherTitle: 'Дубль', otherOpen: false },
      { id: 4, kind: 'blocks', dir: 'out', otherId: 604, otherTitle: 'Зависимая', otherOpen: true },
    ]);
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevTaskPanel, { recordId: 601 });
    app.mount(host);
    await flush();
    expect(selectText('placement-column')).toBe('Бэклог');
    for (const action of ['cancel', 'confirm']) {
      await chooseOption('placement-column', 'Готово');
      await flush();
      const dialog = host.querySelector('[data-test="blocked-drop-dialog"]')!;
      expect(dialog.textContent).toContain('Ждёт AVA-602');
      expect(dialog.querySelectorAll('li')).toHaveLength(1);
      expect(mocks.move).not.toHaveBeenCalled();
      host.querySelector<HTMLButtonElement>(`[data-test="blocked-drop-${action}"]`)!.click();
      await flush();
      if (action === 'cancel') expect(selectText('placement-column')).toBe('Бэклог');
    }
    expect(mocks.move).toHaveBeenCalledOnce();
    expect(mocks.move).toHaveBeenCalledWith(601, 103, undefined, 10, {});
  });

  it('Issue #155: отображает связи задачи и позволяет удалить явную связь', async () => {
    mocks.record.mockResolvedValue({
      id: 601, title: 'Задача с блокером', data: {}, actions: [], assignees: [],
      statusKey: 'new', locations: [{ boardId: 10, columnId: 101, isPrimary: true }],
    });
    mocks.list.mockResolvedValue([makeBoard()]);
    mocks.recordLinks.mockResolvedValue([
      {
        id: 77, fromId: 602, toId: 601, kind: 'blocks', otherId: 602, dir: 'in',
        otherTitle: 'Критичный баг', otherTypeKey: 'task', otherStatusKey: 'in_progress', otherStatusName: 'В работе',
      },
    ]);

    const onUpdated = vi.fn();
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevTaskPanel, { recordId: 601, onUpdated });
    app.mount(host);
    await flush();

    const list = host.querySelector('[data-test="panel-links-list"]')!;
    expect(list.textContent).toContain('Заблокирована');
    expect(list.textContent).toContain('#602 Критичный баг');

    const delBtn = list.querySelector<HTMLButtonElement>('button[title="Удалить связь"]')!;
    delBtn.click();
    await flush();

    expect(mocks.deleteLink).toHaveBeenCalledWith(77);
    expect(onUpdated).toHaveBeenCalledWith(601);
  });

  it('Issue #156: показывает пикер XS–XL при шкале доски tshirt и сохраняет числовое значение', async () => {
    mocks.record.mockResolvedValue({
      id: 601, title: 'Оцениваемая задача', data: { estimate: 2 }, actions: [], assignees: [],
      statusKey: 'new', locations: [{ boardId: 10, columnId: 101, isPrimary: true }],
    });
    mocks.list.mockResolvedValue([makeBoard({ estimateScale: 'tshirt' })]);

    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevTaskPanel, { recordId: 601 });
    app.mount(host);
    await flush();

    const options = [...host.querySelectorAll<HTMLButtonElement>('[data-test="estimate-option"]')];
    expect(options.map((b) => b.textContent?.trim())).toEqual(['XS', 'S', 'M', 'L', 'XL']);

    const btnL = options.find((b) => b.textContent?.trim() === 'L')!;
    btnL.click();
    await flush();

    expect(mocks.setEstimate).toHaveBeenCalledWith(601, 5);
  });
});
