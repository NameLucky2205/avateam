// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import type { AccountingBankReport } from '../api';
import FinanceView from './FinanceView.vue';

const { accountingBank, overview, money } = vi.hoisted(() => ({
  accountingBank: vi.fn(), overview: vi.fn(), money: vi.fn(),
}));
vi.mock('../api', () => ({ api: { finance: { accountingBank, overview, money, access: async () => ({ canReadPayroll: false }) } } }));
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

const payment = {
  id: 'a', date: '2026-10-19', number: '1', direction: 'outcome' as const, amount: 10.11, currency: 'RUB',
  party: 'Водоканал', purpose: 'Холодная вода', operation: 'Оплата поставщику',
};
const ledger: AccountingBankReport = {
  source: 'accounting', month: '2026-10', asOf: '2026-10-19T10:00:00Z', partyNamesIncomplete: false,
  totals: [
    { currency: 'RUB', income: 40, outcome: 20.22, net: 19.78, count: 3 },
    { currency: 'EUR', income: 0, outcome: 7, net: -7, count: 1 },
  ],
  rows: [
    payment, { ...payment, id: 'b' },
    { ...payment, id: 'c', direction: 'income', amount: 40, party: 'Заказчик', purpose: 'Оплата счёта' },
    { ...payment, id: 'd', amount: 7, currency: 'EUR', party: 'Связь', purpose: 'Интернет' },
  ],
};

let app: App;
const button = (host: HTMLElement, label: string) => [...host.querySelectorAll('button')]
  .find((el) => el.textContent?.trim() === label)!;
const flush = async () => { await Promise.resolve(); await nextTick(); await nextTick(); };
async function mount() {
  const host = document.createElement('div');
  app = createApp(FinanceView);
  localStorage.setItem('avateam.finance.tab', 'bank');
  accountingBank.mockResolvedValueOnce(ledger);
  app.mount(host);
  await vi.waitFor(() => expect(host.querySelectorAll('tbody tr')).toHaveLength(4), { timeout: 5000 });
  return host;
}

function changeMonth(host: HTMLElement, month: string) {
  const input = host.querySelector<HTMLInputElement>('input[type=month]')!;
  input.value = month;
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new Event('change'));
}

afterEach(() => {
  app.unmount();
  localStorage.clear();
  history.replaceState(null, '', '/');
  vi.resetAllMocks();
});

describe('выписка Бухгалтерии', () => {
  it('открывает сохранённую вкладку без УНФ и считает совпадающие платежи отдельно по валютам', async () => {
    const host = await mount();
    expect(button(host, 'Банк · Бухгалтерия').getAttribute('aria-selected')).toBe('true');
    expect(accountingBank).toHaveBeenCalledWith(undefined);
    expect(overview).not.toHaveBeenCalled();
    expect(money).not.toHaveBeenCalled();
    expect(host.querySelector<HTMLInputElement>('input[type=month]')?.value).toBe('2026-10');
    expect(host.querySelectorAll('dl')).toHaveLength(2);
    expect(host.textContent).toContain('19,78 ₽');
    expect(host.textContent).toContain('7,00 EUR');
    const search = host.querySelector<HTMLInputElement>('input[type=search]')!;
    search.value = 'ВОДОКАНАЛ';
    search.dispatchEvent(new Event('input'));
    await flush();
    expect(host.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(host.querySelectorAll('dl')).toHaveLength(1);
    expect(host.querySelector('dl')?.textContent).toContain('20,22 ₽');
    const select = host.querySelector('select')!;
    select.value = 'income';
    select.dispatchEvent(new Event('change'));
    await flush();
    expect(host.textContent).toContain('По этим фильтрам операций нет');
    expect(host.querySelector('dl')).toBeNull();
    button(host, 'Сбросить фильтры').click();
    await flush();
    expect(host.querySelectorAll('tbody tr')).toHaveLength(4);
    expect(accountingBank).toHaveBeenCalledTimes(1);
  });

  it('не называет рублями суммы, для которых в 1С не прочитан код валюты', async () => {
    const host = await mount();
    accountingBank.mockResolvedValueOnce({
      ...ledger, month: '2026-09', partyNamesIncomplete: true,
      rows: [{ ...payment, currency: 'Валюта №1' }],
      totals: [{ currency: 'Валюта №1', income: 0, outcome: 10.11, net: -10.11, count: 1 }],
    });
    changeMonth(host, '2026-09');
    await flush();
    expect(host.textContent).toContain('код валюты неизвестен');
    expect(host.textContent).toContain('Не все названия контрагентов получены');
    expect(host.textContent).toContain('10,11 Валюта №1');
    expect(host.textContent).not.toContain('₽');
  });

  it('при быстрой смене месяца оставляет последнюю выписку, даже если она пустая', async () => {
    const host = await mount();
    let finish!: (value: AccountingBankReport) => void;
    accountingBank.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    changeMonth(host, '2026-09');
    await flush();
    expect(host.textContent).not.toContain('Водоканал');
    accountingBank.mockResolvedValueOnce({ ...ledger, month: '2026-08', rows: [], totals: [] });
    changeMonth(host, '2026-08');
    await flush();
    expect(accountingBank).toHaveBeenLastCalledWith('2026-08');
    finish({ ...ledger, month: '2026-09' });
    await flush();
    expect(host.textContent).toContain('авг 2026 нет проведённых банковских операций');
    expect(host.textContent).not.toContain('Водоканал');
    expect(host.querySelector('dl')).toBeNull();
  });

  it('при ошибке нового месяца скрывает старые данные и не подменяет их нулями или данными УНФ', async () => {
    const host = await mount();
    accountingBank.mockRejectedValueOnce(new Error('Выписка недоступна'));
    changeMonth(host, '2026-09');
    await flush();
    expect(host.querySelector('[role=alert]')?.textContent).toContain('Выписка недоступна');
    expect(host.querySelector('dl')).toBeNull();
    accountingBank.mockRejectedValueOnce(Object.assign(new Error('HTTP 403'), { status: 403 }));
    button(host, 'Обновить из 1С').click();
    await flush();
    expect(accountingBank).toHaveBeenLastCalledWith('2026-09');
    expect(host.textContent).toContain('Нет доступа к финансам');
    expect(host.textContent).not.toContain('Водоканал');
    expect(money).not.toHaveBeenCalled();
  });

  it('при configured: false спокойно показывает «Подключение к 1С не настроено» без ошибки', async () => {
    const host = document.createElement('div');
    app = createApp(FinanceView);
    localStorage.setItem('avateam.finance.tab', 'bank');
    accountingBank.mockResolvedValueOnce({
      configured: false,
      source: 'accounting',
      month: '2026-10',
      asOf: '',
      partyNamesIncomplete: false,
      totals: [],
      rows: [],
    });
    app.mount(host);
    await vi.waitFor(() => expect(host.querySelector('[data-test="bank-not-configured"]')).not.toBeNull(), { timeout: 5000 });
    expect(host.querySelector('[data-test="bank-not-configured"]')?.textContent).toContain('Подключение к 1С не настроено');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).not.toContain('Invalid Date');
  });
});
