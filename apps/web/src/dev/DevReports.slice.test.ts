// @vitest-environment happy-dom
// Срез отчётов по коду и направлению, доски продуктов (GitLab #361).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { chooseOption } from './dev-select.test-helper';

const mocks = vi.hoisted(() => ({ managerReport: vi.fn(), flowMetrics: vi.fn(), executiveReport: vi.fn() }));
const main = vi.hoisted(() => vi.fn());
vi.mock('../api', () => ({
  api: { boards: {
    developerReport: async () => ({ cards: [], points: 0, inProgress: 0, overdue: 0, closedLast30: 0 }),
    ...mocks,
  }, devReports: { main, tasks: async () => [] } },
}));
// Меню выгрузки показывает, с какими параметрами отчёт уйдёт в файл.
vi.mock('./DevExportMenu.vue', async () => {
  const vue = await import('vue');
  return { __esModule: true, default: vue.defineComponent({
    props: { endpoint: String, params: Object },
    setup: (props) => () => vue.h('i', {
      'data-test': 'export-menu', 'data-endpoint': props.endpoint, 'data-params': JSON.stringify(props.params ?? {}),
    }),
  }) };
});
vi.mock('./DevCumulativeFlow.vue', () => ({ __esModule: true, default: { render: () => null } }));
vi.mock('./DevVelocity.vue', () => ({ __esModule: true, default: { render: () => null } }));
vi.mock('./DevReleaseReport.vue', async () => {
  const vue = await import('vue');
  return { __esModule: true, default: vue.defineComponent({
    props: { slice: String, discipline: String, projectId: Number },
    setup: (props) => () => vue.h('i', { 'data-test': 'releases', 'data-slice': props.slice, 'data-project': props.projectId }),
  }) };
});
vi.mock('./DevWorkloadView.vue', async () => {
  const vue = await import('vue');
  return { __esModule: true, default: vue.defineComponent({
    props: { slice: String, discipline: String, boards: Array, projectId: Number },
    setup: (props) => () => vue.h('i', {
      'data-test': 'workload', 'data-slice': props.slice, 'data-discipline': props.discipline ?? '', 'data-project': props.projectId,
    }),
  }) };
});
import DevReports from './DevReports.vue';
import type { Board } from '../api';
import { reportMain } from './report-main.fixture';

// Части экрана подгружаются отдельно, поэтому ждём чуть дольше одного ответа.
const flush = async () => { for (let i = 0; i < 3; i += 1) { await vi.dynamicImportSettled(); await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
let app: App;
let host: HTMLDivElement;
const q = <T extends Element = HTMLElement>(test: string) => host.querySelector<T>(`[data-test="${test}"]`);
/** Выгрузка части экрана, а не общая кнопка в шапке. */
const fileOf = (part: string) => q(part)!.querySelector('[data-test="export-menu"]')!;
const click = async (label: string) => {
  const button = [...host.querySelectorAll('button')].find((el) => el.textContent?.trim().startsWith(label))!;
  button.dispatchEvent(new MouseEvent('mousedown', { button: 0 }));
  button.click();
  await flush();
};
const basis = (over: Record<string, unknown> = {}) => ({ slice: 'all', discipline: null, tasks: 120, boardTasks: 120, meetings: 0, ...over });

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.managerReport.mockResolvedValue({ load: [], unassigned: 0, risks: [], basis: basis({ meetings: 5 }) });
  mocks.flowMetrics.mockResolvedValue(null);
  mocks.executiveReport.mockResolvedValue([]);
  main.mockResolvedValue(reportMain());
  host = document.createElement('div');
  document.body.append(host);
  const boards = [{ id: 7, name: 'Доска 7', totalCount: 2 }] as Board[];
  app = createApp({ render: () => h(DevReports, { boards, results: [] }) });
  app.mount(host);
  await flush();
});
afterEach(() => { app.unmount(); host.remove(); });

