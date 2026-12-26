// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import type { PayrollReport } from '../api';
import { req } from '../http';
import FinancePayroll from './FinancePayroll.vue';

vi.mock('../http', () => ({ req: vi.fn() }));
vi.mock('../api', async () => ({ api: { finance: (await import('../api/finance')).financeApi } }));
vi.mock('@/components/ui/select', async () => {
  const { defineComponent, h } = await import('vue');
  const SelectTrigger = defineComponent({ name: 'MockSelectTrigger', render: () => null });
  const Select = defineComponent({
    props: { modelValue: String, disabled: Boolean, name: String },
    emits: ['update:modelValue'],
    setup(props, { emit, slots }) {
      return () => {
        const nodes = slots.default?.() ?? [];
        const trigger = nodes.find((n) => (n.type as { name?: string } | null)?.name === 'MockSelectTrigger');
        return h('select', {
          name: props.name, disabled: props.disabled, 'aria-label': trigger?.props?.['aria-label'], value: props.modelValue,
          onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLSelectElement).value),
        }, nodes);
      };
    },
  });
  const SelectValue = defineComponent({ render: () => null });
  const SelectContent = defineComponent({ setup: (_p, { slots }) => () => slots.default?.() });
  const SelectItem = defineComponent({
    props: { value: String },
    setup(props, { slots }) { return () => h('option', { value: props.value }, slots.default?.()); },
  });
  return { Select, SelectTrigger, SelectValue, SelectContent, SelectItem };
});

const figures = {
  accrued: 100, salary: 60, bonus: 10, allowances: 20, compensation: 5, other: 5,
  incomeTax: 13, withheld: 2, net: 85, paid: 35, contributions: 30, cost: 130,
  previous: 80, previousBonus: 0, previousCost: 104, delta: 20,
};
const report: PayrollReport = {
  source: 'accounting', month: '2025-02', from: '2025-02', previousMonth: '2025-01', previousFrom: '2025-01',
  asOf: '2025-03-01T10:00:00Z', documents: { payroll: 1, bonus: 0 }, canClassify: true,
  totals: { ...figures, documentBonus: 0 }, warnings: [], bankPaid: 93,
  trend: [{ month: '2025-02', accrued: 100, bonus: 10, cost: 130 }],
  types: [{ kind: 'payroll', code: 'abb223abb123', amount: 10, lines: 1, classification: 'bonus', origin: 'automatic' }],
  rows: [
    { ...figures, employee: 'Сотрудник А', id: 'a' },
    { employee: 'Сотрудник Б', id: 'b', accrued: null, bonus: null, previous: null, delta: null },
  ],
};
const quarter: PayrollReport = {
  ...report, from: '2024-12', previousFrom: '2024-09', previousMonth: '2024-11',
  types: [{ ...report.types[0]!, exampleMonth: '2024-12' }],
  trend: [
    { month: '2024-12', accrued: 52, bonus: 10, cost: 68 },
    { month: '2025-01', accrued: -2, bonus: 0, cost: -3 },
    { month: '2025-02', accrued: 50, bonus: 0, cost: 65 },
  ],
};
let app: App;
const request = vi.mocked(req);
const denied = vi.fn();
const flush = async () => { await Promise.resolve(); await nextTick(); await Promise.resolve(); await nextTick(); };
async function mount(data = report) {
  request.mockResolvedValueOnce(data);
  const host = document.createElement('div');
  app = createApp(FinancePayroll, { onDenied: denied });
  app.mount(host);
  await flush();
  return host;
}
const button = (root: HTMLElement, label: string) => [...root.querySelectorAll('button')]
  .find(el => el.textContent?.includes(label))!;
