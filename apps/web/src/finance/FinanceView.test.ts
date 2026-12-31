// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { setLocale } from '@/i18n';
import FinanceView from './FinanceView.vue';

const { overview, calendar, bdr, bdrArticles, access } = vi.hoisted(() => ({
  overview: vi.fn(), calendar: vi.fn(), bdr: vi.fn(), bdrArticles: vi.fn(), access: vi.fn(),
}));
vi.mock('../api', () => ({ api: { finance: { overview, calendar, bdr, bdrArticles, access } } }));

const denied = () => Object.assign(new Error('HTTP 403'), { status: 403 });
const oldReport = {
  month: '2026-11', totalBalance: 863, currency: 'RUB', monthIncome: 0, monthOutcome: 0,
  accounts: [{ ref: 'a', title: 'Счёт компании', balance: 863 }], profit: null,
  cashflow: [], topIncomeCategories: [], topOutcomeCategories: [],
  payroll: { byMonth: [], salaryTotal: 0, taxTotal: 0 },
};
const oldCalendar = {
  opening: 739, weeks: [], later: { income: 0, outcome: 0 }, planWarnings: [], planMonths: [],
  overdue: { income: [430, 0, 0, 0], outcome: [0, 0, 0, 0] },
  items: [{ ref: 'a', kind: 'income', amount: 430, date: '2026-11-11', party: 'Клиент', number: '1', due: '2026-11-15', overdueDays: 1 }],
};
const flush = async () => { await Promise.resolve(); await nextTick(); await Promise.resolve(); await nextTick(); };
const button = (root: HTMLElement, label: string) => [...root.querySelectorAll('button')]
  .find((el) => el.textContent?.trim() === label)!;
const refresh = (root: HTMLElement) => button(root, 'Обновить из 1С').click();

let app: App;
async function mount(error?: Error): Promise<HTMLElement> {
  const host = document.createElement('div');
  if (!access.getMockImplementation() && access.mock.results.length === 0) {
    access.mockResolvedValue({ canReadPayroll: false });
  }
  if (error) overview.mockRejectedValueOnce(error);
  else overview.mockResolvedValueOnce(oldReport);
  app = createApp(FinanceView);
  app.mount(host);
  await Promise.resolve();
  await nextTick();
  return host;
}

afterEach(() => {
  app.unmount();
  localStorage.clear();
  history.replaceState(null, '', '/');
  vi.resetAllMocks();
});

