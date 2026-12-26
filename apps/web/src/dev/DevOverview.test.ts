// @vitest-environment happy-dom
// «Обзор проекта» (GitLab #390): что видно, куда ведут строки и карточки, что остаётся без схемы выкладки.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import type { AttentionTask, ProjectOverview } from '../api/dev-overview';
import { codePath, NOW } from './code-path.fixture';

const { read, code, detail, health } = vi.hoisted(() => ({ read: vi.fn(), code: vi.fn(), detail: vi.fn(), health: vi.fn() }));
vi.mock('../api', () => ({ api: {
  devOverview: { read }, devCode: { read: code }, devProjectUpdates: { healthSummary: health },
  boards: { projectDetail: detail, projectAnalytics: vi.fn().mockResolvedValue([]) },
} }));
vi.mock('../auth', () => ({ currentUser: { value: { id: 1, isStaff: true } }, authHeader: () => ({}), clearAuth: vi.fn() }));
for (const path of ['DevProjectHeader', 'DevProjectBoards', 'DevProjectHistoryPanel', 'DevProjectUpdatesPanel', 'ProjectDocuments', 'MyWorkNewTask', 'DevExportMenu']) {
  vi.doMock(`./${path}.vue`, () => ({ default: { render: () => `[${path}]` } }));
}
const { default: DevOverview } = await import('./DevOverview.vue');

const task = (id: number, o: Partial<AttentionTask> = {}): AttentionTask => ({
  id, key: `ERP-${id}`, title: `Задача ${id}`, statusName: null, boardId: 3, dueAt: null, returns: 0, returned: false, since: null, blockedBy: [], assignees: [],
  path: { steps: ['К работе', 'В работе'], current: 1 }, estimate: 2, estimateScale: 'number', reasons: ['unassigned'], ...o,
});
const base: ProjectOverview = {
  projectId: 7, team: { lead: { name: 'Антон', role: 'team_lead' }, people: 5, agents: 2 },
  intake: { total: 12, stale: 3, staleBy: [{ name: 'Робот', kind: 'agent', count: 3 }], duty: 'Антон' }, backlog: { total: 90, ready: 24 },
  sprints: [{
    id: 1, source: 'sprint', boardId: 3, name: 'Спринт 24', startsOn: null, endsOn: null, tasks: 4, doneTasks: 1, points: 38, donePoints: 21, goal: 'Разбор',
    openPoints: 17, unestimated: 0, cancelled: 0, steps: [{ key: 'done', name: 'Готово', tasks: 1, points: 21 }],
  }],
  flow: null, velocity: null, release: null, milestone: null, events: [], decisions: [{ id: 31, title: 'Продукт над проектами', at: new Date(NOW).toISOString(), by: null }],
  attention: [task(340, { reasons: ['blocked'], blockedBy: [{ id: 211, key: 'AVR-211', title: 'Роли' }] }), task(365)],
};

let app: App | null = null;
let host: HTMLDivElement;
const on = { onOpenRecord: vi.fn(), onOpenScreen: vi.fn(), onOpenBoard: vi.fn(), onOpenPage: vi.fn(), onManage: vi.fn() };
async function mount(overview: ProjectOverview | Error, path = codePath()): Promise<void> {
  if (overview instanceof Error) read.mockRejectedValue(overview); else read.mockResolvedValue(overview);
  code.mockResolvedValue(path);
  host = document.body.appendChild(document.createElement('div'));
  app = createApp(DevOverview, { projectId: 7, boards: [], users: [], lastBoardId: null, actions: { visibility: true, rename: true, archive: true, remove: true }, ...on });
  app.mount(host);
  for (let i = 0; i < 4; i += 1) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); }
}
const find = (test: string): HTMLElement | null => document.querySelector(`[data-test="${test}"]`);
const press = (test: string, label?: string): void => {
  const root = find(test)!;
  (label ? [...root.querySelectorAll('button')].find((b) => b.textContent!.trim() === label)! : root).click();
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  health.mockResolvedValue({ items: [] });
  detail.mockResolvedValue({ projectId: 7, name: 'Team ERP', canCreateDocument: true, weeks: [], performers: [], tasks: { total: 3, open: 2, closed: 1, overdue: 0, unsorted: 0 } });
});
afterEach(() => { app?.unmount(); host.remove(); vi.restoreAllMocks(); });

