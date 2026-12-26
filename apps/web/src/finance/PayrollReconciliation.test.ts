// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import type { PayrollReconciliation, PayrollReport } from '../api';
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

const inactive: PayrollReconciliation['rows'][number] = {
  employee: 'Сотрудник А', id: 'a', opening: -5, credit: 0, debit: 0, closing: -5, net: null,
  paid: 0, direct: 0, byStatement: 0, payments: [],
};
const data: PayrollReconciliation = {
  through: '2025-02-28', bankTotal: 97, matched: 95, unallocated: 2,
  documents: 3, matchedDocuments: 2, statementDocuments: 1, statements: 2,
  direct: 35, byStatement: 60, employerOwes: 15, employeeOwes: 5,
  rows: [
    inactive,
    { ...inactive, id: 'b', employee: 'Сотрудник Б', net: 90, opening: 20, credit: 100, debit: 105, closing: 15,
      direct: 35, byStatement: 60, paid: 95, payments: [
        { date: '2025-02-02', amount: 35, kind: 'direct', statements: 0 },
        { date: '2025-02-16', amount: 60, kind: 'statement', statements: 2 },
      ] },
    { ...inactive, id: 'c', employee: 'Сотрудник В', opening: 0, closing: 0 },
    { ...inactive, id: 'd', employee: 'Сотрудник Г', opening: null, credit: null, debit: null, closing: null,
      direct: null, byStatement: null, paid: null },
  ],
};
const report: PayrollReport = {
  source: 'accounting', month: '2025-02', previousMonth: '2025-01',
  asOf: '2025-03-01T10:00:00Z', documents: { payroll: 1, bonus: 0 }, canClassify: true,
  totals: { accrued: 100, bonus: 10, previous: null, delta: null, documentBonus: null, paid: 12 },
  bankPaid: 97, warnings: [], types: [], rows: [], reconciliation: data,
};

let app: App;
async function mount(overrides: Partial<PayrollReport> = {}) {
  vi.mocked(req).mockResolvedValueOnce({ ...report, ...overrides });
  const host = document.createElement('div');
  app = createApp(FinancePayroll);
  app.mount(host);
  await nextTick();
  await nextTick();
  return host;
}

afterEach(() => {
  app.unmount();
  vi.resetAllMocks();
});

const region = (host: HTMLElement) => host.querySelector<HTMLElement>('[aria-label="Сверка выплат"]')!;
const buttons = (host: HTMLElement) => [...host.querySelectorAll<HTMLButtonElement>('tbody button')];
async function change(input: HTMLSelectElement | HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new Event('change'));
  await nextTick();
}

describe('сверка по получателям', () => {
  it('отделяет сальдо от выплат и не добавляет старый итог по карточкам к суммам по проводкам', async () => {
    const host = await mount();
    const section = region(host);
    expect(host.querySelector('[aria-label="Зарплатные списания по банку"]')).toBeNull();
    expect(section.textContent).not.toContain('12,00 ₽');
    for (const text of ['28.02.2025', 'Сверено списаний · 2 из 3', 'Не распределено · 2,00 ₽', 'Сверка неполная',
      'Ссылок на ведомости · 2', '15,00 ₽', '5,00 ₽', '97,00 ₽', '95,00 ₽', '35,00 ₽', '60,00 ₽']) {
      expect(section.textContent).toContain(text);
    }
    const first = buttons(section)[0]!;
    expect(first.textContent).toContain('Сотрудник Б');
    expect(section.textContent).toContain('-5,00 ₽');
    first.click();
    await nextTick();
    expect(first.getAttribute('aria-expanded')).toBe('true');
    const details = section.querySelector('[id="' + first.getAttribute('aria-controls') + '"]')!;
    expect([...details.querySelectorAll('dd')].map(d => d.textContent)).toEqual([
      '+20,00 ₽', '100,00 ₽', '105,00 ₽', '+15,00 ₽', '90,00 ₽', '35,00 ₽', '60,00 ₽', '95,00 ₽',
    ]);
    const payments = details.querySelectorAll('li');
    expect(payments).toHaveLength(2);
    expect(payments[0]!.textContent).toContain('02.02.2025');
    expect(payments[0]!.textContent).toContain('Прямой перевод');
    expect(payments[1]!.textContent).toContain('16.02.2025');
    expect(payments[1]!.textContent).toContain('Групповое списание · ведомостей 2');
    expect(vi.mocked(req)).toHaveBeenCalledTimes(1);
  });

  it('фильтрует сотрудников по имени и сальдо, различает ноль и прочерк, скрывает старый период', async () => {
    const host = await mount();
    const section = region(host);
    const filter = section.querySelector('select')!;
    const search = section.querySelector('input')!;
    buttons(section)[0]!.click();
    await nextTick();
    await change(filter, 'debit');
    expect(section.textContent).not.toContain('Групповое списание');
    expect(buttons(section).map(b => b.textContent)).toEqual(['Сотрудник А']);
    await change(filter, 'employer');
    expect(buttons(section).map(b => b.textContent)).toEqual(['Сотрудник Б']);
    await change(search, ' сотрудник г ');
    expect(section.textContent).toContain('Совпадений нет');
    await change(filter, 'unknown');
    expect(buttons(section).map(b => b.textContent)).toEqual(['Сотрудник Г']);
    expect([...section.querySelectorAll('tbody td')].every(cell => cell.textContent === '—')).toBe(true);
    await change(search, '');
    await change(filter, 'zero');
    expect(buttons(section).map(b => b.textContent)).toEqual(['Сотрудник В']);
    expect(section.querySelector('tbody td:last-child')?.textContent).toBe('0,00 ₽');
    await change(host.querySelector<HTMLInputElement>('input[type=month]')!, '2025-01');
    expect(region(host)).toBeNull();
    expect(host.textContent).not.toContain('Сотрудник В');
  });

  it('при недоступной сверке сохраняет блок банковских списаний без разбивки по получателям', async () => {
    const host = await mount({ reconciliation: null });
    expect(region(host)).toBeNull();
    expect(host.querySelector('[aria-label="Зарплатные списания по банку"]')?.textContent).toContain('97,00 ₽');
    expect(host.textContent).not.toContain('Сотрудник Б');
  });

  it('скрывает персональную сверку без права владельца', async () => {
    const host = await mount({ canClassify: false });
    expect(region(host)).toBeNull();
    expect(host.textContent).not.toContain('Сотрудник Б');
  });
});
