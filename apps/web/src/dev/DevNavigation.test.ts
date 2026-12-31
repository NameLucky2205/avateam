// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import type { Board } from '../api';

/**
 * Два уровня навигации «Разработки» на живой оболочке (GitLab #387): какие
 * пункты видны, что открывают старые ссылки, куда приводит смена проекта и
 * «Назад». Правила по отдельности — в dev-nav.test.ts.
 */
vi.hoisted(() => {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
  } });
});
const { list, cards, sprints, move, results, savePrefs } = vi.hoisted(() => ({ list: vi.fn(), cards: vi.fn(), sprints: vi.fn(), move: vi.fn(), results: vi.fn(), savePrefs: vi.fn() }));
vi.mock('../api', () => ({ api: {
  boards: { list, cards, move, results, summary: vi.fn().mockResolvedValue({ burn: [] }) },
  users: vi.fn().mockResolvedValue([]),
  devSprints: { list: sprints },
} }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('../tags', () => ({ tagStyle: () => ({}), loadTags: vi.fn() }));
vi.mock('../ui-prefs', () => ({ saveUiPrefs: savePrefs }));
vi.mock('../composables/useVisiblePolling', () => ({ useVisiblePolling: vi.fn() }));
vi.mock('../components/TaskScopePicker.vue', () => ({ default: { render: () => null } }));

/** Экран-заглушка: имя и то, чем его сузила оболочка. */
const stub = vi.hoisted(() => (name: string, describeProps: (p: Record<string, unknown>) => string = () => '') => ({
  __esModule: true, default: { inheritAttrs: false, render(this: { $attrs: Record<string, unknown> }) { return `[${name}${describeProps(this.$attrs)}]`; } },
}));
const ids = vi.hoisted(() => (p: Record<string, unknown>) => ` ${p['project-ids'] ? [...(p['project-ids'] as Set<number>)].join() : 'все'}`);
vi.mock('./DevMyWork.vue', () => stub('МОЯ РАБОТА'));
vi.mock('./DevIntakeView.vue', () => stub('РАЗБОР', ids));
vi.mock('./DevReleasesScreen.vue', () => stub('РЕЛИЗЫ', ids));
vi.mock('./DevQaQueueView.vue', () => stub('ПРОВЕРКА', ids));
vi.mock('./DevPeopleView.vue', () => stub('ЛЮДИ'));
vi.mock('./DevWiki.vue', () => stub('ВИКИ', (p) => ` ${p['initial-page-id'] ?? '-'}`));
vi.mock('./DevReports.vue', () => stub('ОТЧЁТЫ', (p) => {
  const res = (p.results as Array<{ boardId: number }> | undefined) ?? [];
  const resIds = res.length ? ` res:${res.map((r) => r.boardId).join(',')}` : '';
  return ` ${p['project-id'] ?? 'все'}${resIds}`;
}));
vi.mock('./DevProjectSettings.vue', () => ({ __esModule: true, default: defineComponent({
  props: { projectId: Number, actions: Object, canCreateBoard: Boolean, boards: Array, projectOptions: Array, users: Array, activeBoardId: Number },
  emits: ['changed'],
  setup: (props, { emit }) => () => h('div', [
    `[НАСТРОЙКИ ${props.projectId} архив:${(props.actions as { archive: boolean }).archive}]`,
    h('button', { onClick: () => emit('changed', true) }, 'Переехали'),
  ]),
}) }));
vi.mock('./DevCodeView.vue', () => ({ __esModule: true, default: defineComponent({
  props: { projectId: Number },
  emits: ['open-settings'],
  setup: (props, { emit }) => () => h('div', [`[КОД ${props.projectId}]`, h('button', { onClick: () => emit('open-settings', 'deploy') }, 'Схема')]),
}) }));
// «Проекты»: проверяем переходы раздела, поэтому сразу показываем вид «Аналитика»; сама сводка — в DevProjectsScreen.test.ts.
vi.mock('./DevProjectsScreen.vue', () => ({ default: defineComponent({
  setup: (_p, { slots }) => () => h('div', slots.analytics?.({ openId: null })),
}) }));
const projectStub = (title: string, idOf: (props: Record<string, unknown>) => unknown) => defineComponent({
  props: { projectId: Number, openProjectId: Number },
  emits: ['open-project', 'project-named'],
  setup: (props, { emit }) => () => h('div', [
    `[${title} ${idOf(props) ?? '-'}]`,
    h('button', { onClick: () => emit('open-project', 8) }, 'Войти в 8'),
    h('button', { onClick: () => emit('project-named', idOf(props), 'Без досок') }, 'Имя'),
  ]),
});
vi.mock('./DevProjects.vue', () => ({ default: projectStub('ПРОЕКТЫ', (p) => p.openProjectId) }));
vi.mock('./DevOverview.vue', () => ({ __esModule: true, default: projectStub('ОБЗОР', (p) => p.projectId) }));
for (const path of ['DevBoardCreate', 'DevProjectDialog', 'DevBoardSettings', 'DevBoardAutomation', 'DevAddCard', 'DevVelocity',
  'DevSprintClose', 'DevBoardSavedViews', 'DevBoardList', 'DevBoardSprintsBar']) vi.doMock(`./${path}.vue`, () => ({ default: { render: () => null } }));

import { applyServerBoardPrefs, devSidebarOpen, lastProject } from './board-prefs-store';
const { default: DevBoardView } = await import('./DevBoardView.vue');

const board = (id: number, projectId: number | null, over: Partial<Board> = {}): Board => ({
  id, projectId, projectName: projectId === null ? null : `Проект ${projectId}`, name: `Доска ${id}`, kind: 'standard',
  startsOn: null, endsOn: null, goal: null, position: id, closedAt: null, moveOnStatus: false, cardCount: 0, totalCount: 0,
  columns: [], ...over,
} as Board);

let app: App | null = null;
let host: HTMLDivElement;
const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); }
};
async function mount(hash: string): Promise<void> {
  history.replaceState(null, '', `/${hash}`);
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp(DevBoardView);
  app.mount(host);
  await flush();
}
async function typeHash(hash: string): Promise<void> {
  history.replaceState(null, '', `/${hash}`);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await flush();
}
const text = (): string => host.textContent ?? '';
const strip = (name: 'top' | 'project'): string[] =>
  [...host.querySelectorAll(`[data-test="dev-nav-${name}"] [role="tab"]`)].map((t) => t.textContent!.trim());
