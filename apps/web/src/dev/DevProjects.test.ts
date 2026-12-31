// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import type { Board, ProjectAnalyticsDetail, ProjectAnalyticsRow } from '../api';
import { chooseOption, optionLabels } from './dev-select.test-helper';
import DevProjects from './DevProjects.vue';
import { projectFamily } from './project-code';

const mocks = vi.hoisted(() => ({
  rows: vi.fn(), detail: vi.fn(), docs: vi.fn(), sprints: vi.fn(), openBoard: vi.fn(),
}));
vi.mock('../api', () => ({ api: {
  boards: { projectAnalytics: mocks.rows, projectDetail: mocks.detail },
  devSprints: { list: mocks.sprints },
} }));
vi.mock('../api/kb', () => ({ kbApi: { recordWikiMentions: mocks.docs } }));
vi.mock('./DevExportMenu.vue', () => ({ default: { render: () => null } }));

const name = 'Платформа';
const tasks = { total: 4, open: 3, closed: 1, overdue: 0, unsorted: 0 };
function row(projectId: number, hasOwner?: boolean): ProjectAnalyticsRow {
  return {
    projectId, name, hasOwner, tasks, people: { closed: 1, minutes: 45 }, agents: { closed: 0, minutes: 0 },
    tokensIn: 100, tokensOut: 200, tokensCached: 50, activity: [1, 2],
  };
}
function detail(projectId: number): ProjectAnalyticsDetail {
  return {
    projectId, name, tasks, canCreateDocument: false, weeks: [],
    members: [
      { userId: 1, name: 'Лена', role: 'assignee' },
      { userId: 2, name: 'Дмитрий', role: 'participant' },
      { userId: 3, name: 'Татьяна', role: 'auditor' },
    ],
    performers: [{
      userId: 4, name: 'Антон', login: 'anton', assigned: 3, closed: 1, isAgent: false, minutes: 45,
      tokensIn: 100, tokensOut: 200, tokensCached: 50,
    }],
    repositories: [],
  };
}
function board(id: number, projectId: number | null, kind = 'standard'): Board {
  return {
    id, projectId, projectName: name, name: 'Доска ' + id, kind, cardCount: 2,
    columns: [], position: 0, moveOnStatus: false, goal: null, startsOn: null, endsOn: null, closedAt: null,
  };
}

let host: HTMLDivElement;
let app: App;
const button = (text: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === text)!;
const tab = (key: string) => host.querySelector<HTMLButtonElement>(`[data-test="project-tab-${key}"]`)!;
const panel = () => host.querySelector<HTMLElement>('[role="tabpanel"]')!;
const flush = async () => { await new Promise(resolve => setTimeout(resolve, 0)); await nextTick(); };

async function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp(DevProjects, {
    boards: [board(21, 7), board(22, 8), board(23, null), board(24, 7, 'sprint'), board(25, 7, 'milestones')],
    onOpenBoard: mocks.openBoard,
  });
  app.mount(host);
  await flush();
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rows.mockResolvedValue([row(7, false), row(8, true), row(9)]);
  mocks.detail.mockImplementation(async (id: number) => detail(id));
  mocks.docs.mockResolvedValue([{ pageId: 50, title: 'План проекта', space: 'wiki', kind: 'page', linkKind: 'manual' }]);
  mocks.sprints.mockResolvedValue([]);
});
afterEach(() => { app.unmount(); host.remove(); });

