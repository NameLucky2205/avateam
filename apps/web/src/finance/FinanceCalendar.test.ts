// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { CalendarItem, CalendarReport } from '../api';
import FinanceCalendar from './FinanceCalendar.vue';

const { calendar } = vi.hoisted(() => ({ calendar: vi.fn() }));
vi.mock('../api', () => ({ api: { finance: { calendar } } }));

const item: CalendarItem = {
  ref: 'a', number: '123', kind: 'outcome', date: '2027-01-30', due: '2027-02-02', amount: 100,
  party: 'Поставщик', partyRef: null, overdueDays: -1, prepaid: false, undated: false,
};
const report: CalendarReport = {
  today: '2027-02-01', asOf: '2027-02-01T04:00:00Z', opening: 100,
  firstDeficit: { day: item.due, opening: 100, income: 10, outcome: 110.01, amount: 0.01 },
  deficitUnavailable: null, planMonths: [], planWarnings: [], usual: null, prepaid: null, error: null, undated: 1,
  weeks: [{
    from: '2027-02-01', to: '2027-02-07', income: 910, outcome: 110.01, closing: 899.99,
    closingWithUsual: 999.99, usualIncome: 100, usualOutcome: 0, basis: 'usual',
  }],
  later: { income: 0, outcome: 0 }, overdue: { income: [0, 0, 0, 0], outcome: [0, 0, 0, 0] },
  items: [
    item, { ...item, amount: 10.01 },
    { ...item, ref: 'b', number: '456', kind: 'income', amount: 10, party: 'Покупатель' },
    { ...item, ref: 'c', number: '789', kind: 'income', amount: 450, party: 'Без срока', undated: true, date: item.due },
    { ...item, ref: 'd', number: '321', kind: 'income', amount: 450, party: 'Другой день', due: '2027-02-05' },
  ],
};

let app: App;
const gapSelector = '[aria-label="Кассовый разрыв по счетам"]';
async function mount(data: CalendarReport) {
  const host = document.createElement('div');
  app = createApp(FinanceCalendar);
  calendar.mockResolvedValueOnce(data);
  app.mount(host);
  await vi.waitFor(() => expect(host.querySelector(gapSelector)).not.toBeNull());
  return host;
}
afterEach(() => {
  app.unmount();
  localStorage.removeItem('avateam.finance.calendar.usual');
  vi.resetAllMocks();
});

