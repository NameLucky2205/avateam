// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import type { FinanceControlReport, PayrollReport } from '../api';
import FinanceView from './FinanceView.vue';

const finance = vi.hoisted(() => ({
  access: vi.fn(), overview: vi.fn(), control: vi.fn(), saveReview: vi.fn(), payroll: vi.fn(), classifyPayroll: vi.fn(),
}));
vi.mock('../api', () => ({ api: { finance } }));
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
const prepareTask = vi.fn();
const control: FinanceControlReport = {
  month: '2025-10', asOf: '2025-10-19T13:00:00Z', warnings: [], canReview: true, reviews: {},
  summary: { accounting: 209, unf: 205, matched: 181, exactPayments: 191, accountingOnly: 28, unfOnly: 24 },
  findings: [{
    id: 'a', kind: 'closing', label: 'Нет поступления', severity: 'high', description: 'Проверьте акт', source: 'accounting',
    direction: 'outcome', date: '2025-10-12', amount: 122, currency: 'RUB', document: 'Б-2', purpose: 'Газоснабжение', party: 'Поставщик',
  }],
  recurring: [{
    id: 'a', status: 'missing', party: 'Поставщик', label: 'За газ', currency: 'RUB',
    history: [{ month: '2025-09', amount: 12.15 }, { month: '2025-10', amount: null }],
  }, {
    id: 'b', status: 'check', party: 'Энергия', label: 'Электричество', currency: 'RUB',
    history: [{ month: '2025-09', amount: 125 }, { month: '2025-10', amount: 1200 }],
  }],
};
const payroll: PayrollReport = {
  source: 'accounting', month: '2025-10', previousMonth: '2025-09', asOf: '2025-10-19T13:00:00Z',
  documents: { payroll: 1, bonus: 0 }, canClassify: true,
  totals: { accrued: 89.31, bonus: null, documentBonus: 0, previous: 100, delta: -10.69 },
  types: [{ code: 'abb223abb123', amount: 89.31, kind: 'payroll', lines: 1, classification: null }],
  rows: [{ id: 'a', employee: 'Тестовый сотрудник', accrued: 89.31, bonus: null, previous: 100, delta: -10.69 }],
  warnings: ['Сверьте виды начислений'],
};

let app: App;
function mount(tab = 'control') {
  const host = document.createElement('div');
  app = createApp(FinanceView, { prepareTask });
  localStorage.setItem('avateam.finance.tab', tab);
  app.mount(host);
  return host;
}
const button = (root: HTMLElement, label: string) => [...root.querySelectorAll('button')]
  .find(el => el.textContent?.includes(label))!;
const flush = async () => { await Promise.resolve(); await nextTick(); await Promise.resolve(); await nextTick(); };
const waitFor = async (host: HTMLElement, label: string) =>
  vi.waitFor(() => expect(host.textContent).toContain(label), { timeout: 5000 });
function change(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  el.value = value;
  el.dispatchEvent(new Event('input'));
  el.dispatchEvent(new Event('change'));
}
function openControl(report: FinanceControlReport = control) {
  finance.access.mockResolvedValue({ canReadPayroll: false, canReview: report.canReview });
  finance.control.mockResolvedValue(report);
  return mount();
}
function openPayroll(report: PayrollReport = payroll) {
  finance.access.mockResolvedValue({ canReadPayroll: true, canReview: false });
  finance.payroll.mockResolvedValue(report);
  return mount('payroll');
}
afterEach(() => {
  app.unmount();
  localStorage.clear();
  history.replaceState(null, '', '/');
  vi.resetAllMocks();
});

