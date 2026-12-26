// @vitest-environment happy-dom
// Экран «Спринт» на доске (GitLab #391): шапка сходится с карточками, отборы,
// фильтры под одной кнопкой, новая задача сразу в спринте, «Поток» не тронут.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import type { Board, BoardCard, BoardSprint } from '../api';

vi.hoisted(() => {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k), clear: () => data.clear(),
  } });
});
const m = vi.hoisted(() => ({
  boards: vi.fn(), cards: vi.fn(), summary: vi.fn(), update: vi.fn(), sprints: vi.fn(), facts: vi.fn(), assign: vi.fn(), start: vi.fn(),
  error: vi.fn(), openForm: vi.fn(),
}));
vi.mock('../api', () => ({
  api: {
    boards: {
      list: m.boards, cards: m.cards, summary: m.summary, update: m.update, results: () => Promise.resolve([]),
      transitions: () => Promise.resolve({ hasGraph: false, byFromStatusId: {}, byFromStatusKey: {}, wildcard: [] }),
    },
    devSprints: { list: m.sprints, facts: m.facts, assignRecords: m.assign, start: m.start },
    users: () => Promise.resolve([]),
  },
}));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: m.error, info: vi.fn() } }));
vi.mock('../auth', () => ({ currentUser: { value: { id: 7, role: 'admin', isStaff: true } } }));
vi.mock('../tags', () => ({ tagStyle: () => ({}), loadTags: vi.fn() }));
vi.mock('../ui-prefs', () => ({ saveUiPrefs: vi.fn() }));
vi.mock('../composables/useVisiblePolling', () => ({ useVisiblePolling: vi.fn() }));
vi.mock('./DevSprintClose.vue', () => ({ default: { props: ['open'], render(this: { open: boolean }) { return this.open ? h('div', { 'data-test': 'close-window' }) : null; } } }));
vi.mock('./DevBoardSettings.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevBoardAutomation.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevSprintPanel.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevAddCard.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevExportMenu.vue', () => ({ default: { render: () => h('span', { 'data-test': 'export' }) } }));
vi.mock('./DevBoardSavedViews.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevQuickCard.vue', () => ({
  default: defineComponent({
    props: ['columnId'], emits: ['created'],
    setup(props, { emit, expose }) {
      expose({ openForm: () => m.openForm(props.columnId) });
      return () => h('button', { 'data-test': `quick-${props.columnId}`, onClick: () => emit('created', 9) });
    },
  }),
}));
const inline = vi.hoisted(() => async () => {
  const { defineComponent: dc, h: hh } = await import('vue');
  const pass = dc({ setup: (_p, { slots }) => () => hh('div', slots.default?.()) });
  const item = dc({ emits: ['select'], setup: (_p, { slots, emit }) => () => hh('button', { onClick: (e: Event) => emit('select', e) }, slots.default?.()) });
  return { pass, item };
});
vi.mock('@/components/ui/dropdown-menu', async () => {
  const { pass, item } = await inline();
  return { DropdownMenu: pass, DropdownMenuTrigger: pass, DropdownMenuContent: pass, DropdownMenuLabel: pass, DropdownMenuSeparator: pass, DropdownMenuItem: item };
});
vi.mock('@/components/ui/popover', async () => {
  const { pass } = await inline();
  return { Popover: pass, PopoverTrigger: pass, PopoverContent: pass };
});
vi.mock('@/components/ui/dialog', async () => {
  const { pass } = await inline();
  const Dialog = defineComponent({ props: { open: Boolean }, setup: (p, { slots }) => () => (p.open ? h('div', slots.default?.()) : null) });
  return { Dialog, DialogContent: pass, DialogHeader: pass, DialogTitle: pass, DialogFooter: pass, DialogDescription: pass };
});

import { chooseOption } from './dev-select.test-helper';
import { resetTaskViewScope, setTaskScopeArea, setTaskViewScope } from '../tasks/task-view-scope';
import DevBoardView from './DevBoardView.vue';

