// @vitest-environment happy-dom
// Экран «Проекты» (GitLab #389): переходы из ячеек, «Указать продукт», чего не хватает продукту, вид «Аналитика».
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setLocale } from '@/i18n';

const mocks = vi.hoisted(() => ({ overview: vi.fn(), projectCode: vi.fn(), saveProjectCode: vi.fn(), emits: vi.fn() }));
vi.mock('../api', () => ({ api: { devProjects: { overview: mocks.overview }, boards: { projectCode: mocks.projectCode, saveProjectCode: mocks.saveProjectCode } } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('./board-prefs-store', async () => {
  const { ref } = await import('vue');
  const favProjects = ref<string[]>([]);
  return { favProjects, setFavProjects: (keys: string[]) => { favProjects.value = keys; } };
});
import DevProjectsScreen from './DevProjectsScreen.vue';

const project = (id: number, title: string, over = {}) => ({
  id, title, status: 'В работе', finished: false, kind: 'internal', codeMode: 'gitlab', taskKey: null, logoUrl: null, parentId: 1, isProductRoot: false,
  product: { id: 1, title: 'Продукт' }, repo: 'a/b', repos: 1, hasOwner: true, people: 2, agents: 1, mine: false,
  tasks: { total: 100, open: 60, overdue: 0, unsorted: 0 }, intake: 7, backlog: 64, sprint: null, activeSprints: 0, flow: { inWork: 2, limit: null, usesSprints: false },
  release: null, health: null, ...over,
});
const DATA = {
  products: [{
    id: 1, title: 'Продукт', logoUrl: null, hasOwner: true, projects: 2, schemeProjectId: null, prod: null, test: null, release: null, openReleases: 0, forecast: null,
  }],
  projects: [
    project(1, 'Продукт', { parentId: null, isProductRoot: true }),
    project(3, 'Платформа', { tasks: { total: 100, open: 60, overdue: 12, unsorted: 0 }, sprint: { name: 'Спринт 24', boardId: 11, startsOn: null, endsOn: null, tasks: 4, doneTasks: 1, points: 0, donePoints: 0 } }),
    project(9, 'Инструменты', { parentId: null, product: null }),
  ],
};
let app: App;
let host: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 4; i += 1) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
const on = (name: string) => (...args: unknown[]) => mocks.emits(name, ...args);
async function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp({ render: () => h(DevProjectsScreen as never, {
    boards: [], strip: { products: [], external: 0, unsorted: 0 }, scope: 'all', scopeIds: null, archived: 0,
    projectActions: () => ({ visibility: true, rename: true, archive: true }),
    onOpen: on('open'), onOpenBoard: on('board'), onOpenSettings: on('settings'), onChanged: on('changed'),
  } as never, { analytics: ({ openId }: { openId: number | null }) => h('div', { 'data-test': 'analytics' }, `аналитика ${openId}`) }) });
  app.mount(host);
  await flush();
}
const at = (test: string, root: ParentNode = document) => root.querySelector<HTMLElement>(`[data-test="${test}"]`);
const click = async (el: HTMLElement | null) => { el!.click(); await flush(); };

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.overview.mockResolvedValue(DATA);
  mocks.projectCode.mockResolvedValue({ kind: 'internal', isProduct: true, taskKey: 'TL', parentId: null, isProductRoot: false, codeMode: 'gitlab', externalUrl: '', repos: [{ id: 4 }], canManage: true });
  mocks.saveProjectCode.mockResolvedValue({});
});
afterEach(() => { app.unmount(); host.remove(); });

it('в строке видно, кто отстаёт и почему, а ячейки ведут на нужный экран', async () => {
  await mount();
  const row = at('project-3')!;
  expect(at('cell-state', row)!.textContent).toContain('отстаёт');
  expect(at('cell-state', row)!.textContent).toContain('12 просрочено');
  await click(at('cell-intake', row));
  await click(at('cell-backlog', row));
  await click(at('cell-sprint', row));
  await click(at('open-project', row));
  expect(mocks.emits.mock.calls).toEqual([['open', 'intake', 3], ['open', 'backlog', 3], ['board', 11, 3], ['open', 'overview', 3]]);
});

it('продукту без схемы и релиза сказано, чего не хватает и где задать', async () => {
  await mount();
  await click(at('no-scheme')!.querySelector('button'));
  await click(at('no-release')!.querySelector('button'));
  expect(mocks.emits.mock.calls).toEqual([['settings', 1, 'deploy'], ['open', 'roadmap', 1]]);
});

it('«Указать продукт» меняет только продукт: ключ и репозитории проекта остаются', async () => {
  await mount();
  await click(at('assign', at('project-9')!));
  await click(at('assign-1'));
  await click(at('assign-save'));
  expect(mocks.saveProjectCode).toHaveBeenCalledWith(9, { kind: 'internal', isProduct: true, taskKey: 'TL', parentId: 1, isProductRoot: false, codeMode: 'gitlab', externalUrl: '', repoIds: [4] });
  expect(mocks.overview).toHaveBeenCalledTimes(2);
});

it('избранное отбирается, прежний список открывается видом «Аналитика»', async () => {
  await mount();
  await click(at('toggle-fav', at('project-9')!));
  await click(at('filter-fav'));
  expect([...document.querySelectorAll('[data-test^="project-"]')].map((el) => el.getAttribute('data-test'))).toEqual(['project-9']);
  await click(at('view-analytics'));
  expect(at('analytics')!.textContent).toBe('аналитика null');
  expect(at('projects-table')).toBeNull();
});

it('карточка продукта показывает только этапы своей схемы выкладки (GitLab #426)', async () => {
  mocks.overview.mockResolvedValue({
    ...DATA,
    products: [
      { ...DATA.products[0]!, id: 1, title: 'Team ERP', schemeProjectId: 1, stages: ['prod'], prod: { stage: 'Прод', version: '0.6.1', sha: '12345678', at: null, repo: 'avateam/avateam' }, test: null },
      { ...DATA.products[0]!, id: 2, title: 'Платформа', schemeProjectId: 2, stages: ['prod', 'test'], prod: null, test: null },
    ],
  });
  await mount();
  const erp = at('product-1')!;
  expect(at('stand-prod', erp)).not.toBeNull();
  expect(at('stand-test', erp)).toBeNull();
  const av = at('product-2')!;
  expect(at('stand-prod', av)).not.toBeNull();
  expect(at('stand-test', av)).not.toBeNull();
});

it('переводит заголовки таблицы проектов в EN реактивно и даёт колонке Backlog достаточную ширину', async () => {
  try {
    await mount();
    await setLocale('en', { persistRemote: false });
    await flush();
    const table = at('projects-table')!;
    const grid = table.firstElementChild as HTMLElement;
    expect(grid.className).toContain('4.75rem');
    const headers = [...grid.firstElementChild!.querySelectorAll('span')].map((el) => el.textContent?.trim());
    expect(headers).toEqual(['Project', 'Team', 'Triage', 'Backlog', 'Current sprint', 'Share in release', 'State', '']);
  } finally {
    await setLocale('ru', { persistRemote: false });
  }
});
