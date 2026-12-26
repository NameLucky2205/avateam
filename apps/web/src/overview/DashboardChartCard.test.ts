// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { ReportConfig } from '../api';
import { useOverview } from './use-overview';
import Dashboard from '../OverviewDashboard.vue';

const mocks = vi.hoisted(() => ({ overview: vi.fn(), runReport: vi.fn(), drillReport: vi.fn(), sectionOpen: vi.fn() }));
vi.mock('../api', () => ({ api: mocks }));
vi.mock('../auth', () => ({ sectionOpen: mocks.sectionOpen }));
vi.mock('../calendar/CalendarWidget.vue', () => ({ default: () => null }));
vi.mock('../tasks/TaskScopePicker.vue', () => ({ default: () => null }));
vi.mock('./MyDayPanel.vue', () => ({ default: () => null }));
vi.mock('./TopsPanel.vue', () => ({ default: () => null }));
vi.mock('./FunnelPanel.vue', () => ({ default: () => null }));
vi.mock('./DeadlinesPanel.vue', () => ({ default: () => null }));
vi.mock('./ActivityPanel.vue', () => ({ default: () => null }));

const store = useOverview();
const open = vi.fn();
const navigate = vi.fn();
const range = { dateFrom: '2026-10-12T15:00:00.000Z', dateTo: '2026-10-19T15:00:00.000Z' };
const group = { line: range.dateFrom, bar: 'Ирина', pie: 'Сайт' };
let app: App;
let host: HTMLElement;
async function flush() {
  await nextTick();
  await Promise.resolve();
  await nextTick();
  await Promise.resolve();
  await nextTick();
}
async function mount() {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(Dashboard, { teamId: 7, onOpenRecord: open, onNavigate: navigate }) });
  app.mount(host);
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  store.setScope('team');
  store.setPeriod('week');
  mocks.sectionOpen.mockReturnValue(true);
  mocks.overview.mockResolvedValue({
    window: range, kpis: [], myDay: { todayTasks: [], overdueTasks: [], myDeals: [] },
  });
  mocks.runReport.mockImplementation(async (cfg: ReportConfig) => {
    const key = group[cfg.chartType as keyof typeof group];
    const row = { key, label: key, value: cfg.chartType === 'line' ? 3500 : 26, recordCount: cfg.chartType === 'line' ? 26 : undefined };
    return { rows: [row], metricLabel: 'Показатель', total: row.value };
  });
  mocks.drillReport.mockImplementation(async (_cfg: ReportConfig, { page }: { page: number }) => ({
    total: 26,
    rows: Array.from({ length: page === 1 ? 25 : 1 }, (_, index) => ({
      id: 25 * (page - 1) + index + 1, title: `Группа ${page}`, objectTypeName: 'Запись',
    })),
  }));
});
afterEach(() => {
  app?.unmount();
  host?.remove();
});