describe('срез отчёта руководителя', () => {
  it('по умолчанию — все задачи; подпись называет число задач и встречи', async () => {
    await click('Путь задачи');
    expect(mocks.managerReport).toHaveBeenLastCalledWith(7, { slice: 'all', discipline: null });
    expect(mocks.flowMetrics).toHaveBeenLastCalledWith(7, { slice: 'all', discipline: null });
    expect(q('report-slice-all')!.getAttribute('aria-pressed')).toBe('true');
    expect(q('report-basis')!.textContent).toContain('по всем задачам доски: 120');
    expect(q('report-basis')!.textContent).toContain('встреч и звонков: 5');
  });

  it('срез и направление уходят в оба запроса, подпись — по ответу сервера', async () => {
    await click('Путь задачи');
    mocks.managerReport.mockResolvedValue({ load: [], unassigned: 0, risks: [], basis: basis({ slice: 'nocode', tasks: 14 }) });
    q<HTMLButtonElement>('report-slice-nocode')!.click();
    await flush();
    expect(mocks.managerReport).toHaveBeenLastCalledWith(7, { slice: 'nocode', discipline: null });
    expect(mocks.flowMetrics).toHaveBeenLastCalledWith(7, { slice: 'nocode', discipline: null });
    expect(q('report-basis')!.textContent).toBe('Посчитано по 14 задачам из 120 на доске: срез «без кода».');

    mocks.managerReport.mockResolvedValue({ load: [], unassigned: 0, risks: [], basis: basis({ slice: 'nocode', discipline: 'design', tasks: 1 }) });
    await chooseOption('report-discipline', 'UX/UI');
    await flush();
    expect(mocks.managerReport).toHaveBeenLastCalledWith(7, { slice: 'nocode', discipline: 'design' });
    expect(q('report-basis')!.textContent).toBe('Посчитано по 1 задаче из 120 на доске: срез «без кода», направление «UX/UI».');
  });

  it('«По людям» получает тот же срез, что выбран в отчёте руководителя', async () => {
    await click('Путь задачи');
    q<HTMLButtonElement>('report-slice-nocode')!.click();
    await flush();
    await click('По людям');
    expect(q('workload')!.getAttribute('data-slice')).toBe('nocode');
    expect(q('report-slice-nocode')!.getAttribute('aria-pressed')).toBe('true');
    q<HTMLButtonElement>('report-slice-code')!.click();
    await flush();
    expect(q('workload')!.getAttribute('data-slice')).toBe('code');
  });

  it('«Качество» получает тот же срез', async () => {
    await click('Путь задачи');
    q<HTMLButtonElement>('report-slice-code')!.click();
    await flush();
    await click('Качество');
    expect(q('releases')!.getAttribute('data-slice')).toBe('code');
    expect(q('report-slice-code')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('выгрузка уходит с тем же срезом, что на экране; «все» параметров не добавляет', async () => {
    await click('Путь задачи');
    expect(fileOf('report-board').getAttribute('data-endpoint')).toBe('/api/dev/export/board/7');
    expect(fileOf('report-board').getAttribute('data-params')).toBe('{}');
    q<HTMLButtonElement>('report-slice-code')!.click();
    await flush();
    await chooseOption('report-discipline', 'Backend');
    await flush();
    expect(JSON.parse(fileOf('report-board').getAttribute('data-params')!)).toEqual({ slice: 'code', discipline: 'backend' });
  });
});

describe('«Идёт сейчас»: внутренние и внешние проекты', () => {
  const board = (id: number, projectKind: 'internal' | 'external' | null) => ({
    id, name: `Доска ${id}`, projectName: `Проект ${id}`, kind: 'kanban', endsOn: null,
    totalCards: 4, doneCards: 1, totalPoints: 0, donePoints: 0, projectKind, isProduct: projectKind === 'internal',
  });
  const KIND_LABELS: Record<string, string> = { '': 'Проекты: все', internal: 'Внутренние', external: 'Внешние' };
  const pick = async (value: string) => {
    await chooseOption('executive-kind', KIND_LABELS[value] ?? value);
    await flush();
  };

  it('выбор типа оставляет доски внутренних или внешних проектов, меняет подпись и уходит в выгрузку', async () => {
    mocks.executiveReport.mockResolvedValue([board(1, 'internal'), board(2, 'external'), board(3, null)]);
    await click('Скорость');
    expect(host.textContent).toContain('Доска 1');
    expect(host.textContent).toContain('Доска 3');
    expect(q('executive-basis')!.textContent).toContain('всем задачам открытых досок');
    await pick('internal');
    expect(host.textContent).toContain('Доска 1');
    expect(host.textContent).not.toContain('Доска 2');
    expect(host.textContent).not.toContain('Доска 3');
    expect(q('executive-basis')!.textContent).toContain('внутренних проектов');
    expect(JSON.parse(fileOf('report-now').getAttribute('data-params')!)).toEqual({ kind: 'internal' });
    await pick('external');
    expect(host.textContent).toContain('Доска 2');
    expect(host.textContent).not.toContain('Доска 1');
    expect(q('executive-basis')!.textContent).toContain('внешних проектов');
  });

  it('старый сервер шлёт только «Продукт» — он читается как внутренний; тип нигде не указан — выбора нет', async () => {
    mocks.executiveReport.mockResolvedValue([{ ...board(1, null), isProduct: true }, board(2, null)]);
    await click('Скорость');
    await pick('internal');
    expect(host.textContent).toContain('Доска 1');
    expect(host.textContent).not.toContain('Доска 2');
    app.unmount();
    mocks.executiveReport.mockResolvedValue([board(2, null)]);
    app = createApp({ render: () => h(DevReports, { boards: [{ id: 7, name: 'Доска 7', totalCount: 2 }] as Board[], results: [] }) });
    app.mount(host);
    await flush();
    await click('Скорость');
    expect(q('executive-kind')).toBeNull();
  });
});

describe('отчёты одного проекта (GitLab #387)', () => {
  it('вкладки те же, а проект уходит во все части', async () => {
    app.unmount();
    app = createApp({ render: () => h(DevReports, { boards: [{ id: 7, name: 'Доска 7', totalCount: 2 }] as Board[], results: [], projectId: 5 }) });
    app.mount(host);
    await flush();
    const tabs = [...host.querySelectorAll('[role="tab"]')].map((el) => el.textContent!.trim());
    expect(tabs).toEqual(['Главное', 'Скорость', 'Путь задачи', 'Качество', 'Выкладки', 'По людям', 'Агенты']);
    expect(main).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: 5, slice: 'all', discipline: null }));
    await click('Путь задачи');
    expect(mocks.managerReport).toHaveBeenLastCalledWith(7, { slice: 'all', discipline: null });
    await click('Качество');
    expect(q('releases')!.getAttribute('data-project')).toBe('5');
    await click('По людям');
    expect(q('workload')!.getAttribute('data-project')).toBe('5');
  });

  it('срез меняет и главное: сервер считает заново', async () => {
    q<HTMLButtonElement>('report-slice-nocode')!.click();
    await flush();
    expect(main).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: null, slice: 'nocode' }));
  });
});
