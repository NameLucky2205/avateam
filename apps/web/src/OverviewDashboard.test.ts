// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';

// Календарь на «Обзоре» не ждёт /api/overview (перенос 3811f538 из origin/main):
// раньше виджет сидел под `v-if="data"`, стартовал последним, а упавший обзор
// прятал его вовсе.

const { overview } = vi.hoisted(() => ({ overview: vi.fn() }));
vi.mock('./api', () => ({ api: { overview } }));

function stub(name: string) {
  return { default: defineComponent({ name, render: () => h('div', { 'data-stub': name }) }) };
}
vi.mock('./calendar/CalendarWidget.vue', () => stub('CalendarWidget'));
vi.mock('./overview/KpiCard.vue', () => stub('KpiCard'));
vi.mock('./overview/MyDayPanel.vue', () => stub('MyDayPanel'));
vi.mock('./overview/DashboardChartCard.vue', () => stub('DashboardChartCard'));
vi.mock('./overview/FunnelPanel.vue', () => stub('FunnelPanel'));
vi.mock('./overview/TopsPanel.vue', () => stub('TopsPanel'));
vi.mock('./overview/DeadlinesPanel.vue', () => stub('DeadlinesPanel'));
vi.mock('./overview/ActivityPanel.vue', () => stub('ActivityPanel'));
vi.mock('./overview/SegmentControl.vue', () => stub('SegmentControl'));

const { default: OverviewDashboard } = await import('./OverviewDashboard.vue');

let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async (): Promise<void> => { await new Promise((r) => setTimeout(r, 0)); await nextTick(); };

async function mount(): Promise<HTMLDivElement> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(OverviewDashboard);
  app.mount(host);
  await flush();
  return host;
}

/** Порядок секций на странице — по якорям id="ov-…". */
function sectionOrder(root: HTMLElement): string[] {
  return [...root.querySelectorAll('[id^="ov-"]')].map((el) => el.id);
}

const DATA = {
  kpis: [], myDay: { todayTasks: [], overdueTasks: [], myDeals: [] },
  topOwners: [], topDeals: [], upcomingDeadlines: [],
};

beforeEach(() => { overview.mockReset(); });
afterEach(() => { app?.unmount(); host?.remove(); app = undefined; host = undefined; });

describe('«Обзор»: календарь независим от /api/overview', () => {
  it('пока обзор грузится, календарь уже на странице', async () => {
    overview.mockReturnValue(new Promise(() => { /* ответа нет */ }));
    const root = await mount();
    expect(root.querySelector('[data-stub="CalendarWidget"]')).not.toBeNull();
    expect(root.querySelector('[data-stub="KpiCard"], #ov-kpi')).toBeNull();
  });

  it('упавший обзор не прячет календарь, не показывает «Нет данных для обзора» и даёт кнопку «Повторить» (#655)', async () => {
    overview
      .mockRejectedValueOnce(new Error('Внутренняя ошибка сервера (500)'))
      .mockResolvedValueOnce(DATA);
    const root = await mount();
    const alert = root.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Внутренняя ошибка сервера (500)');
    expect(root.textContent).not.toContain('Нет данных для обзора');
    expect(root.querySelector('[data-stub="CalendarWidget"]')).not.toBeNull();

    const retryBtn = alert?.querySelector<HTMLButtonElement>('button');
    expect(retryBtn?.textContent).toContain('Повторить');
    retryBtn!.click();
    await flush();

    expect(overview).toHaveBeenCalledTimes(2);
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(root.querySelector('#ov-kpi')).not.toBeNull();
  });

  it('с данными порядок секций прежний: показатели → мой день → календарь → графики', async () => {
    overview.mockResolvedValue(DATA);
    const root = await mount();
    const order = sectionOrder(root);
    expect(order.indexOf('ov-kpi')).toBeLessThan(order.indexOf('ov-myday'));
    expect(order.indexOf('ov-myday')).toBeLessThan(order.indexOf('ov-calendar'));
    expect(order.indexOf('ov-calendar')).toBeLessThan(order.indexOf('ov-sales'));
    expect(root.querySelectorAll('[data-stub="CalendarWidget"]')).toHaveLength(1);
    const header = root.querySelector('header')!;
    expect(header.className).toContain('sticky');
    expect(header.className).toContain('-top-4');
    expect(header.className).not.toMatch(/(^|\s)top-0(\s|$)/);
  });
});
