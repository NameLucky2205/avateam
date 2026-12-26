// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import type { Board, BoardCard, BoardSummary } from '../api';

/**
 * Доска «Разработки» и адрес: QA-аудит 21.10.2026 (GitLab #135–#138, #145, #152).
 *
 * Логика выбора лежит в чистых модулях (board-start, board-groups,
 * board-colors) и проверена там; здесь — что экран ею действительно
 * пользуется: не подменяет ссылку, слышит правку адреса, пишет вкладку.
 */
// Хранилище — в памяти: у Node своё localStorage без файла, и оно не работает.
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
const { list, results, cards, summary, users, removeCard, confirmAction } = vi.hoisted(() => ({
  list: vi.fn(), results: vi.fn(), cards: vi.fn(), summary: vi.fn(), users: vi.fn(), removeCard: vi.fn(), confirmAction: vi.fn(),
}));
vi.mock('../api', () => ({ api: { boards: { list, results, cards, summary, removeCard }, users } }));
vi.mock('@/lib/action-help', () => ({ confirmAction }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('../tags', () => ({ tagStyle: () => ({}), loadTags: vi.fn() }));
vi.mock('../ui-prefs', () => ({ saveUiPrefs: vi.fn() }));
vi.mock('../composables/useVisiblePolling', () => ({ useVisiblePolling: vi.fn() }));

/** Соседние экраны и диалоги — заглушки с меткой: проверяем, какой показан, а не их содержимое. */
vi.mock('./DevReports.vue', () => ({ default: defineComponent({ render: () => h('div', 'ЭКРАН-ОТЧЁТЫ') }) }));
// «Проекты»: проверяем переходы раздела, поэтому сразу показываем вид «Аналитика»; сама сводка — в DevProjectsScreen.test.ts.
vi.mock('./DevProjectsScreen.vue', () => ({ default: defineComponent({
  setup: (_p, { slots }) => () => h('div', slots.analytics?.({ openId: null })),
}) }));
vi.mock('./DevProjects.vue', () => ({ default: defineComponent({
  props: { boards: { type: Array, required: true } },
  emits: ['open-board'],
  setup(props, { emit }) {
    return () => h('div', (props.boards as Board[]).map(b =>
      h('button', { onClick: () => emit('open-board', b.id, b.projectId) }, 'Открыть ' + b.name)));
  },
}) }));
vi.mock('./DevMyWork.vue', () => ({ default: defineComponent({ render: () => h('div', 'ЭКРАН-МОИ') }) }));
vi.mock('./DevIntakeView.vue', () => ({ default: defineComponent({ render: () => h('div', 'ЭКРАН-ВХОДЯЩИЕ') }) }));
vi.mock('./DevWiki.vue', () => ({ default: defineComponent({ render: () => h('div', 'ЭКРАН-ВИКИ') }) }));
vi.mock('./DevBoardCreate.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevProjectDialog.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevBoardSettings.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevBoardAutomation.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevAddCard.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevVelocity.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevSprintClose.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevBoardSavedViews.vue', () => ({ default: { render: () => null } }));
vi.mock('./DevBoardList.vue', () => ({ default: { render: () => null } }));
// Меню — без порталов и без содержимого: в этих проверках оно не участвует.
vi.mock('@/components/ui/dropdown-menu', () => {
  const pass = defineComponent({ setup: (_p, { slots }) => () => h('div', slots.default?.()) });
  const none = defineComponent({ render: () => null });
  return {
    DropdownMenu: pass, DropdownMenuTrigger: pass, DropdownMenuContent: none,
    DropdownMenuLabel: none, DropdownMenuSeparator: none, DropdownMenuItem: none,
  };
});

import { currentUser } from '../auth';
import DevBoardView from './DevBoardView.vue';

const CLOSED_AT = '2026-10-21T02:00:00.000Z';
const board = (over: Partial<Board>): Board => ({
  id: 1, projectId: null, projectName: null, name: 'Доска', kind: 'standard',
  startsOn: null, endsOn: null, goal: null, position: 0, closedAt: null,
  moveOnStatus: false, cardCount: 0, totalCount: 0,
  columns: [
    { id: 10, name: 'В работе', color: null, position: 0, statusKey: null, stage: 'active', wipLimit: null, wipMinutes: null },
    { id: 11, name: 'Готово', color: null, position: 1, statusKey: 'done', stage: 'done', wipLimit: null, wipMinutes: null },
  ],
  ...over,
});
const emptySummary: BoardSummary = {
  totalPoints: 0, donePoints: 0, totalCards: 0, doneCards: 0, unestimated: 0,
  startsOn: null, endsOn: null, burn: [], closing: null,
};
const card = (over: Partial<BoardCard>): BoardCard => ({
  id: 501, columnId: 11, rank: 1, title: 'Готовая задача', seq: 501, typeKey: 'task',
  statusKey: 'done', statusName: 'Выполнена', statusActive: false,
  dueAt: '2026-05-19T09:00:00.000Z', estimate: null, priority: null, frozen: false,
  subtasks: 0, subtasksDone: 0, subtaskPreview: [], parentId: null, assignees: [], tags: [],
  ttype: null, canChange: true,
  ...over,
} as BoardCard);

let app: App | null = null;
let host: HTMLDivElement;
const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); }
};