const item = (key: string): HTMLButtonElement => host.querySelector<HTMLButtonElement>(`[data-test="dev-nav-${key}"]`)!;
const title = (): string | undefined => host.querySelector('[data-test="project-switcher-title"]')?.textContent?.trim();
const click = async (el: HTMLElement): Promise<void> => { el.click(); await flush(); };
async function switchTo(label: string): Promise<void> {
  await click(host.querySelector<HTMLElement>('[data-test="project-switcher"]')!);
  const options = [...document.querySelectorAll<HTMLElement>('[data-test="project-switcher-list"] button, [data-test="project-switcher-all"]')];
  await click(options.find((o) => o.textContent?.includes(label))!);
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  lastProject.value = null;
  devSidebarOpen.value = null;
  sprints.mockResolvedValue([]);
  move.mockResolvedValue({ statusChanged: false });
  cards.mockResolvedValue([]);
  results.mockResolvedValue([]);
  list.mockResolvedValue([board(70, 7), board(71, 7), board(80, 8), board(90, null)]);
});
afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  history.replaceState(null, '', '/');
});

describe('старые ссылки открывают прежнее место', () => {
  it.each([
    ['#view=dev&screen=mine', '[МОЯ РАБОТА]', null],
    ['#view=dev&screen=projects', '[ПРОЕКТЫ', null],
    ['#view=dev&screen=roadmap', '[РЕЛИЗЫ все]', null],
    ['#view=dev&screen=qa', '[ПРОВЕРКА все]', null],
    ['#view=dev&screen=reports', '[ОТЧЁТЫ все]', null],
    ['#view=dev&screen=intake', '[РАЗБОР все]', 'Все проекты'],
    ['#view=dev&screen=wiki', '[ВИКИ -]', 'Все проекты'],
    ['#view=dev&wiki=55', '[ВИКИ 55]', 'Все проекты'],
    ['#view=dev&board=80', 'Доска 80', 'Проект 8'],
    ['#view=dev&board=90', 'Доска 90', 'Без проекта'],
  ])('%s', async (hash, shown, project) => {
    await mount(hash);
    expect(text()).toContain(shown);
    expect(title() ?? null).toBe(project);
  });
});

