// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App, type Slots } from 'vue';
import { agingSummary, type ReceivableInvoice } from '@avateam/shared';

const req = vi.hoisted(() => vi.fn());
vi.mock('../http', () => ({ req }));
vi.mock('@/components/ui/dialog', async () => {
  const { h } = await import('vue');
  const pass = { setup: (_: unknown, { slots }: { slots: Slots }) => () => h('div', slots.default?.()) };
  return { Dialog: { props: ['open'], setup: (p: { open: boolean }, { slots }: { slots: Slots }) => () => p.open ? slots.default?.() : null },
    DialogContent: pass, DialogHeader: pass, DialogTitle: pass, DialogDescription: pass };
});
vi.mock('@/components/ui/select', () => {
  const Select = defineComponent({
    props: { modelValue: String },
    emits: ['update:modelValue'],
    setup(props, { emit, slots }) {
      return () => h('select', {
        id: 'aging-manager',
        value: props.modelValue,
        onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLSelectElement).value),
      }, slots.default?.());
    },
  });
  const SelectTrigger = defineComponent({ render: () => null });
  const SelectValue = defineComponent({ render: () => null });
  const SelectContent = defineComponent({ setup: (_p, { slots }) => () => slots.default?.() });
  const SelectItem = defineComponent({
    props: { value: String },
    setup(props, { slots }) { return () => h('option', { value: props.value }, slots.default?.()); },
  });
  return { Select, SelectTrigger, SelectValue, SelectContent, SelectItem };
});
import ReceivablesReport from './ReceivablesReport.vue';

let app: App;
let host: HTMLDivElement;
const openCase = vi.fn();
const today = '2026-10-31';
const anna = { id: 7, name: 'Анна' };
function invoice(id: number, extra: Partial<ReceivableInvoice> = {}): ReceivableInvoice {
  return { id, number: 'QA-' + id, amount: 150, paid: 43.75, currency: 'RUB', dueAt: '2026-09-10',
    issuedAt: '2026-09-01', caseId: 71, openCaseId: 71, partyId: null, responsible: anna, onecContract: null, ...extra };
}
function report(invoices: ReceivableInvoice[]) {
  return { today, truncated: false, invoices, currencies: agingSummary(invoices, today) };
}
function start() {
  host = document.createElement('div');
  app = createApp({ render: () => h(ReceivablesReport, { onOpenCase: openCase }) });
  app.mount(host);
}
async function click(label: string) {
  const button = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes(label));
  expect(button).toBeDefined();
  button!.click();
  await new Promise(resolve => setTimeout(resolve, 0));
}
afterEach(() => { app.unmount(); vi.resetAllMocks(); });
describe('Дебиторская задолженность', () => {
  it('после неудачного обновления старые суммы не остаются рядом с ошибкой', async () => {
    start();
    req.mockResolvedValueOnce(report([invoice(1)])).mockRejectedValueOnce(new Error('Нет связи'));
    await click('Старение дебиторки');
    expect(host.textContent).toContain('106,25');
    await click('Старение дебиторки');
    expect(host.textContent).toContain('Нет связи');
    expect(host.textContent).not.toContain('106,25');
    req.mockResolvedValueOnce(report([]));
    await click('Повторить');
    expect(host.textContent).toContain('Нет доступных счетов');
  });
  it('поздний ответ не заменяет свежие данные', async () => {
    start();
    let finish!: (value: ReturnType<typeof report>) => void;
    req.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(report([invoice(1, { currency: 'USD' })]));
    await click('Старение дебиторки');
    await click('Старение дебиторки');
    finish(report([invoice(2)]));
    await nextTick(); await nextTick();
    expect(host.textContent).toContain('USD');
    expect(host.textContent).not.toContain('RUB');
  });
  it('отбирает по ID, раскрывает счета в валюте строки и открывает видимую карточку', async () => {
    start();
    req.mockResolvedValueOnce(report([invoice(1), invoice(2, { currency: 'USD', responsible: null, openCaseId: null }),
      invoice(3, { responsible: 'multiple' }), invoice(4, { responsible: { id: 8, name: 'Анна' } })]));
    await click('Старение дебиторки');
    const select = host.querySelector('select')!;
    expect(select.options.length).toBe(5);
    select.value = '7'; select.dispatchEvent(new Event('change'));
    await nextTick();
    expect(host.textContent).not.toContain('USD');
    await click('31–90 дней');
    expect(host.textContent).toContain('QA-1');
    expect(host.textContent).not.toContain('QA-3');
    expect(host.textContent).toContain('106,25');
    await click('QA-1');
    expect(openCase).toHaveBeenCalledWith(71);
  });
  it('различает 90, 91, 180 и 181 день и сверяет остаток после частичного списания', async () => {
    start();
    const rows = [90, 91, 180, 181].map(days => invoice(days, {
      dueAt: new Date(Date.parse(today) - days * 86_400_000).toISOString().slice(0, 10),
      writtenOffAmount: days === 91 ? 6.25 : 0,
    }));
    req.mockResolvedValueOnce(report(rows));
    await click('Старение дебиторки');
    await click('91–180 дней');
    expect(host.textContent).toContain('206,25');
    expect(host.textContent).toContain('QA-91');
    expect(host.textContent).toContain('QA-180');
    expect(host.textContent).not.toContain('QA-90');
    expect(host.textContent).not.toContain('QA-181');
    await click('Более 180 дней');
    expect(host.textContent).toContain('QA-181');
    expect(host.textContent).not.toContain('QA-180');
    await click('Списано в ERP');
    expect(host.textContent).toContain('6,25 RUB');
    expect(host.textContent).toContain('QA-91');
  });
  it('помечает неполную выборку и не предлагает переход к отсутствующей карточке', async () => {
    start();
    req.mockResolvedValueOnce({ ...report([invoice(5, { dueAt: null, openCaseId: null, responsible: null })]), truncated: true });
    await click('Старение дебиторки');
    expect(host.textContent).toContain('Выборка ограничена');
    await click('Без суммы или срока');
    expect(host.textContent).toContain('QA-5');
    expect([...host.querySelectorAll('button')].some(b => b.textContent?.includes('QA-5'))).toBe(false);
  });
  it('открывает карточку контрагента, когда openCaseId отсутствует, но partyId указан', async () => {
    start();
    req.mockResolvedValueOnce(report([invoice(6, { openCaseId: null, partyId: 88 })]));
    await click('Старение дебиторки');
    await click('31–90 дней');
    await click('QA-6');
    expect(openCase).toHaveBeenCalledWith(88);
  });
});