describe('карточка проекта (#171)', () => {
  it('переход из списка проектов на доске открывает карточку именно этого проекта, а не первого', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevProjects, { boards: [board(21, 7), board(22, 8)], openProjectId: 9 });
    app.mount(host);
    await flush();
    await flush();
    expect(mocks.detail.mock.calls.at(-1)![0]).toBe(9);
    expect(mocks.detail.mock.calls.some(([id]) => id === 7)).toBe(false);
  });

  it('проекта нет в списке (в нём ещё нет задач) — открывается его карточка, а не первого проекта', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevProjects, { boards: [board(21, 7), board(30, 99)], openProjectId: 99 });
    app.mount(host);
    await flush();
    await flush();
    expect(mocks.detail.mock.calls.at(-1)![0]).toBe(99);
    expect(mocks.detail.mock.calls.some(([id]) => id === 7)).toBe(false);
  });

  it('из карточки доступны только разрешённые действия с проектом; нажатие уходит наверх с номером проекта', async () => {
    const onManage = vi.fn();
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevProjects, {
      boards: [board(21, 7)], openProjectId: 7, onManage,
      projectActions: (id: number) => ({ visibility: id === 7, rename: true, archive: false }),
    });
    app.mount(host);
    await flush();
    await flush();
    const act = (key: string) => host.querySelector<HTMLButtonElement>(`[data-test="project-manage-${key}"]`);
    expect(act('visibility')).not.toBeNull();
    expect(act('rename')).not.toBeNull();
    expect(act('archive')).toBeNull();
    act('rename')!.click();
    act('visibility')!.click();
    expect(onManage.mock.calls).toEqual([['rename', 7], ['visibility', 7]]);
  });

  it('«Удалить» есть только у проекта без задач — проект с задачами уходит в архив', async () => {
    const onManage = vi.fn();
    const all = () => ({ visibility: true, rename: true, archive: true, remove: true });
    const open = async () => {
      host = document.createElement('div');
      document.body.appendChild(host);
      app = createApp(DevProjects, { boards: [board(21, 7)], openProjectId: 7, onManage, projectActions: all });
      app.mount(host);
      await flush();
      await flush();
    };
    await open();
    expect(host.querySelector('[data-test="project-manage-archive"]')).not.toBeNull();
    expect(host.querySelector('[data-test="project-manage-remove"]')).toBeNull();
    app.unmount();
    host.remove();

    mocks.detail.mockImplementation(async (id: number) => ({
      ...detail(id), tasks: { total: 0, open: 0, closed: 0, overdue: 0, unsorted: 0 },
    }));
    await open();
    host.querySelector<HTMLButtonElement>('[data-test="project-manage-remove"]')!.click();
    expect(onManage).toHaveBeenCalledWith('remove', 7);
  });

  it('без сведений о правах действий с проектом в карточке нет', async () => {
    await mount();
    await flush();
    expect(host.querySelector('[data-test^="project-manage-"]')).toBeNull();
  });

  it('в обзоре продукта — состав со вложенными и общий итог; у проекта без вложенных блока нет', async () => {
    const t = (open: number, closed: number, overdue: number) => ({ total: open + closed, open, closed, overdue, unsorted: 0 });
    mocks.rows.mockResolvedValue([
      { ...row(7), name: 'Продукт', tasks: t(3, 1, 0) },
      { ...row(8), name: 'Пилоты', parentId: 7, tasks: t(2, 5, 1) },
      { ...row(9), name: 'Пилот у заказчика', parentId: 8, tasks: t(4, 0, 2) },
      { ...row(10), name: 'Отдельный', tasks: t(9, 9, 9) },
    ]);
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevProjects, { boards: [board(21, 7)], openProjectId: 7 });
    app.mount(host);
    await flush();
    await flush();
    const cells = (tr: Element) => [...tr.querySelectorAll('td')].map((td) => td.textContent!.trim()).join(' | ');
    const rows = [...host.querySelectorAll('[data-test="project-family-row"]')].map(cells);
    expect(rows).toEqual(['Продукт | 3 | 1 | 0', 'Пилоты | 2 | 5 | 1', 'Пилот у заказчика | 4 | 0 | 2']);
    expect(cells(host.querySelector('[data-test="project-family-total"]')!)).toBe('Всего вместе с вложенными | 9 | 6 | 3');
    expect(projectFamily(10, [{ projectId: 10, name: 'Отдельный' }])).toBeNull();
    expect(projectFamily(404, [])).toBeNull();
    // Круг в данных: каждый проект в итоге один раз.
    const loop = projectFamily(1, [
      { projectId: 1, name: 'a', parentId: 2, tasks: { open: 1 } }, { projectId: 2, name: 'b', parentId: 1, tasks: { open: 2 } },
    ]);
    expect(loop?.total.open).toBe(3);
  });

  it('в списке видно, в какой проект входит строка и сколько в неё вложено', async () => {
    mocks.rows.mockResolvedValue([{ ...row(7) }, { ...row(8), parentId: 7 }, { ...row(9), parentId: 404 }]);
    await mount();
    const rows = [...host.querySelectorAll('tbody tr')];
    expect(rows[0]!.querySelector('[data-test="project-children-count"]')?.textContent).toContain('1');
    expect(rows[0]!.querySelector('[data-test="project-parent-label"]')).toBeNull();
    expect(rows[1]!.querySelector('[data-test="project-parent-label"]')?.textContent).toContain(row(7).name);
    // Родитель не виден человеку — подписи нет, строка остаётся обычной.
    expect(rows[2]!.querySelector('[data-test="project-parent-label"]')).toBeNull();
  });

  it('в списке помечает тип проекта и то, где его код; у нетронутых проектов пометок нет', async () => {
    mocks.rows.mockResolvedValue([
      { ...row(7), kind: 'internal', codeMode: 'gitlab' }, { ...row(8), kind: 'external', codeMode: 'none' }, row(9),
    ]);
    await mount();
    const rows = [...host.querySelectorAll('tbody tr')];
    expect(rows[0]!.querySelector('[data-test="project-kind-badge"]')?.textContent).toBe('Внутренний');
    expect(rows[0]!.querySelector('[data-test="project-code-badge"]')?.textContent).toBe('код в GitLab');
    expect(rows[1]!.querySelector('[data-test="project-kind-badge"]')?.textContent).toBe('Внешний');
    expect(rows[2]!.querySelector('[data-test="project-kind-badge"]')).toBeNull();
    expect(rows[1]!.querySelector('[data-test="project-code-badge"]')?.textContent).toBe('без кода');
    expect(rows[2]!.querySelector('[data-test="project-code-badge"]')).toBeNull();
  });

  it('показывает документы на обзоре, прямую ссылку на проект и только явную отметку об отсутствии ответственного', async () => {
    await mount();
    const rows = [...host.querySelectorAll('tbody tr')];
    expect(rows.filter(item => item.textContent?.includes('Нет активного ответственного'))).toEqual([rows[0]]);
    expect(mocks.docs).toHaveBeenCalledWith(7);
    expect(panel().textContent).toContain('План проекта');
    expect(host.querySelector('a[href$="/record/7"]')?.textContent).toContain('Открыть карточку');
    expect(tab('overview').getAttribute('aria-selected')).toBe('true');
    tab('overview').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await flush();
    expect(document.activeElement).toBe(tab('boards'));
    expect(tab('boards').getAttribute('aria-selected')).toBe('true');
  });

  it('показывает доски, вехи и спринты строго своего проекта и загружает вложенные спринты по кнопке', async () => {
    mocks.sprints.mockResolvedValue([
      { boardId: 21, id: 1, state: 'active', name: 'Текущая итерация', doneTasks: 2, totalTasks: 3 },
      { boardId: 22, id: 2, state: 'active', name: 'Чужая итерация' },
    ]);
    await mount();
    tab('boards').click(); await flush();
    expect(panel().textContent).toContain('Доска 21');
    expect(panel().textContent).toContain('Доска 24');
    expect(panel().textContent).toContain('Вехи');
    expect(panel().textContent).not.toContain('Доска 22');
    expect(panel().textContent).not.toContain('Доска 23');
    expect(mocks.sprints).not.toHaveBeenCalled();
    panel().querySelector<HTMLButtonElement>('[aria-label*="Доска 21"]')!.click(); await flush();
    expect(mocks.sprints).toHaveBeenCalledWith(21);
    expect(panel().textContent).toContain('Текущая итерация');
    expect(panel().textContent).not.toContain('Чужая итерация');
    button('Доска 24').click();
    expect(mocks.openBoard).toHaveBeenCalledWith(24, 7);
    host.querySelectorAll('tbody tr')[1]!.dispatchEvent(new MouseEvent('click')); await flush();
    expect(panel().textContent).toContain('Доска 22');
    expect(panel().textContent).not.toContain('Доска 21');
    expect(panel().textContent).not.toContain('Текущая итерация');
  });

  it('различает роли участников проекта и вклад исполнителей его задач', async () => {
    await mount();
    tab('team').click(); await flush();
    const [members, performers] = [...panel().querySelectorAll('section')].map(section => section.textContent!);
    for (const label of ['Лена', 'Ответственный', 'Дмитрий', 'Участник', 'Татьяна', 'Наблюдатель']) {
      expect(members).toContain(label);
    }
    expect(members).not.toContain('Антон');
    for (const label of ['Антон', '45 мин', '350', '1/3']) expect(performers).toContain(label);
    expect(performers).not.toContain('Лена');
  });

  it('открывает только абсолютные HTTP(S) ссылки без учётных данных для репозитория, коммита и MR', async () => {
    const url = 'https://git.example.org/project';
    const invalid = ['javascript:alert(1)', '//elsewhere.test', 'https://login:password@git.example.org',
      'https://user@git.example.org', 'https:///bad', 'https://ex ample.org', 'ftp://example.org'];
    mocks.detail.mockResolvedValue({
      ...detail(7),
      repositories: [
        { url, name: 'Хранилище', latest: [
          { kind: 'commit', ref: 'a1b2c3d', url: url + '/commit/a1b2c3d' },
          { kind: 'mr', ref: '85', url: url + '/merge_requests/85' },
          ...invalid.map(link => ({ kind: 'commit', ref: 'опасный', url: link })),
        ] },
        { url: 'http://git.example.org/app', name: 'Приложение', latest: [] },
        ...invalid.map(link => ({ name: 'опасный', latest: [], url: link })),
      ],
    });
    await mount();
    tab('code').click(); await flush();
    const links = [...panel().querySelectorAll('a')];
    expect(links.map(link => link.href)).toEqual([url, url + '/commit/a1b2c3d', url + '/merge_requests/85', 'http://git.example.org/app']);
    expect(links.every(link => link.target === '_blank' && link.rel === 'noopener noreferrer')).toBe(true);
    expect(panel().textContent).not.toContain('опасный');
  });

  it('не возвращает код предыдущего проекта при запоздалом ответе', async () => {
    let release!: (result: ProjectAnalyticsDetail) => void;
    mocks.detail.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    await mount();
    host.querySelectorAll('tbody tr')[1]!.dispatchEvent(new MouseEvent('click')); await flush();
    tab('code').click(); await flush();
    release({ ...detail(7), repositories: [{ name: 'Старый проект', latest: [], url: 'https://git.example.org/old' }] });
    await flush();
    expect(panel().textContent).toContain('Нет доступных репозиториев');
    expect(panel().textContent).not.toContain('Старый проект');
    expect(host.querySelector('a[href$="/record/8"]')).not.toBeNull();
  });
});