describe('контроль финансов', () => {
  it('показывает отдельные числа по базам и регулярные оплаты, не смешивает ожидание с нулём', async () => {
    const host = openControl({ ...control, canReview: false, warnings: ['Не все документы доступны'] });
    await waitFor(host, 'Нет поступления');
    expect(host.textContent).toContain('Не все документы доступны');
    expect([...host.querySelectorAll('dd')].map(d => d.textContent)).toEqual(['209', '205', '181', '28', '24']);
    expect(host.textContent).toContain('назначению — 191');
    expect(host.textContent).toContain('сверить контрагента — 10');
    button(host, 'Нет поступления').click();
    await flush();
    expect(host.querySelector('textarea')).toBeNull();
    button(host, 'Регулярные платежи').click();
    await flush();
    expect(host.textContent).toContain('12,15 ₽');
    expect(host.querySelector('tbody')?.textContent).toContain('—');
    expect(host.textContent).toContain('Не найдено');
    expect(host.textContent).toContain('Сверьте сумму');
    expect(finance.payroll).not.toHaveBeenCalled();
  });

  it('готовит обезличенный черновик, сохраняет статус и номер уже созданной задачи только по подтверждению', async () => {
    const host = openControl();
    await waitFor(host, 'Нет поступления');
    button(host, 'Нет поступления').click();
    await flush();
    button(host, 'Открыть форму новой задачи').click();
    expect(prepareTask).toHaveBeenCalledWith('Проверить закрывающие документы · окт 2025');
    expect(finance.saveReview).not.toHaveBeenCalled();
    change(host.querySelector('textarea')!, 'Акт проверен');
    change(host.querySelector<HTMLSelectElement>('[aria-label="Статус"]')!, 'done');
    change(host.querySelector<HTMLInputElement>('[placeholder="Номер задачи"]')!, '304');
    await flush();
    expect(host.querySelector<HTMLInputElement>('input[type=month]')?.disabled).toBe(true);
    finance.saveReview.mockResolvedValue({ version: '2', comment: 'Акт проверен', status: 'done', taskId: 304, hasTask: true });
    host.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(finance.saveReview).toHaveBeenCalledWith({
      id: 'a', month: '2025-10', status: 'done', comment: 'Акт проверен', version: null, taskId: 304,
    });
    expect(host.textContent).toContain('Сохранено в ERP');
    expect(host.querySelector('article')).toBeNull();
    change(host.querySelector<HTMLSelectElement>('[aria-label="Статус проверки"]')!, 'done');
    await flush();
    button(host, 'Нет поступления').click();
    await flush();
    expect(host.textContent).toContain('Открыть задачу №304');
  });

  it('после конфликта сохраняет черновик комментария, закрытая задача не раскрывает номер', async () => {
    const review = { status: 'in_progress' as const, comment: 'Запрос документов', version: '1', taskId: null, hasTask: true, updatedAt: control.asOf };
    const host = openControl({ ...control, reviews: { a: review } });
    await waitFor(host, 'Нет поступления');
    button(host, 'Нет поступления').click();
    await flush();
    expect(host.textContent).toContain('Нет доступа к её карточке');
    expect(host.textContent).not.toContain('Открыть форму новой задачи');
    change(host.querySelector('textarea')!, 'Черновик');
    finance.saveReview.mockRejectedValueOnce({ status: 409 });
    host.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(host.textContent).toContain('Эту проверку уже изменили');
    finance.control.mockResolvedValueOnce({ ...control, reviews: { a: { ...review, version: '2', status: 'done', comment: 'Новый текст' } } });
    button(host, 'Показать изменения').click();
    await flush();
    expect(host.querySelector('textarea')?.value).toBe('Черновик');
    expect(host.querySelector<HTMLSelectElement>('[aria-label="Статус"]')?.value).toBe('done');
    expect(host.textContent).toContain('Новый текст');
    expect(finance.saveReview).toHaveBeenCalledTimes(1);
    button(host, 'Отменить правку').click();
    await flush();
    expect(host.querySelector('article')).toBeNull();
    change(host.querySelector<HTMLSelectElement>('[aria-label="Статус проверки"]')!, 'done');
    await flush();
    button(host, 'Нет поступления').click();
    await flush();
    expect(host.querySelector('textarea')?.value).toBe('Новый текст');
    change(host.querySelector('textarea')!, 'Проверили');
    finance.saveReview.mockResolvedValueOnce({ ...review, version: '3', status: 'done', comment: 'Проверили' });
    host.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(finance.saveReview).toHaveBeenLastCalledWith(expect.objectContaining({ version: '2', status: 'done' }));
  });

  it('после удаления привязанной задачи (hasTask: false) позволяет привязать другую задачу (#576)', async () => {
    const review = { status: 'in_progress' as const, comment: 'Старая задача удалена', version: '2', taskId: null, hasTask: false, updatedAt: control.asOf };
    const host = openControl({ ...control, reviews: { a: review } });
    await waitFor(host, 'Нет поступления');
    button(host, 'Нет поступления').click();
    await flush();
    expect(host.textContent).not.toContain('Нет доступа к её карточке');
    const taskInput = host.querySelector<HTMLInputElement>('[placeholder="Номер задачи"]')!;
    expect(taskInput).not.toBeNull();
    change(taskInput, '405');
    await flush();
    finance.saveReview.mockResolvedValueOnce({ ...review, version: '3', taskId: 405, hasTask: true });
    host.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(finance.saveReview).toHaveBeenCalledWith({
      id: 'a', month: '2025-10', status: 'in_progress', comment: 'Старая задача удалена', version: '2', taskId: 405,
    });
  });

  it('после ошибки нового месяца скрывает предыдущие проверки', async () => {
    const host = openControl();
    await waitFor(host, 'Нет поступления');
    finance.control.mockRejectedValueOnce(new Error('Ошибка чтения'));
    change(host.querySelector<HTMLInputElement>('input[type=month]')!, '2025-11');
    await flush();
    expect(host.textContent).toContain('Ошибка чтения');
    expect(host.textContent).not.toContain('Газоснабжение');
    expect(host.querySelector('article')).toBeNull();
  });

  it('при ненастроенной 1С показывает понятное сообщение без пустых карточек KPI и без Invalid Date', async () => {
    const host = openControl({
      ...control,
      configured: false,
      asOf: '',
      warnings: ['Подключение к 1С:Бухгалтерии не настроено. Обратитесь к администратору.'],
      summary: { accounting: 0, unf: null, matched: null, accountingOnly: null, unfOnly: null },
      findings: [],
      recurring: [],
    });
    await waitFor(host, 'Подключение к 1С:Бухгалтерии не настроено');
    expect(host.textContent).toContain('станет доступна после настройки подключения');
    expect(host.textContent).not.toContain('Invalid Date');
    expect(host.querySelectorAll('dd')).toHaveLength(0);
  });
});