describe('два уровня', () => {
  it('на общем экране — одна полоса, внутри проекта — вторая с его именем', async () => {
    await mount('#view=dev&screen=mine');
    expect(strip('top')).toEqual(['Моя работа', 'Проекты', 'Релизы', 'Проверка', 'Люди и загрузка', 'Отчёты']);
    expect(strip('project')).toEqual([]);
    await typeHash('#view=dev&board=70');
    expect(title()).toBe('Проект 7');
    expect(strip('project')).toEqual(['Обзор', 'Замыслы', 'Разбор', 'Бэклог', 'Поток', 'Проверка', 'Релизы', 'Код и выкладка', 'Вики', 'Отчёты', 'Настройки']);
    expect(item('top-projects').getAttribute('aria-selected')).toBe('true');
    expect(item('project-board').getAttribute('aria-selected')).toBe('true');
  });

  it('экран подписан своим пунктом для чтения с экрана', async () => {
    await mount('#view=dev&screen=intake&project=7');
    const panel = host.querySelector('[role="tabpanel"]')!;
    expect(host.querySelector(`#${panel.getAttribute('aria-labelledby')}`)?.textContent).toBe('Разбор');
    expect(item('project-intake').getAttribute('aria-controls')).toBe(panel.id);
  });

  it('стрелки ходят по пунктам, экран при этом не меняется', async () => {
    await mount('#view=dev&screen=mine');
    item('top-mine').focus();
    item('top-mine').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement).toBe(item('top-projects'));
    item('top-projects').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(document.activeElement).toBe(item('top-reports'));
    expect(text()).toContain('[МОЯ РАБОТА]');
  });

  it('экраны проекта сужены до него', async () => {
    await mount('#view=dev&board=70');
    for (const [key, shown] of [['overview', '[ОБЗОР 7]'], ['intake', '[РАЗБОР 7]'], ['qa', '[ПРОВЕРКА 7]'], ['roadmap', '[РЕЛИЗЫ 7]'],
      ['code', '[КОД 7]'], ['reports', '[ОТЧЁТЫ 7]'], ['settings', '[НАСТРОЙКИ 7']] as const) {
      await click(item(`project-${key}`));
      expect(text()).toContain(shown);
      expect(location.hash).toContain(`screen=${key}`);
      expect(location.hash).toContain('project=7');
    }
    await click(item('top-reports'));
    expect(text()).toContain('[ОТЧЁТЫ все]');
    expect(location.hash).not.toContain('project=');
  });
});

describe('«Спринт» или «Поток»', () => {
  it('«Спринт» — когда открыта доска-спринт', async () => {
    list.mockResolvedValue([board(70, 7), board(72, 7, { kind: 'sprint' })]);
    await mount('#view=dev&board=70');
    expect(strip('project')).toContain('Спринт');
  });

  it('«Спринт» — когда спринты ведутся внутри постоянной доски', async () => {
    sprints.mockImplementation(async (id: number) => (id === 71 ? [{ id: 1 }] : []));
    await mount('#view=dev&screen=intake&project=7');
    expect(strip('project')).toContain('Спринт');
    await typeHash('#view=dev&screen=intake&project=8');
    expect(strip('project')).toContain('Поток');
  });

  it('сервер не ответил про спринты — «Поток», экран работает', async () => {
    sprints.mockRejectedValue(new Error('503'));
    await mount('#view=dev&screen=intake&project=7');
    expect(strip('project')).toContain('Поток');
    expect(text()).toContain('[РАЗБОР 7]');
  });
});

