// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { useOverview } from './use-overview';
import type { OverviewFilter } from '../api';
import OverviewDashboard from '../OverviewDashboard.vue';

const mocks = vi.hoisted(() => ({ overview: vi.fn(), funnel: vi.fn(), overviewRecords: vi.fn() }));
vi.mock('../api', () => ({ api: mocks }));
vi.mock('../calendar/CalendarWidget.vue', () => ({ default: () => null }));
vi.mock('../tasks/TaskScopePicker.vue', () => ({ default: () => null }));
vi.mock('./DashboardChartCard.vue', () => ({ default: () => null }));
vi.mock('./ActivityPanel.vue', () => ({ default: () => null }));

const overview = useOverview();
const open = vi.fn();
const navigate = vi.fn();
const row = { id: 76, title: 'Встреча в пятницу', data: {}, statusName: 'В работе' };
const stage = { statusKey: 'order & check', statusName: 'Согласование', count: 28, sum: 7500, outcome: null };
let app: App;
let host: HTMLElement;
async function flush() {
  await nextTick();
  await Promise.resolve();
  await nextTick();
}
async function mount() {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(OverviewDashboard, { teamId: 12, teamName: 'Восток', onOpenRecord: open, onNavigate: navigate }) });
  app.mount(host);
  await flush();
}
function control(root: ParentNode, text: string) {
  const match = [...root.querySelectorAll<HTMLElement>('button, [role=button]')]
    .find((el) => el.textContent?.includes(text));
  expect(match, text).toBeDefined();
  return match!;
}
function dialog() {
  const el = document.querySelector<HTMLElement>('[role=dialog]');
  expect(el).not.toBeNull();
  return el!;
}

beforeEach(() => {
  vi.clearAllMocks();
  overview.setScope('team');
  overview.setPeriod('month');
  mocks.overview.mockResolvedValue({
    kpis: [
      { key: 'pipeline', label: 'Пайплайн', format: 'money', value: 7500, prevValue: 2000 },
      { key: 'conversion', label: 'Конверсия сделок периода', format: 'percent', value: 75, prevValue: 50 },
      { key: 'todayDue', label: 'Срок сегодня', format: 'number', value: 44, prevValue: 7 },
    ],
    topOwners: [
      { userId: 39, name: 'Ирина', wonSum: 2300, count: 7 },
      { userId: null, name: 'Виктор · Planfix', wonSum: 1500, count: 1 },
    ],
    topDeals: [{ id: 8, title: 'Договор', amount: 2500 }],
    upcomingDeadlines: [],
    myDay: {
      todayTasks: Array.from({ length: 6 }, (_, id) => ({ ...row, id: id + 1 })),
      overdueTasks: [row], myDeals: [row],
      totals: { todayTasks: 44, overdueTasks: 15, myDeals: 10 },
    },
  });
  mocks.funnel.mockResolvedValue({ byStatus: [stage], conversion: null });
  mocks.overviewRecords.mockImplementation(async ({ kind }: OverviewFilter, page: number) => {
    if (kind === 'conversion') return {
      total: 4, conversion: { won: 3, lost: 1, percent: 75 },
      rows: [{ ...row, outcome: 'won', createdAt: '2026-12-10' }],
    };
    return { total: 28, sum: 7500, rows: [{ ...row, title: `Сделка на странице ${page}` }] };
  });
});

afterEach(() => {
  app?.unmount();
  host?.remove();
});