describe('экран одного проекта (GitLab #387)', () => {
  const opened = vi.fn();
  const named = vi.fn();
  async function mountSingle(single: 'overview', openProjectId = 8) {
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevProjects, { boards: [board(22, 8)], single, openProjectId, onOpenProject: opened, onProjectNamed: named });
    app.mount(host);
    await flush(); await flush();
  }

  it('«Обзор» — карточка без списка; «Код» ушёл в свой пункт, остальные вкладки на месте', async () => {
    await mountSingle('overview');
    expect(host.querySelector('table tbody tr')).toBeNull();
    const keys = [...host.querySelectorAll('[data-test^="project-tab-"]')].map((el) => el.getAttribute('data-test'));
    expect(keys).not.toContain('project-tab-code');
    expect(keys).toContain('project-tab-overview');
    expect(keys.length).toBeGreaterThan(2);
    expect(host.querySelector('[data-test="project-enter"]')).toBeNull();
    expect(named).toHaveBeenLastCalledWith(8, name);
  });

  it('проекта нет или он закрыт — сказано, что делать, чужой не подставлен', async () => {
    mocks.detail.mockRejectedValue(new Error('404'));
    await mountSingle('overview', 777);
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(mocks.detail.mock.calls.every(([id]) => id === 777)).toBe(true);
  });

  it('из списка проектов «Открыть проект» входит в выбранный', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevProjects, { boards: [board(22, 8)], openProjectId: 8, onOpenProject: opened });
    app.mount(host);
    await flush(); await flush();
    host.querySelector<HTMLButtonElement>('[data-test="project-enter"]')!.click();
    expect(opened).toHaveBeenLastCalledWith(8);
  });

  it('название в строке входит в проект одним щелчком, щелчок по строке — показывает карточку', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevProjects, { boards: [board(22, 8)], onOpenProject: opened });
    app.mount(host);
    await flush(); await flush();
    opened.mockClear();
    const row = [...host.querySelectorAll('tbody tr')][1]!;
    row.dispatchEvent(new MouseEvent('click')); await flush();
    expect(opened).not.toHaveBeenCalled();
    row.querySelector<HTMLButtonElement>('[data-test="project-row-open"]')!.click();
    expect(opened).toHaveBeenCalledTimes(1);
  });
});