describe('«Обзор проекта»', () => {
  it('карточки пути ведут на свои экраны', async () => {
    await mount(base);
    expect(find('overview-step-intake')!.textContent).toContain('3 старше суток');
    expect(find('overview-step-sprint-sprint-1')!.textContent).toContain('21 из 38');
    for (const step of ['intake', 'backlog', 'sprint-sprint-1']) press(`overview-step-${step}`);
    document.querySelector<HTMLElement>('[data-test^="overview-step-stage-"]')!.click();
    expect(on.onOpenScreen.mock.calls.flat()).toEqual(['intake', 'backlog', 'code']);
    expect(on.onOpenBoard).toHaveBeenCalledWith(3);
  });

  it('без схемы выкладки этапов нет, а не нули', async () => {
    await mount(base, codePath({ scheme: 'none', stages: [] }));
    expect(document.querySelector('[data-test^="overview-step-stage-"]')).toBeNull();
  });

  it('строка внимания открывает место, где проблему решают', async () => {
    await mount(base, codePath({ mrs: { total: 0, items: [] } }));
    press('attention-t340', 'К блокеру');
    press('attention-t365', 'Назначить');
    press('attention-intake', 'В разбор');
    expect(on.onOpenRecord.mock.calls.flat()).toEqual([211, 365]);
    expect(on.onOpenScreen).toHaveBeenCalledWith('intake');
    expect(find('overview-attention')!.textContent).toContain('Требует внимания · 3');
    press('overview-decisions', 'Продукт над проектами');
    expect(on.onOpenPage).toHaveBeenCalledWith(31);
  });

  it('проблем больше, чем видно сразу: число в заголовке — все, «Показать ещё» открывает остальные', async () => {
    await mount({ ...base, attention: Array.from({ length: 60 }, (_, i) => task(i + 1)) }, codePath({ mrs: { total: 0, items: [] } }));
    const rows = (): number => find('overview-attention')!.querySelectorAll('li').length;
    expect(find('overview-attention')!.textContent).toContain('Требует внимания · 61');
    expect(rows()).toBe(7);
    expect(find('attention-more')!.textContent).toBe('Показать ещё 54');
    find('attention-more')!.click();
    await nextTick();
    expect(rows()).toBe(61);
  });

  it('прежняя карточка проекта на месте: все разделы и управление; проект с задачами не удалить', async () => {
    await mount(base);
    expect(find('project-detail-tabs')!.textContent!.replace(/\s+/g, ' ')).toMatch(/Документы.*Апдейты.*История и план.*Доски и спринты.*Команда.*Цифры/);
    press('project-manage-archive');
    expect(on.onManage).toHaveBeenCalledWith('archive', 7);
    expect(find('project-manage-remove')).toBeNull();
  });

  it('обзор не собрался — карточка проекта всё равно открыта', async () => {
    await mount(new Error('Сервер не ответил'));
    expect(document.body.textContent).toContain('Сервер не ответил');
    expect(find('overview-about')).not.toBeNull();
  });

  it('у продукта с двумя ответственными показаны оба (GitLab #426)', async () => {
    await mount({
      ...base,
      team: {
        lead: { name: 'Антон', role: 'owner' },
        leads: [{ name: 'Антон', role: 'owner' }, { name: 'Виктор', role: 'owner' }],
        people: 5, agents: 2,
      },
    });
    expect(find('overview-subtitle')!.textContent).toContain('ответственные Антон, Виктор');
  });

  it('у продукта с двумя тимлидами показаны оба, а со старым ответом (только lead) прежний формат цел', async () => {
    await mount(base);
    expect(find('overview-subtitle')!.textContent).toContain('тимлид Антон');
    app?.unmount(); host.remove();
    await mount({
      ...base,
      team: {
        lead: { name: 'Антон', role: 'team_lead' },
        leads: [{ name: 'Антон', role: 'team_lead' }, { name: 'Виктор', role: 'team_lead' }],
        people: 5, agents: 0,
      },
    });
    expect(find('overview-subtitle')!.textContent).toContain('тимлиды Антон, Виктор');
  });
});