describe('переключатель проекта', () => {
  it('оставляет на том же экране', async () => {
    await mount('#view=dev&screen=reports&project=7');
    await switchTo('Проект 8');
    expect(text()).toContain('[ОТЧЁТЫ 8]');
    expect(location.hash).toContain('project=8');
    expect(title()).toBe('Проект 8');
  });

  it('на доске открывает доску другого проекта', async () => {
    await mount('#view=dev&board=70');
    await switchTo('Проект 8');
    expect(cards).toHaveBeenLastCalledWith(80);
    expect(location.hash).toContain('board=80');
    expect(location.hash).not.toContain('project=');
  });

  it('«Все проекты» ведёт в общий разбор', async () => {
    await mount('#view=dev&screen=intake&project=7');
    await switchTo('Все проекты');
    expect(text()).toContain('[РАЗБОР все]');
    expect(location.hash).not.toContain('project=');
  });

  it('«Все проекты» с «Отчётов» сохраняет общий вид экрана, а не выкидывает в разбор', async () => {
    await mount('#view=dev&screen=reports&project=7');
    await switchTo('Все проекты');
    expect(text()).toContain('[ОТЧЁТЫ все]');
    expect(location.hash).not.toContain('project=');
  });

  it('«Все проекты» с «Релизов» сохраняет общий вид экрана, а не выкидывает в разбор', async () => {
    await mount('#view=dev&screen=roadmap&project=7');
    await switchTo('Все проекты');
    expect(text()).toContain('[РЕЛИЗЫ все]');
    expect(location.hash).not.toContain('project=');
  });

  it('уход с «Потока» на другой экран очищает board= из адреса', async () => {
    await mount('#view=dev&board=70');
    expect(location.hash).toContain('board=70');
    await click(item('project-reports'));
    expect(location.hash).toContain('screen=reports');
    expect(location.hash).not.toContain('board=');
    await click(item('top-mine'));
    expect(location.hash).toContain('screen=mine');
    expect(location.hash).not.toContain('board=');
  });

  it('левый рейл даёт 1-клик доступ к проектам, поиск, раскрытие и перенос карточки на доску другого проекта, а сворачивание запоминается в UiPrefs', async () => {
    list.mockResolvedValue([
      board(70, 7, { columns: [{ id: 101, name: 'В работе', color: null, position: 0, statusKey: null, stage: 'active', wipLimit: null, wipMinutes: null }] }),
      board(71, 7),
      board(80, 8, { columns: [{ id: 201, name: 'Входящие', color: null, position: 0, statusKey: null, stage: 'backlog', wipLimit: null, wipMinutes: null }] }),
    ]);
    cards.mockResolvedValue([{
      id: 501, columnId: 101, rank: 1, title: 'Задача 501', seq: 501, typeKey: 'task',
      statusKey: 'in_progress', statusName: 'В работе', statusActive: true,
      dueAt: null, estimate: null, priority: null, frozen: false, subtasks: 0, subtasksDone: 0,
      subtaskPreview: [], parentId: null, assignees: [], tags: [], ttype: null, canChange: true,
    }]);
    await mount('#view=dev&board=70');

    // По умолчанию видна активная доска 70 и строка «Проект 8» (свёрнута)
    expect(host.querySelector('[data-test="dev-sidebar-board-70"]')).not.toBeNull();
    expect(host.querySelector('[data-test="dev-sidebar-board-80"]')).toBeNull();

    // Раскрытие другого проекта шевроном — открывает его доски без ухода с текущей доски
    await click(host.querySelector<HTMLElement>('[data-test="dev-sidebar-toggle-8"]')!);
    const otherBoard = host.querySelector<HTMLElement>('[data-test="dev-sidebar-board-80"]')!;
    expect(otherBoard).not.toBeNull();

    // Перетаскивание карточки на доску другого проекта работает
    host.querySelector('article')!.dispatchEvent(new Event('dragstart'));
    await nextTick();
    otherBoard.dispatchEvent(new Event('drop'));
    await flush();
    expect(move).toHaveBeenCalledWith(501, 201, undefined, 70, {});

    // Поиск в рейле фильтрует проекты и доски
    const search = host.querySelector<HTMLInputElement>('[data-test="dev-sidebar-search"]')!;
    search.value = 'Доска 80';
    search.dispatchEvent(new Event('input'));
    await nextTick();
    expect(host.querySelector('[data-test="dev-sidebar-board-80"]')).not.toBeNull();
    expect(host.querySelector('[data-test="dev-sidebar-board-70"]')).toBeNull();

    // Сворачивание и разворачивание сохраняется в UiPrefs.devSidebarOpen и localStorage
    await click(host.querySelector<HTMLElement>('[data-test="dev-sidebar-collapse"]')!);
    expect(host.querySelector('aside')).toBeNull();
    expect(host.querySelector('[data-test="dev-sidebar-expand"]')).not.toBeNull();
    expect(savePrefs).toHaveBeenCalledWith({ devSidebarOpen: false });
    expect(localStorage.getItem('avateam.dev.sidebar-open')).toBe('false');

    await click(host.querySelector<HTMLElement>('[data-test="dev-sidebar-expand"]')!);
    expect(host.querySelector('aside')).not.toBeNull();
    expect(savePrefs).toHaveBeenCalledWith({ devSidebarOpen: true });

    applyServerBoardPrefs({ devSidebarOpen: false });
    expect(devSidebarOpen.value).toBe(false);
  });

  it('на телефоне дерево закрыто, даже если на мониторе его раскрыли, и настройку не меняет (#461)', async () => {
    const width = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
    try {
      devSidebarOpen.value = true;
      await mount('#view=dev&board=70');
      expect(host.querySelector('aside')).toBeNull();
      await click(host.querySelector<HTMLElement>('[data-test="dev-sidebar-expand"]')!);
      expect(host.querySelector('aside')).not.toBeNull();
      expect(savePrefs).not.toHaveBeenCalledWith({ devSidebarOpen: true });
      await click(host.querySelector<HTMLElement>('[data-test="dev-sidebar-board-71"]') ?? host.querySelector<HTMLElement>('[data-test="dev-sidebar-collapse"]')!);
      expect(host.querySelector('aside')).toBeNull();
      expect(devSidebarOpen.value).toBe(true);
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
    }
  });

  it('все доски проекта остаются в столбике', async () => {
    await mount('#view=dev&board=70');
    const aside = host.querySelector('aside')!.textContent!;
    expect(aside).toContain('Доска 70');
    expect(aside).toContain('Доска 71');
    expect(aside).not.toContain('Доска 80');
  });
});