const iso = (shift: number): string => {
  const d = new Date(Date.now() + shift * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const board = (over: Partial<Board> = {}): Board => ({
  id: 10, projectId: null, projectName: null, name: 'Портал', kind: 'standard', startsOn: null, endsOn: null, goal: null, capacity: null,
  position: 0, closedAt: null, moveOnStatus: true, estimateScale: 'number', cardCount: 4, totalCount: 4, canManage: true,
  columns: [
    { id: 101, name: 'Бэклог', color: null, position: 0, statusKey: 'new', stage: 'backlog', wipLimit: null, wipMinutes: null },
    { id: 102, name: 'В работе', color: null, position: 1, statusKey: 'in_progress', stage: 'active', wipLimit: 6, wipMinutes: null },
    { id: 103, name: 'Готово', color: null, position: 2, statusKey: 'done', stage: 'done', wipLimit: null, wipMinutes: null },
  ], ...over,
} as Board);
const card = (id: number, over: Partial<BoardCard> = {}): BoardCard => ({
  id, columnId: 102, rank: id, title: `Задача ${id}`, seq: id, typeKey: 'task', statusKey: 'in_progress', statusName: 'В работе', statusActive: true,
  dueAt: null, estimate: null, priority: null, frozen: false, subtasks: 0, subtasksDone: 0, subtaskPreview: [], parentId: null, assignees: [],
  tags: [], ttype: null, canChange: true, isPrimary: true, blockedByCount: 0, ...over,
} as BoardCard);
const cards = [
  card(1, { estimate: 5, columnId: 103, statusKey: 'done', statusActive: false, assignees: [{ id: 7, name: 'Анна' }] }),
  card(2, { estimate: 8, blockedByCount: 1, tags: ['вход'], assignees: [{ id: 8, name: 'Борис' }] }),
  card(3, { estimate: 3, severity: 'P0' as BoardCard['severity'] }),
  card(4, { estimate: 100 }),
];
const sprint = (over: Partial<BoardSprint> = {}): BoardSprint => ({
  id: 24, boardId: 10, name: 'Спринт 24', goal: 'Вход по ключу', startsOn: iso(-7), endsOn: iso(1), capacity: 20, state: 'active',
  startedAt: '2026-12-01T09:00:00Z', closedAt: null, goalAchieved: null, retrospective: '', summary: {}, createdBy: 1, createdAt: '', updatedAt: '',
  totalTasks: 3, doneTasks: 1, openTasks: 2, totalEstimate: 16, doneEstimate: 5, recordIds: [1, 2, 3], lateRecordIds: [3], ...over,
} as BoardSprint);

let app: App | null = null;
let host: HTMLDivElement;
const $ = <T extends HTMLElement = HTMLElement>(key: string): T | null => host.querySelector<T>(`[data-test="${key}"]`);
const flush = async (): Promise<void> => { for (let i = 0; i < 6; i += 1) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
const click = async (key: string): Promise<void> => { $(key)!.click(); await flush(); };
const shown = (): string[] => [...host.querySelectorAll('article')].map((a) => /Задача \d/.exec(a.textContent!)![0]);
async function mount(): Promise<void> {
  history.replaceState(null, '', '/#view=dev&board=10');
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(DevBoardView);
  app.mount(host);
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  setTaskScopeArea('dev');
  m.boards.mockResolvedValue([board()]);
  m.cards.mockResolvedValue(cards);
  m.summary.mockResolvedValue({ totalPoints: 0, donePoints: 0, totalCards: 0, doneCards: 0, unestimated: 0, startsOn: null, endsOn: null, burn: [], closing: null });
  m.sprints.mockResolvedValue([sprint()]);
  m.facts.mockResolvedValue({ velocity: { points: 20, sprints: 2, perDay: 2 }, returns: [{ recordId: 2, count: 2 }] });
});
afterEach(() => { app?.unmount(); app = null; host.remove(); resetTaskViewScope(true); history.replaceState(null, '', '/'); });

it('открывает идущий спринт: сумма очков карточек сходится с шапкой, прогноз и угроза — по скорости', async () => {
  await mount();
  expect(shown().sort()).toEqual(['Задача 1', 'Задача 2', 'Задача 3']);
  // 5 + 8 + 3 = 16; осталось два дня по 2 очка: 5 + 4 = 9, из 11 открытых не успеваем 7.
  expect($('sprint-progress')!.textContent).toContain('Сделано 5 из 16 очков');
  expect($('sprint-notes')!.textContent).toBe('ёмкость 20 · по скорости успеваем 9');
  expect($('sprint-at-risk')!.textContent).toContain('7 очков под угрозой');
  expect($('sprint-subtitle')!.textContent).toContain('Цель: Вход по ключу');
  expect([...host.querySelectorAll('[data-test="column-meaning"]')].map((e) => e.textContent)).toContain('значит: в работе · лимит 6');
  expect($('card-late-badge')!.closest('article')!.textContent).toContain('Задача 3');
  expect($('card-returned-badge')!.textContent).toContain('возврат 2');
  expect(m.facts).toHaveBeenCalledTimes(1);
});

it('быстрые отборы и фильтры сужают карточки, а шапку не меняют', async () => {
  await mount();
  const chips = [...host.querySelectorAll('[data-test^="sprint-chip-"]')].map((c) => c.textContent);
  expect(chips).toEqual(['Все · 3', 'Мои · 1', 'Заблокированы · 1', 'Возвраты · 1', 'Вне плана · 1', 'Без исполнителя · 1']);
  for (const [key, title] of [['mine', 'Задача 1'], ['blocked', 'Задача 2'], ['returned', 'Задача 2'], ['late', 'Задача 3'], ['unassigned', 'Задача 3']] as const) {
    await click(`sprint-chip-${key}`);
    expect(shown()).toEqual([title]);
  }
  expect($('sprint-hidden')!.textContent).toBe('скрыто: 2');
  expect($('sprint-progress')!.textContent).toContain('Сделано 5 из 16 очков');
  await click('sprint-chip-all');

  await chooseOption('filter-tag', 'вход');
  await flush();
  expect(shown()).toEqual(['Задача 2']);
  expect($('sprint-filters')!.textContent).toContain('Фильтры · 1');
  await click('sprint-filters-reset');
  expect(shown()).toHaveLength(3);
  // Ни один прежний фильтр доски не пропал.
  for (const key of ['overdue', 'blocking', 'severity', 'component', 'environment', 'discipline']) expect($(`filter-${key}`)).toBeTruthy();
});

it('«Доска ▾» показывает все карточки и карточки вне спринта', async () => {
  await mount();
  await click('sprint-pick-all');
  expect(shown()).toHaveLength(4);
  expect($('sprint-progress')).toBeNull();
  await click('sprint-pick-backlog');
  expect(shown()).toEqual(['Задача 4']);
});

it('новая задача раскрывает форму рабочей колонки и сразу попадает в открытый спринт', async () => {
  await mount();
  await click('sprint-new-task');
  expect(m.openForm).toHaveBeenCalledWith(102);
  await click('quick-102');
  expect(m.assign).toHaveBeenCalledWith(10, 24, [9]);
  await click('sprint-pick-all');
  m.assign.mockClear();
  await click('quick-102');
  expect(m.assign).not.toHaveBeenCalled();
});

it('идущий спринт без цели и ёмкости работает и просит дозаполнить; неудачный запрос скорости не прячет карточки', async () => {
  m.sprints.mockResolvedValue([sprint({ goal: '', capacity: null })]);
  m.facts.mockRejectedValueOnce(new Error('сеть'));
  await mount();
  expect(shown()).toHaveLength(3);
  expect($('sprint-missing')!.textContent).toContain('У спринта не заполнено: цель, ёмкость');
  expect($('sprint-chip-returned')).toBeNull();
  expect($('sprint-progress')!.textContent).toContain('Скорость и возвраты не загрузились');
  [...host.querySelectorAll('button')].find((b) => b.textContent === 'Повторить')!.click();
  await flush();
  expect($('sprint-chip-returned')).toBeTruthy();
  await click('sprint-fill');
  expect($('sprint-create-dialog')).toBeTruthy();
});

it('«Заполнить» у запланированного спринта работает и тогда, когда другой уже идёт', async () => {
  m.sprints.mockResolvedValue([sprint(), sprint({ id: 25, name: 'Спринт 25', state: 'planned', goal: '', capacity: null, startedAt: null, recordIds: [4], lateRecordIds: [] })]);
  await mount();
  await click('sprint-pick-25');
  expect(shown()).toEqual(['Задача 4']);
  expect($('sprint-start')).toBeNull();
  expect($('sprint-close')).toBeNull();
  await click('sprint-fill');
  expect($<HTMLInputElement>('sprint-create-name')!.value).toBe('Спринт 25');
});

it('карточки сужены «Чьими задачами» — про весь спринт шапка не судит', async () => {
  setTaskViewScope({ mode: 'mine' });
  await mount();
  expect($('sprint-notes')!.textContent).toBe('только выбранные задачи, не весь спринт');
  expect($('sprint-at-risk')).toBeNull();
});

it('доска-спринт прежнего образца открывается тем же экраном, без отбора «Вне плана»', async () => {
  m.boards.mockResolvedValue([board({ projectId: 5, projectName: 'Портал', kind: 'sprint', name: 'Рывок', startsOn: iso(-7), endsOn: iso(1), goal: 'Цель', capacity: 200 })]);
  m.facts.mockResolvedValue({ velocity: null, returns: [] });
  await mount();
  expect($('sprint-progress')!.textContent).toContain('Сделано 5 из 116 очков');
  expect($('sprint-chip-late')).toBeNull();
  expect($('sprint-notes')!.textContent).toContain('прогноз появится после первого закрытого спринта с очками');
  expect(m.sprints).not.toHaveBeenCalled();
  await click('sprint-close');
  expect($('close-window')).toBeTruthy();
});

it('доска без спринтов остаётся с прежней шапкой и не рисует пустую полосу спринтов', async () => {
  m.sprints.mockResolvedValue([]);
  await mount();
  expect($('sprint-header')).toBeNull();
  expect(shown()).toHaveLength(4);
  expect(m.facts).not.toHaveBeenCalled();
  expect($('board-sprints-bar')).toBeNull();
  expect($('toolbar-sprint-create-btn')).toBeTruthy();
});

it('мобильная полоса колонок канбана прокручивает по горизонтали и сбрасывается при смене вида (#402)', async () => {
  await mount();
  const strip = $('board-mobile-columns')!;
  expect(strip).not.toBeNull();
  expect($('board-mobile-col-101')!.getAttribute('aria-pressed')).toBe('true');
  expect($('board-mobile-col-102')!.textContent).toContain('В работе');
  expect($('board-mobile-col-102')!.textContent).toContain('2');
  const colSection = host.querySelector<HTMLElement>('[data-column-id="103"]')!;
  const container = colSection.parentElement!;
  const scrollTo = vi.fn();
  container.scrollTo = scrollTo;
  vi.spyOn(container, 'getBoundingClientRect').mockReturnValue(new DOMRect(12, 0, 366, 400));
  vi.spyOn(colSection, 'getBoundingClientRect').mockReturnValue(new DOMRect(568, 0, 268, 400));
  await click('board-mobile-col-103');
  expect($('board-mobile-col-103')!.getAttribute('aria-pressed')).toBe('true');
  expect($('board-mobile-col-101')!.getAttribute('aria-pressed')).toBe('false');
  expect(scrollTo).toHaveBeenCalledWith({ left: 556, behavior: 'smooth' });

  // Переключение в «Список» и обратно в «Доски» сбрасывает активную мобильную колонку к первой
  [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Список')!.click();
  await flush();
  expect($('board-mobile-columns')).toBeNull();
  [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Доски')!.click();
  await flush();
  expect($('board-mobile-col-101')!.getAttribute('aria-pressed')).toBe('true');
  expect($('board-mobile-col-103')!.getAttribute('aria-pressed')).toBe('false');
});