async function change(el: HTMLInputElement | HTMLSelectElement, value: string) {
  el.value = value;
  el.dispatchEvent(new Event('input'));
  el.dispatchEvent(new Event('change'));
  await flush();
}
afterEach(() => {
  app.unmount();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('расшифровка зарплаты', () => {
  it('сравнивает и один месяц, показывает все статьи, отделяет прямые выплаты от банка и ноль от неизвестного', async () => {
    const host = await mount();
    expect(request).toHaveBeenCalledWith('/api/finance/payroll', { cache: 'no-store' });
    const comparison = host.querySelector('[aria-label="Сравнение периодов"]');
    for (const text of ['янв 2025', 'фев 2025', '80,00 ₽', '104,00 ₽', '+20,00 ₽']) {
      expect(comparison?.textContent).toContain(text);
    }
    expect(host.textContent).toContain('Состав начислений');
    expect(host.textContent).toContain('93,00 ₽');
    expect(host.textContent).toContain('нельзя определить долг');
    const employee = button(host, 'Сотрудник А');
    employee.click();
    await flush();
    expect(employee.getAttribute('aria-expanded')).toBe('true');
    const details = host.querySelector('[id="' + employee.getAttribute('aria-controls') + '"]')!;
    expect([...details.querySelectorAll('dd')].map(node => node.textContent)).toEqual([
      '60,00 ₽', '10,00 ₽', '20,00 ₽', '5,00 ₽', '5,00 ₽', '100,00 ₽', '13,00 ₽', '2,00 ₽',
      '85,00 ₽', '35,00 ₽', '30,00 ₽', '130,00 ₽', '80,00 ₽', '0,00 ₽', '104,00 ₽', '+20,00 ₽',
    ]);
    button(host, 'Сотрудник Б').click();
    await flush();
    expect(employee.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelectorAll('tbody dd')).toHaveLength(16);
    expect([...host.querySelectorAll('tbody dd')].every(node => node.textContent === '—')).toBe(true);
    const onlyBonus = host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    onlyBonus.checked = true;
    onlyBonus.dispatchEvent(new Event('change'));
    await flush();
    expect(host.textContent).not.toContain('Сотрудник Б');
    expect(host.querySelector('tbody dd')).toBeNull();
    expect(host.textContent).not.toContain('NaN');
  });

  it('скрывает устаревшие суммы, проверяет границы и запрашивает обе даты только по кнопке', async () => {
    const host = await mount();
    const [from, to] = host.querySelectorAll<HTMLInputElement>('input[type=month]');
    await change(from!, '2025-03');
    expect(host.textContent).not.toContain('Сотрудник А');
    expect(button(host, 'Показать').disabled).toBe(true);
    await change(from!, '2015-02');
    expect(host.textContent).toContain('120 месяцев');
    expect(button(host, 'Показать').disabled).toBe(true);
    await change(from!, '2015-03');
    expect(button(host, 'Показать').disabled).toBe(false);
    button(host, '3 мес.').click();
    await flush();
    expect(from!.value).toBe('2024-12');
    expect(to!.value).toBe('2025-02');
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce(quarter);
    button(host, 'Показать').click();
    await flush();
    expect(request).toHaveBeenLastCalledWith('/api/finance/payroll?month=2025-02&from=2024-12', { cache: 'no-store' });
    expect(host.textContent).toContain('дек 2024 – фев 2025');
    expect(host.textContent).toContain('сен – ноя 2024');
    expect(host.textContent).toContain('-2,00 ₽');
    await change(host.querySelector<HTMLSelectElement>('[aria-label="Показатель графика"]')!, 'cost');
    expect(host.textContent).toContain('-3,00 ₽');
    await change(to!, '2025-03');
    expect(host.textContent).not.toContain('Сотрудник А');
    request.mockRejectedValueOnce(new Error('Ошибка чтения'));
    button(host, 'Показать').click();
    await flush();
    expect(host.textContent).toContain('Ошибка чтения');
    expect(host.textContent).not.toContain('Сотрудник А');
  });

  it('сохраняет подтверждённые месяцы на графике при пропуске итогов', async () => {
    const host = await mount({
      ...quarter, totals: { ...quarter.totals, accrued: null, bonus: null, cost: null, delta: null },
      trend: [quarter.trend![0]!, { month: '2025-01', accrued: null, bonus: null, cost: null }, quarter.trend![2]!],
      warnings: ['Сверьте январь'],
    });
    expect(host.textContent).toContain('Сверьте январь');
    expect(host.querySelector('dd')!.textContent).toBe('—');
    const months = host.querySelectorAll('section[aria-label="Начисления за выбранный период"] li');
    expect([...months].map(li => li.querySelector('span:last-child')?.textContent)).toEqual(['52,00 ₽', '—', '50,00 ₽']);
  });

  it('сохраняет отметку в месяце с начислением и заново загружает весь диапазон', async () => {
    const host = await mount(quarter);
    button(host, 'Изменить').click();
    await flush();
    await change(host.querySelector<HTMLSelectElement>('[aria-label="Отметка вида начисления"]')!, 'other');
    expect(button(host, 'Скачать XLSX').disabled).toBe(true);
    expect([...host.querySelectorAll<HTMLInputElement>('input[type=month]')].every(el => el.disabled)).toBe(true);
    request.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce(quarter);
    button(host, 'Сохранить отметку').click();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    expect(JSON.parse(String(request.mock.calls[1]![1]?.body))).toEqual({
      month: '2024-12', code: 'abb223abb123', previous: null, classification: 'other',
    });
    expect(request).toHaveBeenLastCalledWith('/api/finance/payroll?month=2025-02&from=2024-12', { cache: 'no-store' });
  });

  it('выгружает только по нажатию и для всего периода даже при фильтре по ФИО', async () => {
    const host = await mount(quarter);
    await change(host.querySelector<HTMLInputElement>('input[type=search]')!, 'сотрудник б');
    expect(host.textContent).not.toContain('Сотрудник А');
    expect(host.textContent).toContain('ФИО и суммы всех сотрудников');
    expect(request).toHaveBeenCalledTimes(1);
    const file = new Blob(['test']);
    request.mockResolvedValueOnce(file);
    const blob = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    const filenames: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      filenames.push(this.download);
    });
    button(host, 'Скачать XLSX').click();
    await flush();
    expect(request).toHaveBeenLastCalledWith('/api/finance/payroll.xlsx?month=2025-02&from=2024-12',
      { cache: 'no-store', signal: expect.any(AbortSignal) }, undefined, 'blob');
    expect(blob).toHaveBeenCalledWith(file);
    expect(filenames).toEqual(['Зарплата_2024-12_2025-02.xlsx']);
  });

  it('отменяет позднее скачивание при смене периода', async () => {
    const host = await mount();
    let finish!: (value: Blob) => void;
    request.mockReturnValueOnce(new Promise<Blob>(resolve => { finish = resolve; }));
    const blob = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    button(host, 'Скачать XLSX').click();
    await change(host.querySelector<HTMLInputElement>('input[type=month]')!, '2025-01');
    expect(request.mock.calls[1]![1]?.signal?.aborted).toBe(true);
    finish(new Blob(['test']));
    await flush();
    expect(blob).not.toHaveBeenCalled();
  });

  it('закрывает зарплату при отзыве доступа во время скачивания и скрывает выгрузку без права владельца', async () => {
    const host = await mount();
    request.mockRejectedValueOnce(new Error('Недоступно')).mockRejectedValueOnce({ status: 403 });
    button(host, 'Скачать XLSX').click();
    await flush();
    expect(host.textContent).toContain('Повторите попытку');
    button(host, 'Скачать XLSX').click();
    await flush();
    expect(denied).toHaveBeenCalled();
    expect(host.textContent).not.toContain('Сотрудник А');
    app.unmount();
    const readOnly = await mount({ ...report, canClassify: false });
    expect(readOnly.textContent).not.toContain('Скачать XLSX');
  });

  it('при configured: false спокойно показывает «Подключение к 1С не настроено» без ошибки', async () => {
    const host = await mount({
      ...report,
      configured: false,
      asOf: '',
      rows: [],
      types: [],
      warnings: ['Подключение к 1С:Бухгалтерии не настроено. Обратитесь к администратору.'],
    });
    const status = host.querySelector('[data-test="payroll-not-configured"]');
    expect(status).not.toBeNull();
    expect(status?.textContent).toContain('Подключение к 1С не настроено');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).not.toContain('Фонд оплаты труда');
  });
});