describe('персональные начисления', () => {
  const automatic = {
    ...payroll.types[0]!, title: 'Премия за месяц', incomeCode: '2002',
    classification: 'bonus' as const, origin: 'automatic' as const, manual: null,
    reason: 'Подтверждена видом дохода',
  };
  const recognized = {
    ...payroll, types: [automatic], warnings: [],
    rows: [{ ...payroll.rows[0]!, bonus: automatic.amount }],
    totals: { ...payroll.totals, bonus: automatic.amount },
  };

  it('показывает вид, основание и код дохода без ручного подтверждения', async () => {
    const host = openPayroll({ ...recognized, types: [{ ...automatic, archived: true }] });
    await waitFor(host, 'Премия за месяц');
    const table = host.querySelector('details table')!;
    expect(table.textContent).toContain('Премия за месяц (архив)');
    expect(table.textContent).toContain('Код дохода НДФЛ 2002');
    expect(table.textContent).toContain('Автоматически по 1С');
    expect(table.textContent).toContain(automatic.reason);
    expect(host.querySelectorAll('dd')[1]?.textContent).toContain('89,31 ₽');
    expect(finance.classifyPayroll).not.toHaveBeenCalled();
  });

  it('для ручной правки передаёт прошлую отметку владельца, при снятии возвращает автоматический расчёт', async () => {
    const host = openPayroll(recognized);
    await waitFor(host, 'Премия за месяц');
    finance.classifyPayroll.mockResolvedValue({ ok: true });
    finance.payroll.mockResolvedValueOnce({
      ...recognized, types: [{
        ...automatic, origin: 'manual', manual: 'other', classification: 'other', reason: 'Уточнено владельцем',
      }], totals: { ...recognized.totals, bonus: 0 }, rows: [{ ...recognized.rows[0]!, bonus: 0 }],
    });
    button(host, 'Изменить').click();
    await flush();
    const selector = '[aria-label="Отметка вида начисления"]';
    const choice = host.querySelector<HTMLSelectElement>(selector)!;
    expect(choice.selectedOptions[0]?.textContent).toContain('Автоматически');
    expect(button(host, 'Сохранить отметку').disabled).toBe(true);
    change(choice, 'other');
    await flush();
    button(host, 'Сохранить отметку').click();
    await waitFor(host, 'Уточнено владельцем');
    expect(finance.classifyPayroll).toHaveBeenLastCalledWith({
      month: recognized.month, code: automatic.code, classification: 'other', previous: null,
    });
    expect(host.querySelector('details table')?.textContent).toContain('Вручную в ERP');
    button(host, 'Изменить').click();
    await flush();
    const manual = host.querySelector<HTMLSelectElement>(selector)!;
    expect(manual.value).toBe('other');
    change(manual, manual.options[0]!.value);
    await flush();
    button(host, 'Сохранить отметку').click();
    await waitFor(host, automatic.reason);
    expect(finance.classifyPayroll).toHaveBeenLastCalledWith({
      month: recognized.month, code: automatic.code, classification: null, previous: 'other',
    });
    expect(finance.classifyPayroll).toHaveBeenCalledTimes(2);
    expect(host.querySelectorAll('dd')[1]?.textContent).toContain('89,31 ₽');
  });

  it('сохранённая вкладка не открывает начисления до проверки прав или при отказе', async () => {
    let finish!: (value: { canReadPayroll: boolean }) => void;
    finance.access.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const host = mount('payroll');
    await flush();
    expect(host.textContent).not.toContain('Зарплата и премии');
    expect(finance.payroll).not.toHaveBeenCalled();
    finish({ canReadPayroll: false });
    await flush();
    expect(finance.payroll).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain('Зарплата и премии');
  });

  it('показывает только подтверждённые суммы, закрывает данные при отзыве доступа', async () => {
    const host = openPayroll({ ...payroll, canClassify: false });
    await waitFor(host, 'Тестовый сотрудник');
    expect(host.textContent).toContain('89,31 ₽');
    expect(host.textContent).toContain('Сверьте виды начислений');
    expect(host.querySelectorAll('dd')[1]?.textContent).toBe('—');
    expect(host.textContent).not.toContain('Изменить');
    finance.payroll.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { status: 403 }));
    button(host, 'Обновить из 1С').click();
    await flush();
    expect(host.textContent).not.toContain('Тестовый сотрудник');
    expect(host.textContent).not.toContain('Зарплата и премии');
    expect(finance.classifyPayroll).not.toHaveBeenCalled();
  });

  it('только явное сохранение владельцем меняет отметку, затем данные читаются повторно', async () => {
    const host = openPayroll();
    await waitFor(host, 'Тестовый сотрудник');
    button(host, 'Изменить').click();
    await flush();
    expect(host.textContent).toContain('все месяцы этой базы');
    change(host.querySelector<HTMLSelectElement>('[aria-label="Отметка вида начисления"]')!, 'bonus');
    await flush();
    expect(finance.classifyPayroll).not.toHaveBeenCalled();
    finance.classifyPayroll.mockResolvedValueOnce({ ok: true });
    button(host, 'Сохранить отметку').click();
    await flush();
    await vi.waitFor(() => expect(finance.payroll).toHaveBeenCalledTimes(2));
    expect(finance.classifyPayroll).toHaveBeenCalledWith({ month: '2025-10', code: 'abb223abb123', classification: 'bonus', previous: null });
    expect(finance.payroll).toHaveBeenLastCalledWith('2025-10');
  });
});