describe('последний проект', () => {
  it('запоминается в личных настройках и открывается при входе в раздел', async () => {
    await mount('#view=dev&screen=overview&project=8');
    expect(lastProject.value).toBe(8);
    expect(savePrefs).toHaveBeenCalledWith({ devLastProject: 8 });
    app!.unmount(); host.remove();
    localStorage.setItem('avateam.dev.last-board', '70');
    await mount('#view=dev');
    expect(cards).toHaveBeenLastCalledWith(80);
  });

  it('приезжает с другого устройства вместе с остальными настройками; мусор не принимается', () => {
    applyServerBoardPrefs({ devLastProject: 8 });
    expect(lastProject.value).toBe(8);
    applyServerBoardPrefs({ devLastProject: -3 });
    applyServerBoardPrefs({});
    expect(lastProject.value).toBe(8);
  });

  it('подставляется в ссылку на экран проекта без проекта и попадает в адрес', async () => {
    lastProject.value = 8;
    await mount('#view=dev&screen=overview');
    expect(text()).toContain('[ОБЗОР 8]');
    expect(location.hash).toContain('project=8');
    await typeHash('#view=dev&screen=code');
    expect(text()).toContain('[КОД 8]');
    expect(location.hash).toContain('project=8');
    await typeHash('#view=dev&screen=intake');
    expect(text()).toContain('[РАЗБОР все]');
  });

  it('из «Кода и выкладки» схема открывается сразу нужным разделом настроек', async () => {
    await mount('#view=dev&screen=code&project=7');
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Схема')!);
    expect(text()).toContain('[НАСТРОЙКИ 7');
    expect(location.hash).toContain('settings=deploy');
    expect(location.hash).toContain('project=7');
  });

  it('последнего проекта ещё нет — ссылка без проекта ведёт в список', async () => {
    await mount('#view=dev&screen=overview');
    expect(text()).toContain('[ПРОЕКТЫ');
  });

  it('чужой номер из адреса не запоминается', async () => {
    await mount('#view=dev&screen=overview&project=999');
    expect(lastProject.value).toBeNull();
  });

  it('проект без досок назван по карточке, а доска чужого проекта не подставляется', async () => {
    await mount('#view=dev&screen=overview&project=5');
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Имя')!);
    expect(title()).toBe('Без досок');
    expect(lastProject.value).toBe(5);
    cards.mockClear();
    await click(item('project-board'));
    expect(location.hash).toContain('project=5');
    expect(location.hash).not.toContain('board=');
    expect(cards).not.toHaveBeenCalled();
    expect(title()).toBe('Без досок');
  });
});