async function mount(hash: string): Promise<void> {
  history.replaceState(null, '', `/${hash}`);
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp(DevBoardView);
  app.mount(host);
  await flush();
}

/** Адрес поменял человек: браузер шлёт hashchange (свои правки — replaceState, без события). */
async function typeHash(hash: string): Promise<void> {
  history.replaceState(null, '', `/${hash}`);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await flush();
}

const text = (): string => host.textContent ?? '';
const tab = (label: string): HTMLButtonElement | undefined => [...host.querySelectorAll<HTMLButtonElement>('button')]
  .find((b) => b.textContent?.trim() === label);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  results.mockResolvedValue([]);
  users.mockResolvedValue([]);
  summary.mockResolvedValue(emptySummary);
  cards.mockResolvedValue([]);
  removeCard.mockResolvedValue({ keptProject: null });
  confirmAction.mockResolvedValue(true);
});

afterEach(() => {
  app?.unmount();
  app = null;
  currentUser.value = null;
  host?.remove();
  history.replaceState(null, '', '/');
});

it('после 503 предлагает повторить, пустой список показывает только после успеха', async () => {
  list.mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce([]);
  await mount('#view=dev');
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('503');
  expect(text()).not.toContain('Досок пока нет');
  expect(text()).not.toContain('Открытых досок нет');
  expect(tab('Создать доску')).toBeUndefined();
  expect(tab('Моя работа')).toBeDefined();
  tab('Повторить')!.click(); await flush();
  expect(text()).toContain('Досок пока нет');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

describe('ссылка на доску', () => {
  it('восстанавливает черновик только на исходной доске при переходе по ссылке (#158)', async () => {
    currentUser.value = { id: 7, role: 'member', login: 'qa', name: 'Пользователь' };
    list.mockResolvedValue([
      board({ id: 160, projectId: 12, name: 'Первая' }),
      board({ id: 161, projectId: 13, name: 'Вторая' }),
    ]);
    await mount('#view=dev&board=160');
    tab('Задача')!.click(); await nextTick();
    const input = host.querySelector('textarea')!;
    input.value = 'Правка первой доски';
    input.dispatchEvent(new Event('input'));
    expect(localStorage.getItem('avateam.dev.quick-card.v1.7.12.160.10')).toBe(input.value);
    await typeHash('#view=dev&board=161');
    expect(tab('Задача · Черновик')).toBeUndefined();
    await typeHash('#view=dev&board=160');
    tab('Задача · Черновик')!.click(); await nextTick();
    expect(host.querySelector('textarea')!.value).toBe('Правка первой доски');
  });

  it('недоступная доска — «не найдена», адрес прежний, другая доска не подставляется (GitLab #135)', async () => {
    list.mockResolvedValue([board({ id: 1, name: 'Разработка — спринт 1' }), board({ id: 160, name: 'Тест доска' })]);
    localStorage.setItem('avateam.dev.last-board', '160');
    await mount('#view=dev&board=18');
    expect(text()).toContain('Доска #18 не найдена или у вас нет к ней доступа');
    expect(window.location.hash).toContain('board=18');
    expect(cards).not.toHaveBeenCalled();
  });

  it('«Открыть мою доску» уводит со ссылки и пишет в адрес открытую доску', async () => {
    list.mockResolvedValue([board({ id: 160, name: 'Тест доска' })]);
    await mount('#view=dev&board=18');
    tab('Открыть мою доску')!.click();
    await flush();
    expect(cards).toHaveBeenCalledWith(160);
    expect(window.location.hash).toContain('board=160');
  });

  it('смена #board= в адресе без перезагрузки открывает другую доску (GitLab #136)', async () => {
    list.mockResolvedValue([board({ id: 160, name: 'Тест доска' }), board({ id: 161, name: 'Вторая доска' })]);
    await mount('#view=dev&board=160');
    expect(cards).toHaveBeenLastCalledWith(160);
    await typeHash('#view=dev&board=161');
    expect(cards).toHaveBeenLastCalledWith(161);
    expect(text()).toContain('Вторая доска');
  });

  it('возврат к #view=dev из закрытого спринта открывает рабочую доску (GitLab #137)', async () => {
    list.mockResolvedValue([
      board({ id: 18, name: 'Закрытый спринт', closedAt: CLOSED_AT }),
      board({ id: 104, name: 'Рабочая доска' }),
    ]);
    await mount('#view=dev&board=18');
    expect(cards).toHaveBeenLastCalledWith(18);
    await typeHash('#view=dev');
    expect(cards).toHaveBeenLastCalledWith(104);
    expect(window.location.hash).toContain('board=104');
    expect(text()).toContain('Рабочая доска');
  });

  it('без ссылки последняя закрытая не открывается — открывается рабочая (GitLab #137)', async () => {
    list.mockResolvedValue([
      board({ id: 18, name: 'Релиз 3.0.0', closedAt: CLOSED_AT }),
      board({ id: 104, name: 'сентябрь 2026' }),
    ]);
    localStorage.setItem('avateam.dev.last-board', '18');
    await mount('#view=dev');
    expect(cards).toHaveBeenCalledWith(104);
    expect(cards).not.toHaveBeenCalledWith(18);
    expect(window.location.hash).toContain('board=104');
  });
});

describe('ссылка на доску, когда досок не видно вовсе (GitLab #135)', () => {
  it('«не найдена», а не «Досок пока нет»; адрес не переписан', async () => {
    list.mockResolvedValue([]);
    await mount('#view=dev&board=18');
    expect(text()).toContain('Доска #18 не найдена или у вас нет к ней доступа');
    expect(text()).not.toContain('Досок пока нет');
    expect(location.hash).toContain('board=18');
  });
});

describe('закрытые доски — в «Архиве», а не в списке проекта (GitLab #138)', () => {
  it('в столбике досок проекта закрытой нет, в архиве есть, из архива есть «Назад»', async () => {
    list.mockResolvedValue([
      board({ id: 104, name: 'сентябрь 2026', projectId: 9, projectName: 'Платформа' }),
      board({ id: 18, name: 'Релиз 3.0.0', projectId: 9, projectName: 'Платформа', closedAt: CLOSED_AT }),
    ]);
    await mount('#view=dev&board=104');
    const boardButtons = (): string[] => [...host.querySelectorAll<HTMLButtonElement>('aside button')]
      .map((b) => b.textContent ?? '');
    expect(boardButtons().some((t) => t.includes('Релиз 3.0.0'))).toBe(false);

    [...host.querySelectorAll<HTMLButtonElement>('aside button')].find((b) => b.textContent?.includes('Архив'))!.click();
    await flush();
    expect(boardButtons().some((t) => t.includes('Релиз 3.0.0'))).toBe(true);
    expect(text()).toContain('Архив: закрытые доски');
    await typeHash('#view=dev&board=18');
    expect(cards).toHaveBeenLastCalledWith(18);

    tab('Назад')!.click();
    await flush();
    expect(boardButtons().some((t) => t.includes('Релиз 3.0.0'))).toBe(false);
    expect(boardButtons().some((t) => t.includes('сентябрь 2026'))).toBe(true);
    expect(cards).toHaveBeenLastCalledWith(104);
    expect(window.location.hash).toContain('board=104');
  });
});

describe('закрытая доска говорит, чем закончилась (GitLab #139)', () => {
  it('вместо пустоты — итог, счёт задач и куда они ушли', async () => {
    list.mockResolvedValue([
      board({ id: 18, name: 'Релиз 3.0.0', closedAt: CLOSED_AT, totalCount: 103 }),
      board({ id: 34, name: 'Спринт 2' }),
    ]);
    summary.mockResolvedValue({
      ...emptySummary, totalCards: 103, doneCards: 103,
      closing: { closedAt: CLOSED_AT, result: null, openCards: 0, cancelledCards: 3, movedTo: [{ boardId: 34, name: 'Спринт 2', cards: 2 }] },
    });
    await mount('#view=dev&board=18');
    expect(text()).toContain('Итог спринта не записан');
    expect(text()).toContain('Сейчас на доске задач: 103 — выполнено 100, отменено 3, открыто 0.');
    expect(text()).not.toContain('в скорость команды уже вошёл');
    tab('«Спринт 2» — 2')!.click();
    await flush();
    expect(cards).toHaveBeenLastCalledWith(34);
  });
});

describe('сводка — только там, где её показывают (аудит 22.10.2026)', () => {
  it('обычная открытая доска сводку не запрашивает, спринт — запрашивает', async () => {
    list.mockResolvedValue([
      board({ id: 104, name: 'сентябрь 2026' }),
      board({ id: 105, name: 'Спринт 5', kind: 'sprint' }),
    ]);
    await mount('#view=dev&board=104');
    expect(cards).toHaveBeenLastCalledWith(104);
    expect(summary).not.toHaveBeenCalled();
    summary.mockResolvedValue({
      ...emptySummary, totalCards: 2, doneCards: 2, totalPoints: 8, donePoints: 8,
      burn: [{ date: '2026-10-01', done: 0 }, { date: '2026-10-02', done: 4 }],
    });
    await typeHash('#view=dev&board=105');
    expect(cards).toHaveBeenLastCalledWith(105);
    expect(summary).toHaveBeenLastCalledWith(105);
    const toggle = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('график сгорания'))!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.click(); await flush();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const graph = (label: string) => host.querySelector(`svg[aria-label="${label}"] path`)?.getAttribute('d');
    expect(graph('Оставшиеся очки спринта по дням')).toBe('M0.0,0.0 L560.0,60.0');
    expect(host.textContent).toContain('По журналу переносов · 4 оч.');
    tab('Выполнено')!.click(); await flush();
    expect(graph('Выполненные очки спринта по дням')).toBe('M0.0,120.0 L560.0,60.0');
  });
});

describe('срок выполненной задачи (GitLab #152)', () => {
  it('у выполненной карточки с давно прошедшим сроком дата не красная', async () => {
    list.mockResolvedValue([board({ id: 18, name: 'Релиз 3.0.0', closedAt: CLOSED_AT })]);
    cards.mockResolvedValue([card({})]);
    await mount('#view=dev&board=18');
    const date = [...host.querySelectorAll('article span')].find((s) => s.textContent?.includes('2026'));
    expect(date).toBeTruthy();
    expect(date!.className).not.toContain('text-destructive');
  });

  it('фильтр «Просроченные» не показывает выполненные со старым сроком', async () => {
    list.mockResolvedValue([board({ id: 104, name: 'сентябрь 2026' })]);
    cards.mockResolvedValue([
      card({}),
      card({ id: 502, seq: 502, title: 'Открытая просроченная', columnId: 10, statusKey: 'in_progress', statusName: 'В работе', statusActive: true }),
    ]);
    await mount('#view=dev&board=104');
    tab('Просроченные')!.click();
    await flush();
    const titles = [...host.querySelectorAll('article')].map((a) => a.textContent ?? '');
    expect(titles.some((t) => t.includes('Открытая просроченная'))).toBe(true);
    expect(titles.some((t) => t.includes('Готовая задача'))).toBe(false);
  });

  it('у открытой с прошедшим днём срока — красная', async () => {
    list.mockResolvedValue([board({ id: 104, name: 'сентябрь 2026' })]);
    cards.mockResolvedValue([card({ columnId: 10, statusKey: 'in_progress', statusName: 'В работе', statusActive: true })]);
    await mount('#view=dev&board=104');
    const date = [...host.querySelectorAll('article span')].find((s) => s.textContent?.includes('2026'));
    expect(date!.className).toContain('text-destructive');
  });
});

describe('вкладка «Разработки» в адресе (GitLab #145)', () => {
  it('из карточки проекта открывает конкретную доску одноимённого проекта и меняет адрес (#171)', async () => {
    list.mockResolvedValue([
      board({ id: 21, name: 'Старт', projectId: 7, projectName: 'Одинаковое имя' }),
      board({ id: 22, name: 'Итерация', projectId: 8, projectName: 'Одинаковое имя' }),
    ]);
    await mount('#view=dev&board=21&screen=projects');
    tab('Открыть Итерация')!.click();
    await flush();
    expect(cards).toHaveBeenLastCalledWith(22);
    expect(window.location.hash).toContain('board=22');
    expect(window.location.hash).not.toContain('screen=');
    const names = [...host.querySelectorAll('aside button')].map(button => button.textContent ?? '');
    expect(names.some(name => name.includes('Итерация'))).toBe(true);
    expect(names.some(name => name.includes('Старт'))).toBe(false);
  });

  it('экран из адреса открывается, переход на доску убирает его из адреса', async () => {
    list.mockResolvedValue([board({ id: 104 })]);
    await mount('#view=dev&screen=intake');
    expect(text()).toContain('ЭКРАН-ВХОДЯЩИЕ');
    tab('Поток')!.click();
    await flush();
    expect(window.location.hash).not.toContain('screen=');
    tab('Проекты')!.click();
    await flush();
    expect(window.location.hash).toContain('screen=projects');
  });

  it('набранный руками #view=dev возвращает на «Доску», а не оставляет «Отчёты»', async () => {
    list.mockResolvedValue([board({ id: 104 })]);
    await mount('#view=dev&board=104&screen=reports');
    expect(text()).toContain('ЭКРАН-ОТЧЁТЫ');
    await typeHash('#view=dev');
    expect(text()).not.toContain('ЭКРАН-ОТЧЁТЫ');
    expect(window.location.hash).toContain('board=104');
  });
});

describe('бейдж SLA по серьёзности на карточке доски (GitLab #333)', () => {
  it('показывает бейдж SLA для P0/P1 и закрытых задач с итогом SLA и скрывает для P2', async () => {
    list.mockResolvedValue([board({ id: 104 })]);
    const past = new Date(Date.now() - 3 * 3600_000).toISOString();
    cards.mockResolvedValue([
      card({ id: 601, seq: 601, columnId: 10, statusKey: 'in_progress', statusActive: true, severity: 'P0', slaDeadlineAt: past }),
      card({ id: 602, seq: 602, columnId: 11, statusKey: 'done', statusActive: false, severity: 'P1', slaOutcome: 'met' }),
      card({ id: 603, seq: 603, columnId: 10, statusKey: 'in_progress', statusActive: true, severity: 'P2', dueAt: past }),
    ]);
    await mount('#view=dev&board=104');
    const badges = [...host.querySelectorAll('[data-test="sla-risk-badge"]')].map((el) => el.textContent?.trim());
    expect(badges).toContain('SLA нарушен');
    expect(badges).toContain('SLA: успел');
    expect(badges).toHaveLength(2);
  });
});

describe('регрессии P0, визуальный порядок и A11y доски', () => {
  it('P0: не-менеджер (canCreateBoard=false) на активной доске НИКОГДА не видит заголовок «Архив: закрытые доски»', async () => {
    currentUser.value = { id: 42, role: 'member', login: 'dev', name: 'Разработчик' };
    list.mockResolvedValue([
      board({ id: 104, name: 'Активная доска', projectId: 9, projectName: 'TeamERP', projectCanManageVisibility: false }),
    ]);
    await mount('#view=dev&board=104');
    expect(text()).not.toContain('Архив: закрытые доски');
    expect(host.querySelector('[data-test="dev-sidebar-archive-header"]')).toBeNull();
    expect(host.querySelector('[data-test="dev-sidebar-board-104"]')).not.toBeNull();
  });

  it('закрытая карточка показывает одну галочку, просрочка склоняется правильно, WCAG нет вложенных button в role=button, снятие карточки спрашивает подтверждение', async () => {
    const daysAgoIso = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();
    list.mockResolvedValue([board({ id: 104, name: 'Поток', goal: 'Выпустить релиз' })]);
    cards.mockResolvedValue([
      card({ id: 701, seq: 701, title: 'Закрытая задача', columnId: 11, statusKey: 'done', statusActive: false }),
      card({ id: 702, seq: 702, title: 'Просрочка 2 дня', columnId: 10, statusKey: 'in_progress', statusActive: true, dueAt: daysAgoIso(2) }),
      card({ id: 703, seq: 703, title: 'Просрочка 1 день', columnId: 10, statusKey: 'in_progress', statusActive: true, dueAt: daysAgoIso(1) }),
      card({ id: 704, seq: 704, title: 'Просрочка 5 дней', columnId: 10, statusKey: 'in_progress', statusActive: true, dueAt: daysAgoIso(5) }),
    ]);
    await mount('#view=dev&board=104');

    // Нет сырого emoji 🎯 на цели доски
    expect(text()).toContain('Выпустить релиз');
    expect(text()).not.toContain('🎯');

    // WCAG: на <article> нет role="button" и tabindex, заголовок карточки — настоящая <button>
    const articles = [...host.querySelectorAll('article')];
    expect(articles.length).toBe(4);
    for (const art of articles) {
      expect(art.getAttribute('role')).toBeNull();
      expect(art.getAttribute('tabindex')).toBeNull();
      expect(art.querySelector('button[data-test="card-title-btn"]')).not.toBeNull();
    }

    // Одна зелёная галочка (CheckCircle2), а не две на закрытой карточке
    const doneArticle = articles.find((a) => a.textContent?.includes('Закрытая задача'))!;
    expect(doneArticle.querySelectorAll('svg.text-status-success-fg')).toHaveLength(1);

    // Склонение просрочки: «1 день», «2 дня», «5 дней»
    const overdueTexts = [...host.querySelectorAll('[data-test="card-overdue"]')].map((el) => el.textContent?.trim());
    expect(overdueTexts).toContain('1 день');
    expect(overdueTexts).toContain('2 дня');
    expect(overdueTexts).toContain('5 дней');

    // Снятие карточки с доски требует confirmAction
    const activeArticle = articles.find((a) => a.textContent?.includes('Просрочка 2 дня'))!;
    const removeBtn = activeArticle.querySelector<HTMLButtonElement>('button[aria-label="Снять с доски"]')!;
    confirmAction.mockResolvedValueOnce(false);
    removeBtn.click();
    await flush();
    expect(confirmAction).toHaveBeenCalledTimes(1);
    expect(removeCard).not.toHaveBeenCalled();

    confirmAction.mockResolvedValueOnce(true);
    removeBtn.click();
    await flush();
    expect(removeCard).toHaveBeenCalledWith(104, 702);
  });

  it('TEAM-030: визуально разводит L1 (сегменты) и L2 (подчёркнутые вкладки), кнопка «Карточки» вместо омонима «Вид», тулбар раскрывает фильтры со счётчиком', async () => {
    list.mockResolvedValue([board({ id: 104, projectId: 9, projectName: 'TeamERP', name: 'Поток' })]);
    cards.mockResolvedValue([card({ id: 701, seq: 701, columnId: 10, statusKey: 'in_progress', statusActive: true })]);
    await mount('#view=dev&board=104');

    // L1 — сегментированная полоса; L2 — подчёркнутые вкладки
    const topNav = host.querySelector('[data-test="dev-nav-top"]')!;
    const projectNav = host.querySelector('[data-test="dev-nav-project"]')!;
    const activeL2 = projectNav.querySelector('[aria-selected="true"]')!;
    expect(topNav.className).toContain('bg-muted/50');
    expect(activeL2.className).toContain('border-b-2');
    expect(activeL2.className).toContain('border-primary');

    // Нет омонима «Вид» — кнопка настроек карточки называется «Карточки»
    const displayBtn = host.querySelector<HTMLButtonElement>('[data-test="board-display-trigger"]')!;
    expect(displayBtn.textContent?.trim()).toBe('Карточки');

    // Панель вторичных фильтров по умолчанию свернута, раскрывается и показывает счётчик
    const filterToggle = host.querySelector<HTMLButtonElement>('[data-test="board-filters-toggle"]')!;
    const filterPanel = host.querySelector<HTMLElement>('[data-test="board-filters-panel"]')!;
    expect(filterToggle.getAttribute('aria-expanded')).toBe('false');
    expect(filterPanel.style.display).toBe('none');

    filterToggle.click();
    await nextTick();
    expect(filterToggle.getAttribute('aria-expanded')).toBe('true');
    expect(filterPanel.style.display).not.toBe('none');

    host.querySelector<HTMLButtonElement>('[data-test="filter-blocked"]')!.click();
    await nextTick();
    expect(filterToggle.textContent).toContain('Фильтры · 1');

    host.querySelector<HTMLButtonElement>('[data-test="board-filters-reset"]')!.click();
    await nextTick();
    expect(filterToggle.textContent?.trim()).toBe('Фильтры');
  });

  it('W1-02 & W1-04: на L1-вкладке нет ложного «В проекте нет открытых досок», даты спринта без переноса, колонки w-[268px] и нет дубля кнопки сворачивания', async () => {
    list.mockResolvedValue([
      board({
        id: 104,
        projectId: 9,
        projectName: 'TeamERP',
        name: 'Релиз версии 3.3.0 - Dogma',
        kind: 'sprint',
        startsOn: '2026-12-01',
        endsOn: '2026-12-15',
      }),
    ]);
    await mount('#view=dev&tab=mine');
    expect(text()).not.toContain('В проекте нет открытых досок');

    app!.unmount();
    host.remove();
    await mount('#view=dev&board=104');

    // Нет дублирующей кнопки сворачивания панели в тулбаре доски, когда рейл открыт
    const toolbar = host.querySelector('[data-test="board-toolbar"]');
    if (toolbar) {
      expect(toolbar.querySelector('[aria-label="Свернуть панель досок"]')).toBeNull();
    }
    // Колонка доски сжата до 268px на 1440px (и 288px на 2xl), чтобы 4 колонки помещались с открытым рейлом
    const col = host.querySelector<HTMLElement>('section[data-column-id="10"]')!;
    expect(col.className).toContain('w-[268px]');
    expect(col.className).toContain('2xl:w-[288px]');
    // Даты спринта в рейле не переносятся
    const railBoard = host.querySelector<HTMLElement>('[data-test="dev-sidebar-board-104"]')!;
    expect(railBoard.innerHTML).toContain('whitespace-nowrap');
  });
});
