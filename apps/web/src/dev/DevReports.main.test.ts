// @vitest-environment happy-dom
// «Отчёты» (GitLab #396): из числа открываются его задачи, узкое место названо, пустое и ошибка объяснены.
import { chooseOption, optionLabels, selectText } from './dev-select.test-helper';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { reportMain } from './report-main.fixture';

const mocks = vi.hoisted(() => ({ main: vi.fn(), tasks: vi.fn() }));
vi.mock('../api', () => ({ api: { devReports: mocks, boards: {} } }));
vi.mock('./DevExportMenu.vue', () => ({ default: { props: ['cards'], setup: (p: { cards?: unknown }) => () => h('output', JSON.stringify(p.cards ?? null)) } }));
for (const part of ['DevReportsBoard', 'DevReportsMine', 'DevReportsNow', 'DevReleaseReport', 'DevVelocity', 'DevWorkloadView']) {
  vi.doMock(`./${part}.vue`, () => ({ __esModule: true, default: { render: () => h('i', { 'data-part': part }) } }));
}
const { default: DevReports } = await import('./DevReports.vue');

const flush = async () => { for (let i = 0; i < 3; i += 1) { await vi.dynamicImportSettled(); await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
let app: App | undefined;
const opened = { record: vi.fn(), board: vi.fn() };
const q = (test: string) => document.querySelector<HTMLElement>(`[data-test="${test}"]`);
const press = async (el: HTMLElement | null) => {
  el!.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
  el!.click();
  await flush();
};
const tab = (key: string) => press(q(`reports-tab-${key}`));
async function mount(projectId: number | null = 7): Promise<void> {
  const host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(DevReports, { boards: [], results: [], projectId, projectName: 'Портал', onOpenRecord: opened.record, onOpenBoard: opened.board }) });
  app.mount(host);
  await flush();
}
beforeEach(() => { vi.clearAllMocks(); mocks.main.mockResolvedValue(reportMain()); mocks.tasks.mockResolvedValue([]); });
afterEach(() => { app?.unmount(); app = undefined; document.body.innerHTML = ''; });

describe('главное', () => {
  it('четыре числа, узкое место и прогноз с датами 50, 85 и 95%', async () => {
    await mount();
    expect(q('report-subtitle')!.textContent).toContain('Портал · последние 2 спринта');
    expect(q('report-tile-speed')!.textContent).toContain('8 очков');
    expect(q('report-tile-cycle')!.textContent).toContain('было 5,1');
    expect(q('report-tile-returns')!.textContent).toContain('из них 3 у ERP-12');
    expect(q('report-bottleneck')!.textContent).toContain('Проверка и ревью');
    for (const text of ['шанс 50%', 'шанс 85%', 'шанс 95%', 'срок, успеваем', 'осталось 2 задачи']) expect(q('report-release')!.textContent).toContain(text);
    expect(q('report-bar-sprint-2')!.querySelector('[data-tone]')!.getAttribute('data-tone')).toBe('current');
  });

  it('из числа открываются ровно те задачи, по которым оно посчитано', async () => {
    mocks.tasks.mockResolvedValue([{ id: 12, key: 'ERP-12', title: 'Вход по коду', statusKey: 'done', statusName: 'Готово', statusActive: false, estimate: 5, dueAt: null, projectName: 'Портал', boardName: null, columnName: null, assignees: [] }]);
    await mount();
    await press(q('report-speed')!.querySelector('[data-test="report-bar-sprint-1"]'));
    expect(mocks.tasks).toHaveBeenLastCalledWith([11, 12]);
    await press(q('report-returns')!.querySelector('[data-test="report-bar-sprint-1"]'));
    expect(mocks.tasks).toHaveBeenLastCalledWith([12]);
    await press(q('report-days-review'));
    expect(mocks.tasks).toHaveBeenLastCalledWith([12]);
    expect(q('report-tasks')!.textContent).toContain('1,6 дня');
    await press(q('report-tasks')!.querySelector('li button'));
    expect(opened.record).toHaveBeenLastCalledWith(12);
    await press(q('report-standing-review'));
    expect(mocks.tasks).toHaveBeenLastCalledWith([14]);
  });

  it('другой релиз и кнопка «Открыть релиз»', async () => {
    await mount();
    const other = (await optionLabels('report-release-select')).find((label) => label !== selectText('report-release-select'))!;
    await chooseOption('report-release-select', other);
    await flush();
    expect(mocks.main).toHaveBeenLastCalledWith(expect.objectContaining({ releaseId: 4, projectId: 7 }));
    await press([...q('report-release')!.querySelectorAll('button')].find((b) => b.textContent!.includes('Открыть релиз'))!);
    expect(opened.board).toHaveBeenCalledWith(30);
  });
});

describe('когда показать нечего', () => {
  it('пустой отчёт объясняет, откуда возьмутся числа', async () => {
    const empty = reportMain({ release: null, releases: [], periods: [] });
    mocks.main.mockResolvedValue({ ...empty, path: { ...empty.path, steps: [] } });
    await mount();
    expect(q('report-empty')!.textContent).toContain('Пока считать не по чему');
  });

  it('ошибку можно повторить', async () => {
    mocks.main.mockRejectedValueOnce(new Error('Сервер не ответил'));
    await mount();
    const alert = document.querySelector<HTMLElement>('[role="alert"]')!;
    expect(alert.textContent).toContain('Сервер не ответил');
    await press(alert.querySelector('button'));
    expect(q('report-tile-speed')).not.toBeNull();
  });

  it('внешнему участнику скорости и релиза нет, остальное на месте', async () => {
    mocks.main.mockResolvedValue(reportMain({ speed: null, release: null, releases: [] }));
    await mount();
    expect(q('report-speed')).toBeNull();
    expect(q('report-tile-release')).toBeNull();
    expect(q('report-path')).not.toBeNull();
  });
});

describe('прежние отчёты на новых местах', () => {
  const parts = async (key: string) => { await tab(key); return [...document.querySelectorAll('[data-part]')].map((el) => el.getAttribute('data-part')); };
  it('над проектами — все, внутри проекта — те, что считаются по проекту', async () => {
    await mount(null);
    expect(await parts('speed')).toEqual(['DevReportsNow', 'DevVelocity']);
    expect(await parts('path')).toEqual(['DevReportsBoard']);
    expect(await parts('quality')).toEqual(['DevReleaseReport']);
    expect(await parts('people')).toEqual(['DevReportsMine', 'DevWorkloadView']);
    app!.unmount();
    document.body.innerHTML = '';
    await mount(7);
    expect(await parts('speed')).toEqual([]);
    expect(await parts('path')).toEqual(['DevReportsBoard']);
    expect(await parts('quality')).toEqual(['DevReleaseReport']);
    expect(await parts('people')).toEqual(['DevWorkloadView']);
  });
  it('выгружаются задачи открытой вкладки', async () => {
    await mount();
    const file = () => document.querySelector('header output')!.textContent;
    expect(file()).toBe('[{"id":11},{"id":12},{"id":13}]');
    await tab('quality');
    expect(file()).toBe('[{"id":12}]');
    await tab('deploys');
    expect(file()).toBe('[{"id":11}]');
  });
});