describe('ошибки загрузки финансов', () => {
  it('не заменяет неопределённый чистый поток нулём при расхождении переводов и не рисует висячий знак ₽', async () => {
    overview.mockResolvedValueOnce({ ...oldReport, monthIncome: null, monthOutcome: null,
      cashflow: [{ month: oldReport.month, income: null, outcome: null, net: null }] });
    const host = await mount();
    const title = [...host.querySelectorAll('div')].find((el) => el.textContent?.trim().startsWith('Чистый поток ·') && !el.querySelector('div'));
    expect(title?.nextElementSibling?.textContent?.trim()).toBe('—');
  });
  it('при 403 на access() не показывает ложный баннер повтора над экраном «Нет доступа к финансам»', async () => {
    access.mockRejectedValueOnce(denied());
    const host = await mount(denied());
    await flush();
    expect(host.textContent).toContain('Нет доступа к финансам');
    expect(host.textContent).not.toContain('Не удалось проверить доступ к дополнительным отчётам');
  });
  it('показывает чистый поток при неполной разбивке ДДС', async () => {
    overview.mockResolvedValueOnce({ ...oldReport, monthIncome: null, monthOutcome: null,
      cashflow: [{ month: oldReport.month, income: null, outcome: null, net: -77.25 }] });
    const host = await mount();
    expect(host.textContent).toContain('-77,25');
  });
  it('форматирует KPI-суммы всегда с двумя знаками после запятой и без переноса знака ₽', async () => {
    overview.mockResolvedValueOnce({
      ...oldReport,
      totalBalance: 22288253.2,
      monthIncome: 1500.5,
      monthOutcome: 1463463.15,
    });
    const host = await mount();
    expect(host.textContent).toContain('22\u00a0288\u00a0253,20 ₽');
    expect(host.textContent).toContain('1\u00a0500,50 ₽');
    const kpiValue = [...host.querySelectorAll('div')].find((el) => el.textContent?.trim() === '22\u00a0288\u00a0253,20 ₽');
    expect(kpiValue?.className).toContain('whitespace-nowrap');
    expect(kpiValue?.className).toContain('tabular-nums');
  });
  it('при 403 объясняет, кому доступен раздел и кому написать', async () => {
    const host = await mount(Object.assign(new Error('HTTP 403'), { status: 403 }));
    const state = host.querySelector('[role="status"]');
    expect(state?.textContent).toContain('Нет доступа к финансам');
    expect(state?.textContent).toContain('только владельцу аккаунта');
    expect(state?.textContent).toContain('обратитесь к владельцу аккаунта');
    expect(host.textContent).not.toContain('HTTP 403');
  });

  it('после запрета даже на время повторного запроса не показывает старые остатки', async () => {
    const host = await mount();
    expect(host.textContent).toContain('Счёт компании');
    overview.mockRejectedValueOnce(denied());
    refresh(host);
    await flush();
    expect(host.textContent).toContain('Нет доступа к финансам');
    let finish!: (value: unknown) => void;
    overview.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    refresh(host);
    await flush();
    expect(host.textContent).not.toContain('Счёт компании');
    expect(host.textContent).not.toContain('863');
    finish({ ...oldReport, accounts: [{ title: 'Другой счёт', balance: 68 }] });
    await flush();
    expect(host.textContent).toContain('Другой счёт');
  });

  it('при 403 закрывает расшифровку и не возвращает суммы после повторной загрузки календаря', async () => {
    const host = await mount();
    calendar.mockResolvedValueOnce(oldCalendar);
    button(host, 'Календарь').click();
    await vi.waitFor(() => expect(host.textContent).toContain('739'), { timeout: 5000 });
    button(host, '430').click();
    await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).not.toBeNull(), { timeout: 5000 });
    calendar.mockRejectedValueOnce(denied());
    refresh(host);
    await flush();
    expect(host.textContent).toContain('Нет доступа к финансам');
    expect(document.querySelector('[role=dialog]')).toBeNull();
    calendar.mockReturnValueOnce(new Promise(() => {}));
    refresh(host);
    await flush();
    expect(host.textContent).not.toContain('739');
    expect(host.textContent).not.toContain('430');
  });

  it('403 на другой вкладке отменяет старый ответ и очищает сохранённый обзор', async () => {
    const host = await mount();
    let finish!: (value: unknown) => void;
    overview.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    refresh(host);
    calendar.mockRejectedValueOnce(denied());
    button(host, 'Календарь').click();
    await vi.waitFor(() => expect(host.textContent).toContain('Нет доступа к финансам'), { timeout: 5000 });
    finish(oldReport);
    await flush();
    overview.mockReturnValueOnce(new Promise(() => {}));
    button(host, 'Обзор').click();
    await flush();
    expect(host.textContent).not.toContain('Счёт компании');
    expect(overview).toHaveBeenCalledTimes(3);
  });

  it('закрывает подбор статьи и не использует поздний ответ после возврата доступа к БДР', async () => {
    const host = await mount();
    bdr.mockResolvedValue({ rows: [], factMonths: [] });
    button(host, 'Прибыль и планы').click();
    await flush();
    expect(button(host, 'БДР').getAttribute('aria-selected')).toBe('true');
    await vi.waitFor(() => expect(host.textContent).toContain('план не введён'), { timeout: 5000 });
    button(host, 'План').click();
    await flush();
    let finish!: (value: unknown) => void;
    bdrArticles.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    button(host, 'Добавить статью').click();
    await flush();
    expect(host.querySelector('[aria-label="Найти статью"]')).not.toBeNull();
    bdr.mockRejectedValueOnce(denied());
    refresh(host);
    await flush();
    expect(host.querySelector('[aria-label="Найти статью"]')).toBeNull();
    expect(host.textContent).toContain('Нет доступа к финансам');
    finish({ articles: [{ ref: '1', code: 'A', title: 'Прежняя статья' }] });
    await flush();
    refresh(host);
    await flush();
    bdrArticles.mockResolvedValueOnce({ articles: [{ ref: '2', code: 'B', title: 'Новая статья' }] });
    button(host, 'Добавить статью').click();
    await flush();
    expect(host.textContent).not.toContain('Прежняя статья');
    expect(host.textContent).toContain('Новая статья');
  });

  it('не называет недоступность сервера отказом в доступе', async () => {
    const host = await mount(Object.assign(new Error('Временно недоступно'), { status: 503 }));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Временно недоступно');
    expect(host.textContent).not.toContain('Нет доступа');
  });

  it('считает месяцы выплат по outcome, а не по income, и синхронизирует вкладку с #ftab', async () => {
    overview.mockResolvedValueOnce({
      ...oldReport,
      cashflow: [
        { month: '2026-10', income: 100, outcome: null, net: null },
        { month: '2026-11', income: 200, outcome: 50, net: 150 },
      ],
    });
    const host = await mount();
    expect(host.textContent).toContain('Поступления по статьям — 2 из 12 мес.');
    expect(host.textContent).toContain('Выплаты по статьям — 1 из 12 мес.');
    calendar.mockResolvedValueOnce(oldCalendar);
    button(host, 'Календарь').click();
    await flush();
    expect(window.location.hash).toContain('ftab=calendar');
    history.replaceState(null, '', '/#ftab=overview');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await flush();
    expect(button(host, 'Обзор').getAttribute('aria-selected')).toBe('true');
  });

  it('группирует 10 вкладок в 4 логические группы и сохраняет #ftab при переходах между группами', async () => {
    const host = await mount();
    const groups = [...host.querySelectorAll('[aria-label="Группы разделов финансов"] [role="tab"]')].map((el) => el.textContent?.trim());
    expect(groups).toEqual(['Деньги и сводка', 'Прибыль и планы', 'Расчёты', 'Контроль']);
    expect(button(host, 'Деньги и сводка').getAttribute('aria-selected')).toBe('true');
    const cashSubtabs = [...host.querySelectorAll('[aria-label="Раздел финансов"] [role="tab"]')].map((el) => el.textContent?.trim());
    expect(cashSubtabs).toEqual(['Обзор', 'Деньги · УНФ', 'Банк · Бухгалтерия', 'Календарь']);

    // Переход в группу «Прибыль и планы» открывает «БДР» и пишет #ftab=bdr.
    bdr.mockResolvedValue({ rows: [], factMonths: [] });
    button(host, 'Прибыль и планы').click();
    await flush();
    expect(button(host, 'Прибыль и планы').getAttribute('aria-selected')).toBe('true');
    expect(button(host, 'БДР').getAttribute('aria-selected')).toBe('true');
    expect(window.location.hash).toContain('ftab=bdr');
    const planSubtabs = [...host.querySelectorAll('[aria-label="Раздел финансов"] [role="tab"]')].map((el) => el.textContent?.trim());
    expect(planSubtabs).toEqual(['БДР', 'План денег', 'Хватит ли денег']);

    // Прямой переход по #ftab=control переключает и группу, и подвкладку.
    history.replaceState(null, '', '/#ftab=control');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await flush();
    expect(button(host, 'Контроль').getAttribute('aria-selected')).toBe('true');
    expect(button(host, 'Контроль 1С').getAttribute('aria-selected')).toBe('true');
  });

  it('C7-06 & C7-04: показывает пояснение при пустых счетах, заголовки KPI 12px (text-xs) и неразрывный «г.» в месяце', async () => {
    overview.mockResolvedValueOnce({ ...oldReport, month: '2026-12', asOf: null, accounts: [] });
    const host = await mount();
    const empty = host.querySelector('[data-test="accounts-empty"]');
    expect(empty?.textContent?.trim()).toBe('Нет данных — подключите 1С в настройках');

    const kpiHeader = [...host.querySelectorAll('div')].find((el) => el.textContent?.trim().startsWith('Поступления ·') && !el.querySelector('div'))!;
    expect(kpiHeader.className).toContain('text-xs');
    expect(kpiHeader.className).not.toContain('text-[11px]');
    const monthSpan = kpiHeader.querySelector('span.whitespace-nowrap');
    expect(monthSpan?.textContent).toContain('2026\u00A0г.');
  });

  it('форматирует месяц KPI по активной локали (en -> December 2026 без «г.»)', async () => {
    await setLocale('en', { persistRemote: false });
    try {
      overview.mockResolvedValueOnce({ ...oldReport, month: '2026-12', asOf: null, accounts: [] });
      const host = await mount();
      const kpiHeader = [...host.querySelectorAll('div')].find((el) => el.textContent?.trim().startsWith('Inflows ·') && !el.querySelector('div'))!;
      const monthSpan = kpiHeader?.querySelector('span.whitespace-nowrap');
      expect(monthSpan?.textContent?.trim()).toBe('December 2026');
      expect(monthSpan?.textContent).not.toContain('г.');
      expect(monthSpan?.textContent).not.toMatch(/[А-Яа-яЁё]/);
    } finally {
      await setLocale('ru', { persistRemote: false });
    }
  });
});
