// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App, type Slots } from 'vue';

const mocks = vi.hoisted(() => ({ onecReconciliation: vi.fn() }));
vi.mock('./api', () => ({ workflowApi: mocks }));
vi.mock('@/components/ui/dialog', async () => {
  const { h } = await import('vue');
  const pass = { setup: (_props: unknown, { slots }: { slots: Slots }) => () => h('div', {}, slots.default?.()) };
  return { Dialog: pass, DialogContent: pass, DialogDescription: pass, DialogHeader: pass, DialogTitle: pass };
});
import OnecReconciliationDialog from './OnecReconciliationDialog.vue';

let app: App | undefined;
let host: HTMLDivElement;

async function flush() { for (let i = 0; i < 8; i++) await Promise.resolve(); await nextTick(); }
async function mount() {
  host = document.createElement('div');
  document.body.append(host);
  const open = ref(false);
  app = createApp({ render: () => h(OnecReconciliationDialog, { open: open.value, timeZone: 'Europe/Moscow' }) });
  app.mount(host);
  open.value = true;
  await flush();
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => { app?.unmount(); host?.remove(); app = undefined; });

describe('OnecReconciliationDialog (#582)', () => {
  it('отображает валютные и безвалютные расхождения отдельно с корректной валютой, не подставляя рубли', async () => {
    mocks.onecReconciliation.mockResolvedValue({
      syncedAt: '2026-12-27T10:00:00.000Z',
      matched: 1,
      totals: { erpDebt: 1000, onecBalance: 1100, difference: -100 },
      totalsByCurrency: [
        { currency: 'RUB', erpDebt: 1000, onecBalance: 1100, difference: -100 },
        { currency: 'USD', erpDebt: 100, onecBalance: null, difference: null },
        { currency: null, erpDebt: 500, onecBalance: null, difference: null },
      ],
      rows: [
        {
          inn: '7700000016', partyId: 10, title: 'ООО «Альфа»', currency: 'RUB',
          erpInvoiced: 1000, erpPaid: 0, erpDebt: 1000,
          onecDebt: 1100, onecAdvance: 0, onecBalance: 1100, difference: -100,
          comparableWithOnec: true, hasOtherCurrencies: true,
        },
        {
          inn: '7700000016', partyId: 10, title: 'ООО «Альфа»', currency: 'USD',
          erpInvoiced: 100, erpPaid: 0, erpDebt: 100,
          onecDebt: 0, onecAdvance: 0, onecBalance: 0, difference: 100,
          comparableWithOnec: false, hasOtherCurrencies: true,
        },
        {
          inn: '7700000023', partyId: null, title: null, currency: null,
          erpInvoiced: 500, erpPaid: 0, erpDebt: 500,
          onecDebt: 0, onecAdvance: 0, onecBalance: 0, difference: 500,
          comparableWithOnec: false, hasOtherCurrencies: false,
        },
      ],
    });

    await mount();
    const bodyRows = [...host.querySelectorAll('tbody tr')];
    expect(bodyRows).toHaveLength(3);
    // Шапка показывает отдельно итоги ERP по другим валютам.
    expect(host.textContent).toContain('отдельно ERP по другим валютам');
    expect(host.textContent).toContain('$');
    // Строка RUB предупреждает о наличии документов в других валютах.
    expect(bodyRows[0]!.textContent).toContain('у клиента есть документы в другой валюте');
    // Строка USD показывает $ и не подставляет рублёвое сальдо 1С.
    expect(bodyRows[1]!.textContent).toContain('USD');
    expect(bodyRows[1]!.textContent).toContain('$');
    expect(bodyRows[1]!.textContent).toContain('сальдо 1С в RUB');
    expect(bodyRows[1]!.textContent).toContain('не сверяется с RUB');
    // Строка без валюты явно помечена.
    expect(bodyRows[2]!.textContent).toContain('валюта не указана');
    expect(bodyRows[2]!.textContent).not.toContain('₽');
  });
});