describe('первый день дефицита в календаре', () => {
  it('перечисляет месяцы оценки оборотов, не создавая непрерывный период с пропуском', async () => {
    const side = { weekly: 700, items: [{ title: 'Поступления', weekly: 700 }] };
    const host = await mount({ ...report, usual: { months: ['2026-11', '2027-01'], income: side, outcome: side } });
    expect(host.textContent).toContain('по факту за ноя 2026, янв 2027');
  });

  it('показывает остаток, этап, аванс и просрочку меньше рубля и открывает расшифровку', async () => {
    const host = await mount({
      ...report, opening: 0.09, firstDeficit: { day: item.due, opening: 0.09, income: 0, outcome: 0.1, amount: 0.01 },
      weeks: [{ ...report.weeks[0]!, income: 0, outcome: 0.1, usualIncome: 0, closing: -0.01, closingWithUsual: -0.01 }],
      items: [
        { ...item, amount: 0.1, prepaid: true },
        { ...item, ref: 'b', due: '2027-01-31', overdueDays: 1, amount: 0.02, party: 'Просроченный этап' },
      ],
      prepaid: { parties: 1, income: 0, outcome: 0.1 },
      overdue: { ...report.overdue, outcome: [0.02, 0, 0, 0] },
    });
    const week = host.querySelector('[aria-label^="Счета недели"]')!.closest('tr')!;
    expect(week.textContent).toContain('0,10');
    expect(week.textContent).toContain('-0,01');
    expect(host.textContent).toContain('из них 0,10');
    const overdue = host.querySelector('[aria-labelledby="calendar-overdue"] tbody tr:last-child')!;
    const bucket = overdue.querySelector<HTMLButtonElement>('td:nth-child(2) button');
    expect(bucket?.textContent).toBe('0,02');
    bucket!.click();
    await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).not.toBeNull(), { timeout: 5000 });
    const dialog = document.querySelector('[role=dialog]')!;
    expect(dialog.textContent).toContain('Просроченный этап');
    expect(dialog.textContent).toContain('0,02 ₽');
    expect(dialog.querySelectorAll('tbody tr')).toHaveLength(1);
  });

  it('показывает долю плана, открывает счета нужного направления за месяц и скрывает сверку без прогноза', async () => {
    const host = await mount({
      ...report, planMonths: ['2027-02'],
      planCoverage: [
        { month: '2027-02', side: 'outcome', planned: 200, actual: 20, open: 110.01, remaining: 69.99, included: 17.50 },
        { month: '2027-02', side: 'income', planned: 2000, actual: null, open: 910, remaining: null, included: null },
      ],
      items: [...report.items, { ...item, ref: 'march', party: 'Март', due: '2027-03-01' }],
    });
    const section = host.querySelector('details')!;
    section.querySelector('summary')!.click();
    expect(section.textContent).toContain('17,50');
    expect(section.textContent).toContain('Нет данных');
    section.querySelector('button')!.click();
    await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).not.toBeNull(), { timeout: 5000 });
    const dialog = document.querySelector('[role=dialog]')!;
    expect(dialog.textContent).toContain('110,01 ₽');
    expect(dialog.textContent).not.toContain('Покупатель');
    expect(dialog.textContent).not.toContain('Март');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    const forecast = host.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
    expect(forecast.className).toContain('size-6');
    expect(forecast.getAttribute('aria-checked')).toBe('true');
    forecast.click();
    await nextTick();
    expect(host.querySelector('details')).toBeNull();
    expect(calendar).toHaveBeenCalledTimes(1);
  });

  it('показывает копейки независимо от прогноза и открывает только подтверждённые платежи дня без повторной загрузки', async () => {
    const host = await mount(report);
    const gap = host.querySelector(gapSelector)!;
    expect(calendar).toHaveBeenCalledWith(13, false);
    expect(gap.textContent).toContain('02.02.2027');
    expect(gap.textContent).toContain('не хватит 0,01 ₽');
    const before = gap.textContent;
    host.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click();
    await nextTick();
    expect(gap.textContent).toBe(before);
    gap.querySelector('button')!.click();
    await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).not.toBeNull(), { timeout: 5000 });
    const dialog = document.querySelector('[role=dialog]')!;
    expect(dialog.querySelectorAll('tbody tr')).toHaveLength(3);
    expect(dialog.textContent).toContain('Счетов: 2');
    expect(dialog.textContent).toContain('этапов оплаты 3');
    expect(dialog.textContent).toContain('110,01 ₽');
    expect(dialog.textContent).toContain('Поставщик');
    expect(dialog.textContent).toContain('Покупатель');
    expect(dialog.textContent).not.toContain('Без срока');
    expect(dialog.textContent).not.toContain('Другой день');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull());
    expect(calendar).toHaveBeenCalledTimes(1);
  });

  it.each(['opening', 'invoices'] as const)('при неполных данных %s указывает причину и не обещает отсутствие разрыва', async (reason) => {
    const host = await mount({ ...report, firstDeficit: null, deficitUnavailable: reason });
    const gap = host.querySelector(gapSelector)!;
    expect(gap.textContent).toContain(reason === 'opening' ? 'Нет подтверждённого остатка' : 'неполные данные о счетах');
    expect(gap.textContent).not.toContain('денег хватает');
    expect(gap.querySelector('button')).toBeNull();
  });

  it('без подтверждённых сроков не обещает отсутствие разрыва', async () => {
    const host = await mount({ ...report, firstDeficit: null, items: report.items.filter((i) => i.undated) });
    expect(host.querySelector(gapSelector)?.textContent).toContain('нет счетов с указанным сроком');
  });

  it('дедуплицирует и локализует повторяющуюся английскую ошибку ненастроенной 1С', async () => {
    const host = await mount({
      ...report,
      error: '1C is not configured (set ONEC_BASE_URL, ONEC_USERNAME, ONEC_PASSWORD); 1C is not configured (set ONEC_BASE_URL, ONEC_USERNAME, ONEC_PASSWORD); 1C is not configured (set ONEC_BASE_URL, ONEC_USERNAME, ONEC_PASSWORD)',
    });
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Подключение к 1С не настроено');
    expect(alert?.textContent).not.toContain('ONEC_BASE_URL');
    expect((alert?.textContent?.match(/Подключение к 1С не настроено/g) ?? []).length).toBe(1);
  });

  it('не рисует висячий знак ₽ при null остатке и отсутствии минимума', async () => {
    const host = await mount({
      ...report,
      opening: null,
      weeks: [{ ...report.weeks[0]!, closing: null, closingWithUsual: null }],
    });
    expect(host.textContent).not.toContain('— ₽');
  });

  it('открывает карточку контрагента и сделки/договора из CalendarItems и закрывает панель (Audit 4 #13)', async () => {
    const opened: number[] = [];
    const host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(FinanceCalendar, { 'onOpen-record': (id: number) => { opened.push(id); } }),
    });
    calendar.mockResolvedValueOnce({
      ...report,
      items: [
        { ...item, ref: 'mapped', party: 'ООО Связанный', counterpartyId: 301, caseId: 401 },
        { ...item, ref: 'plain', party: 'ООО Без Ссылки', counterpartyId: null, caseId: null },
      ],
    });
    try {
      app.mount(host);
      await vi.waitFor(() => expect(host.querySelector(gapSelector)).not.toBeNull());
      host.querySelector<HTMLButtonElement>('[aria-label^="Счета недели"]')!.click();
      await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).not.toBeNull(), { timeout: 5000 });
      const dialog = document.querySelector('[role=dialog]')!;
      const rows = dialog.querySelectorAll('tbody tr');
      expect(rows[0]!.querySelectorAll('button')).toHaveLength(2);
      expect(rows[1]!.querySelectorAll('button')).toHaveLength(0);
      rows[0]!.querySelectorAll<HTMLButtonElement>('button')[1]!.click();
      await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull());
      expect(opened).toEqual([401]);

      // Повторно открываем и переходим к контрагенту
      host.querySelector<HTMLButtonElement>('[aria-label^="Счета недели"]')!.click();
      await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).not.toBeNull(), { timeout: 5000 });
      document.querySelector('[role=dialog]')!.querySelectorAll('tbody tr')[0]!.querySelectorAll<HTMLButtonElement>('button')[0]!.click();
      await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull());
      expect(opened).toEqual([401, 301]);
    } finally {
      host.remove();
    }
  });
});