describe('фильтр продукта (GitLab #665)', () => {
  it('счётчик «с завершёнными», пустое состояние и фильтр статусов учитывают только проекты выбранного продукта', async () => {
    const openTasks = { total: 3, open: 2, closed: 1, overdue: 0, unsorted: 0 };
    const closedTasks = { total: 2, open: 0, closed: 2, overdue: 0, unsorted: 0 };
    mocks.rows.mockResolvedValue([
      { ...row(7), name: 'Проект А1', status: 'Активен', statusKey: 'active', tasks: openTasks },
      { ...row(8), name: 'Проект Б1', status: 'Заморожен', statusKey: 'frozen', tasks: closedTasks },
      { ...row(9), name: 'Проект Б2', status: 'Архив', statusKey: 'archived', tasks: closedTasks },
    ]);
    const scope = ref<ReadonlySet<number> | null>(new Set([7]));
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
      render: () => h(DevProjects, { boards: [], projectIds: scope.value }),
    });
    app.mount(host);
    await flush();

    // У продукта А нет завершённых проектов: счётчик 0, а не 2.
    expect(host.textContent).toContain('с завершёнными (0)');
    // В фильтре статусов нет статусов продукта Б («Заморожен», «Архив»).
    expect(await optionLabels('projects-status-filter')).toEqual(['Все статусы', 'Активен']);

    // Переключаемся на продукт Б (2 завершённых, 0 открытых): пустое состояние считает только продукт Б.
    scope.value = new Set([8, 9]);
    await flush();
    expect(host.textContent).toContain('с завершёнными (2)');
    expect(host.textContent).toContain('Завершённых — 2');
    expect(await optionLabels('projects-status-filter')).toEqual(['Все статусы', 'Заморожен', 'Архив']);

    // Выбираем статус продукта Б, затем возвращаемся к продукту А: фильтр статусов сбрасывается.
    await chooseOption('projects-status-filter', 'Заморожен');
    await flush();
    expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
    scope.value = new Set([7]);
    await flush();
    expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(host.textContent).toContain('Проект А1');

    // У продукта без проектов в аналитике пустое состояние не обещает завершённые из других продуктов.
    scope.value = new Set([999]);
    await flush();
    expect(host.textContent).toContain('с завершёнными (0)');
    expect(host.textContent).not.toContain('Завершённых — 2');
    expect(await optionLabels('projects-status-filter')).toEqual(['Все статусы']);
  });
});