describe('Графики «Обзора»', () => {
  it.each([
    ['line', '#ov-sales svg circle'],
    ['pie', '#ov-sources svg[role="img"] path'],
    ['bar', '#ov-workload [role=button]'],
  ] as const)('график %s передаёт тот же срез и ключ на обе страницы', async (chart, selector) => {
    await mount();
    const [config, rangeAtRun] = mocks.runReport.mock.calls.find(([cfg]) => cfg.chartType === chart)!;
    expect(rangeAtRun).toEqual({ ...range, teamId: 7, ...(chart === 'bar' ? {} : { overviewScope: 'team' }) });
    if (chart === 'line') expect(host.querySelector('#ov-sales')?.textContent).toContain('сделок 26');
    if (chart === 'bar') expect(host.querySelector('#ov-workload')?.textContent).toContain('Поставлено за период');
    host.querySelector(selector)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
    const keys = { rowKey: group[chart], colKey: null, limit: 25 };
    expect(mocks.drillReport).toHaveBeenLastCalledWith(config, { ...keys, page: 1 }, rangeAtRun);
    const dialog = () => document.querySelector<HTMLElement>('[role=dialog]')!;
    expect(dialog().querySelectorAll('li')).toHaveLength(25);
    [...dialog().querySelectorAll('button')].find((item) => item.textContent?.includes('Далее'))!.click();
    await flush();
    expect(mocks.drillReport).toHaveBeenLastCalledWith(config, { ...keys, page: 2 }, rangeAtRun);
    expect(dialog().querySelectorAll('li')).toHaveLength(1);
    dialog().querySelector('li button')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(open).toHaveBeenCalledWith(26);
  });

  it('после ошибки второй страницы повторяет запрос той же страницы', async () => {
    await mount();
    host.querySelector('#ov-sales svg circle')!.dispatchEvent(new MouseEvent('click'));
    await flush();
    const dialog = () => document.querySelector<HTMLElement>('[role=dialog]')!;
    const click = (name: string) => [...dialog().querySelectorAll('button')].find((item) => item.textContent?.includes(name))!.click();
    mocks.drillReport.mockRejectedValueOnce(new Error('Ошибка сети'));
    click('Далее');
    await flush();
    expect(dialog().textContent).toContain('Ошибка сети');
    click('Повторить');
    await flush();
    expect(mocks.drillReport.mock.calls.map(([, params]) => params.page)).toEqual([1, 2, 2]);
    expect(dialog().textContent).toContain('Группа 2');
    expect(dialog().textContent).toContain('26–26 из 26');
  });

  it('считает доли источников по всей выборке при ограничении в 50 групп', async () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ key: String(i), label: `Источник ${i}`, value: 1 }));
    mocks.runReport.mockImplementation(async (cfg: ReportConfig) => cfg.chartType === 'pie'
      ? { rows, metricLabel: 'Сделки', total: 60, groupCount: 60, truncated: true }
      : { rows: [], metricLabel: 'Показатель', total: 0 });
    mocks.drillReport.mockResolvedValue({ total: 60, rows: [{ id: 1, title: 'Сделка', objectTypeName: 'Сделка' }] });
    await mount();
    const card = host.querySelector<HTMLElement>('#ov-sources')!;
    expect(card.querySelector('svg[role=img] text:last-child')?.textContent).toBe('60');
    expect(card.querySelector('svg[role=img] path title')?.textContent).toContain('1.7%');
    expect(card.querySelector('li[role=button]')?.textContent).toContain('1.7%');
    expect(card.textContent).toContain('В остальных группах');
    expect(card.textContent).toContain('16.7%');
    expect(card.querySelectorAll('li[role=button]')).toHaveLength(50);
    card.querySelector<HTMLButtonElement>('button[aria-label^="Все записи"]')!.click();
    await flush();
    expect(mocks.drillReport).toHaveBeenCalledWith(
      expect.objectContaining({ dimension: { kind: 'field', fieldKey: 'source' } }),
      { rowKey: null, colKey: null, page: 1, limit: 25 }, { ...range, teamId: 7, overviewScope: 'team' },
    );
  });

  it('из пустого графика открывает соответствующий список', async () => {
    mocks.runReport.mockResolvedValue({ rows: [], metricLabel: 'Показатель', total: 0 });
    await mount();
    for (const selector of ['#ov-sales', '#ov-sources', '#ov-workload']) {
      const buttons = host.querySelectorAll<HTMLButtonElement>(selector + ' button');
      [...buttons].find((item) => item.textContent?.includes('Открыть'))!.click();
      expect(navigate).toHaveBeenLastCalledWith(selector === '#ov-workload' ? { type: 'task', filter: 'open' } : { type: 'deal' });
    }
  });

  it('«Все» снимает ограничение точки, сохраняя срез и период', async () => {
    await mount();
    for (const scope of ['all', 'mine'] as const) {
      store.setScope(scope);
      await flush();
      const last = mocks.runReport.mock.calls.slice(-3).filter(([cfg]) => cfg.objectTypeKey === 'deal');
      expect(last).toHaveLength(2);
      for (const [, params] of last) expect(params.overviewScope).toBe(scope);
    }
    host.querySelector<HTMLButtonElement>('#ov-sales button[aria-label^="Все записи"]')!.click();
    await flush();
    expect(mocks.drillReport).toHaveBeenCalledWith(
      expect.objectContaining({ objectTypeKey: 'deal' }), expect.objectContaining({ rowKey: null, colKey: null }),
      { ...range, teamId: 7, overviewScope: 'mine' },
    );
  });

  it('при закрытом разделе нет запросов отчётов и кнопок перехода', async () => {
    mocks.sectionOpen.mockReturnValue(false);
    await mount();
    expect(mocks.runReport).not.toHaveBeenCalled();
    expect(host.querySelector('#ov-sales button')).toBeNull();
    expect(host.querySelector('#ov-sales')?.textContent).toContain('Раздел «Отчёты» закрыт');
  });
});