describe('«Обзор» — списки записей', () => {
  it('сохраняет фильтр пайплайна на каждой странице и открывает выбранную карточку', async () => {
    await mount();
    control(host, 'Пайплайн').click();
    await flush();
    const filter = expect.objectContaining({ kind: 'pipeline', scope: 'team', teamId: 12, period: 'month' });
    expect(mocks.overviewRecords).toHaveBeenCalledWith(filter, 1, 25);
    expect(dialog().textContent).toMatch(/Итого · 7\s500 ₽/);
    expect(dialog().textContent).toContain('Всего записей · 28');
    expect(control(dialog(), 'Назад').hasAttribute('disabled')).toBe(true);
    control(dialog(), 'Далее').click();
    await flush();
    expect(mocks.overviewRecords).toHaveBeenLastCalledWith(filter, 2, 25);
    expect(control(dialog(), 'Далее').hasAttribute('disabled')).toBe(true);
    control(dialog(), 'Сделка на странице 2').click();
    await flush();
    expect(open).toHaveBeenCalledWith(76);
    expect(navigate).not.toHaveBeenCalled();
    expect(document.querySelector('[role=dialog]')).toBeNull();
  });

  it('из пустого списка сроков предлагает проверить открытые задачи', async () => {
    await mount();
    control(host.querySelector('#ov-deadlines')!, 'Открыть задачи').click();
    expect(navigate).toHaveBeenCalledWith({ type: 'task', filter: 'open' });
  });

  it('показывает числитель и знаменатель конверсии вместе с периодом', async () => {
    await mount();
    control(host, 'Конверсия сделок периода').click();
    await flush();
    expect(mocks.overviewRecords).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'conversion', scope: 'team', teamId: 12, period: 'month',
    }), 1, 25);
    expect(dialog().textContent).toContain('созданные за 30 дней');
    expect(dialog().textContent).toMatch(/Выиграно 3 из 4 ·\s*75%/);
  });

  it.each([
    ['Сегодня — мои', 'todayTasks'], ['ещё 38', 'todayTasks'],
    ['Просрочено — мои', 'overdueTasks'], ['ещё 14', 'overdueTasks'],
    ['Мои сделки', 'myDeals'], ['ещё 9', 'myDeals'],
  ])('«Мой день» открывает личный полный список по кнопке «%s»', async (label, kind) => {
    await mount();
    expect(control(host, 'Сегодня — мои').textContent).toContain('44');
    expect(host.querySelector('#ov-myday')?.textContent).toContain('Команда «Восток»');
    control(host, label).click();
    await flush();
    expect(mocks.overviewRecords).toHaveBeenCalledWith(expect.objectContaining({ kind, scope: 'mine', teamId: 12 }), 1, 25);
    expect(dialog().textContent).toContain('Команда «Восток»');
  });

  it.each(['Согласование', '28', '500 ₽'])('одно нажатие по «%s» открывает только сделки стадии', async (label) => {
    await mount();
    expect(mocks.funnel).toHaveBeenCalledWith('deal', 12, 'team');
    const stageButton = control(host, 'Согласование');
    const part = [...stageButton.querySelectorAll('span')].find((item) => item.textContent?.includes(label));
    part!.click();
    await flush();
    expect(mocks.overviewRecords).toHaveBeenCalledTimes(1);
    expect(mocks.overviewRecords).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'stage', stage: stage.statusKey, teamId: 12, scope: 'team',
    }), 1, 25);
    expect(dialog().textContent).toContain('Согласование');
    expect(dialog().textContent).toContain('Всего записей · 28');
  });

  it.each([
    { sum: null, text: 'Итого · —' },
    { sum: 0, text: 'Итого · 0 ₽' },
    { sum: undefined, text: '' },
  ])('стадия отличает незаполненную, нулевую и скрытую суммы ($sum)', async ({ sum, text }) => {
    mocks.overviewRecords.mockResolvedValueOnce({ total: 1, rows: [row], ...(sum !== undefined ? { sum } : {}) });
    await mount();
    control(host, 'Согласование').click();
    await flush();
    if (text) expect(dialog().textContent).toContain(text);
    else expect(dialog().textContent).not.toContain('Итого');
  });

  it('при ошибке загрузки можно повторить запрос, пустой ответ явно показан', async () => {
    mocks.overviewRecords.mockRejectedValueOnce(new Error('Нет доступа')).mockResolvedValueOnce({ rows: [], total: 0 });
    await mount();
    control(host, 'Пайплайн').click();
    await flush();
    expect(dialog().textContent).toContain('Нет доступа');
    control(dialog(), 'Повторить').click();
    await flush();
    expect(dialog().textContent).toContain('Нет записей в этом срезе');
  });

  it('после смены среза поздний ответ старой воронки не меняет список', async () => {
    let finish!: (value: unknown) => void;
    mocks.funnel.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await mount();
    overview.setScope('mine');
    await flush();
    await flush();
    expect(mocks.funnel).toHaveBeenLastCalledWith('deal', 12, 'mine');
    finish({ byStatus: [{ ...stage, statusName: 'Другая команда' }] });
    await flush();
    expect(host.textContent).not.toContain('Другая команда');
    control(host, 'Согласование').click();
    await flush();
    expect(mocks.overviewRecords).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'stage', stage: stage.statusKey, scope: 'mine' }), 1, 25,
    );
  });

  it('при удалении последней страницы возвращает на последнюю доступную', async () => {
    await mount();
    control(host, 'Пайплайн').click();
    await flush();
    mocks.overviewRecords.mockResolvedValueOnce({ total: 25, rows: [] })
      .mockResolvedValueOnce({ total: 25, rows: [row] });
    control(dialog(), 'Далее').click();
    await flush();
    await flush();
    expect(mocks.overviewRecords.mock.calls.map((call) => call[1])).toEqual([1, 2, 1]);
    expect(dialog().textContent).toContain(row.title);
  });

  it.each([
    ['Ирина', 39, undefined], ['Виктор · Planfix', undefined, 'Виктор · Planfix'],
  ] as const)('в топе продавцов открывает выигранные сделки ответственного %s', async (name, ownerId, ownerName) => {
    await mount();
    control(host, name).click();
    await flush();
    expect(mocks.overviewRecords).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'wonDeals', period: 'month', scope: 'team', teamId: 12, ownerId, ownerName }),
      1, 25,
    );
    expect(dialog().textContent).toContain(`Сделки · ${name} · выиграны в периоде`);
  });

  it.each([
    ['#ov-tops', 0, 'wonDeals'], ['#ov-tops', 1, 'topDeals'], ['#ov-deadlines', 0, 'deadlines'],
  ] as const)('в блоке %s открывает «Все» для списка %s', async (selector, index, kind) => {
    await mount();
    expect(host.textContent).toContain('Крупнейшие сделки · открытые, без периода');
    const all = [...host.querySelectorAll<HTMLButtonElement>(`${selector} button`)].filter((el) => el.textContent === 'Все →');
    all[index]!.click();
    await flush();
    expect(mocks.overviewRecords).toHaveBeenCalledWith(
      expect.objectContaining({ kind, teamId: 12, ownerId: undefined, ownerName: undefined }), 1, 25,
    );
  });

  it('плитки задач по-прежнему ведут в задачи', async () => {
    await mount();
    control(host, 'Срок сегодня').click();
    expect(navigate).toHaveBeenCalledWith({ type: 'task', filter: 'today' });
    expect(mocks.overviewRecords).not.toHaveBeenCalled();
  });
});