describe('«Настройки» проекта (GitLab #397)', () => {
  it('правка перечитывает доски, а переезд карточек — и карточки', async () => {
    await mount('#view=dev&screen=settings&project=7');
    expect(text()).toContain('[НАСТРОЙКИ 7 архив:true]');
    const before = [list.mock.calls.length, cards.mock.calls.length];
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Переехали')!);
    expect(list.mock.calls.length).toBe(before[0]! + 1);
    expect(cards.mock.calls.length).toBe(before[1]! + 1);
  });

  it('раздел настроек уходит из адреса вместе с экраном', async () => {
    await mount('#view=dev&screen=settings&project=7&settings=team');
    expect(location.hash).toContain('settings=team');
    await click(item('project-intake'));
    expect(location.hash).not.toContain('settings=');
  });

  it('кнопки «Настройки доски» и «Автоматизация» на доске остались', async () => {
    await mount('#view=dev&board=70');
    const labels = [...host.querySelectorAll('button')].map((b) => b.textContent!.trim());
    expect(labels).toContain('Настройки доски');
    expect(labels).toContain('Автоматизация');
  });
});

describe('«Назад» в браузере', () => {
  it('переход по пункту — новый шаг истории, «Назад» возвращает прежний экран', async () => {
    await mount('#view=dev&board=70');
    const push = vi.spyOn(history, 'pushState');
    await click(item('project-reports'));
    expect(push).toHaveBeenCalledTimes(1);
    expect(text()).toContain('[ОТЧЁТЫ 7]');
    await typeHash('#view=dev&board=70');
    expect(text()).not.toContain('[ОТЧЁТЫ');
    expect(title()).toBe('Проект 7');
    push.mockRestore();
  });

  it('смена проекта на доске — тоже один шаг, первая загрузка шага не добавляет', async () => {
    const push = vi.spyOn(history, 'pushState');
    await mount('#view=dev');
    expect(push).not.toHaveBeenCalled();
    await switchTo('Проект 8');
    expect(push).toHaveBeenCalledTimes(1);
    push.mockRestore();
  });

  it('из списка проектов «Открыть проект» ведёт в его обзор', async () => {
    await mount('#view=dev&screen=projects');
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Войти в 8')!);
    expect(text()).toContain('[ОБЗОР 8]');
    expect(title()).toBe('Проект 8');
  });
});

it('«Архив» открывается из столбика досок и с другого экрана', async () => {
  list.mockResolvedValue([board(70, 7), board(18, 7, { name: 'Закрытая', closedAt: '2026-10-21T02:00:00.000Z' })]);
  await mount('#view=dev&screen=intake&project=7');
  await click(host.querySelector<HTMLElement>('[data-test="project-switcher"]')!);
  const archive = [...document.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent?.includes('Архив'))!;
  await click(archive);
  expect(host.querySelector('aside')!.textContent).toContain('Закрытая');
});

describe('согласованность полосы продуктов (Audit 3 #6, #20)', () => {
  it('на верхнем экране вики полоса продуктов скрыта, а в отчётах results фильтруются по выбранному продукту', async () => {
    list.mockResolvedValue([
      board(70, 7, { projectIsProduct: true }),
      board(80, 8, { projectIsProduct: true }),
    ]);
    results.mockResolvedValue([
      { boardId: 70, name: 'Спринт 7', closedAt: '2026-10-10T00:00:00.000Z', plannedPoints: 10, donePoints: 8, plannedCards: 5, doneCards: 4, carriedCards: 1, goalAchieved: true },
      { boardId: 80, name: 'Спринт 8', closedAt: '2026-10-10T00:00:00.000Z', plannedPoints: 12, donePoints: 12, plannedCards: 6, doneCards: 6, carriedCards: 0, goalAchieved: true },
    ]);

    await mount('#view=dev&screen=wiki');
    expect(host.querySelector('[data-test="product-strip"]')).toBeNull();

    await typeHash('#view=dev&screen=reports');
    expect(host.querySelector('[data-test="product-strip"]')).not.toBeNull();
    expect(text()).toContain('[ОТЧЁТЫ все res:70,80]');

    await click(host.querySelector<HTMLElement>('[data-test="product-chip-7"]')!);
    expect(text()).toContain('[ОТЧЁТЫ все res:70]');
  });
});
