// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App, type Slots } from 'vue';
import { setLocale } from '@/i18n';

const mocks = vi.hoisted(() => ({ onecParties: vi.fn(), onecApplyParties: vi.fn() }));
vi.mock('./api', () => ({ workflowApi: mocks }));
vi.mock('@/components/ui/dialog', async () => {
  const { h } = await import('vue');
  const pass = { setup: (_props: unknown, { slots }: { slots: Slots }) => () => h('div', {}, slots.default?.()) };
  return { Dialog: pass, DialogContent: pass, DialogDescription: pass, DialogHeader: pass, DialogTitle: pass };
});
vi.mock('@/components/ActionHelp.vue', () => ({ default: { render: () => null } }));
import OnecPartiesDialog from './OnecPartiesDialog.vue';

let app: App | undefined;
let host: HTMLDivElement;

async function flush() { for (let i = 0; i < 8; i++) await Promise.resolve(); await nextTick(); }
async function mount() {
  host = document.createElement('div');
  document.body.append(host);
  const open = ref(false);
  app = createApp({ render: () => h(OnecPartiesDialog, { open: open.value }) });
  app.mount(host);
  open.value = true;
  await flush();
}

beforeEach(() => vi.clearAllMocks());
afterEach(async () => {
  app?.unmount();
  host?.remove();
  app = undefined;
  await setLocale('ru', { persistRemote: false });
});

describe('OnecPartiesDialog (#580)', () => {
  it('выводит суммы счетов раздельно по валютам и не показывает валютные счета в рублях', async () => {
    mocks.onecParties.mockResolvedValue({
      months: 12,
      existing: 0,
      duplicates: [],
      unnamed: [],
      create: [
        {
          inn: '7700000016', title: 'ООО «Мультивалюта»', kpp: '770001001', legalName: null,
          contracts: 1, invoices: 3, invoiced: null,
          invoicedByCurrency: [{ currency: 'RUB', amount: 15000 }, { currency: 'USD', amount: 250 }],
          lastAt: '2026-12-20',
        },
        {
          inn: '7700000023', title: 'ООО «Евро»', kpp: null, legalName: null,
          contracts: 1, invoices: 1, invoiced: null,
          invoicedByCurrency: [{ currency: 'EUR', amount: 400 }],
          lastAt: '2026-12-19',
        },
        {
          inn: '7700000030', title: 'ООО «Без валюты»', kpp: null, legalName: null,
          contracts: 0, invoices: 1, invoiced: null,
          invoicedByCurrency: [{ currency: null, amount: 300 }],
          lastAt: '2026-12-18',
        },
        {
          inn: '7700000047', title: 'ООО «Только RUB скаляр»', kpp: null, legalName: null,
          contracts: 1, invoices: 1, invoiced: 12000,
          lastAt: '2026-12-17',
        },
      ],
    });

    await mount();
    const cells = [...host.querySelectorAll('tbody tr')].map(tr => tr.children[3]!.textContent!.trim());
    expect(cells[0]).toContain('₽');
    expect(cells[0]).toContain('USD');
    expect(cells[0]).toContain('·');
    expect(cells[1]).toContain('EUR');
    expect(cells[1]).not.toContain('₽');
    expect(cells[2]).toContain('без валюты');
    expect(cells[2]).not.toContain('₽');
    expect(cells[3]).toContain('₽');
  });

  it('в EN-локали корректно форматирует sentinel «без валюты» как no currency и скалярный fallback в RUB', async () => {
    await setLocale('en', { persistRemote: false });
    mocks.onecParties.mockResolvedValue({
      months: 12,
      existing: 0,
      duplicates: [],
      unnamed: [],
      create: [
        {
          inn: '7700000030', title: 'ООО «Без валюты»', kpp: null, legalName: null,
          contracts: 0, invoices: 1, invoiced: null,
          invoicedByCurrency: [{ currency: null, amount: 300 }],
          lastAt: '2026-12-18',
        },
        {
          inn: '7700000047', title: 'ООО «Скаляр RUB»', kpp: null, legalName: null,
          contracts: 1, invoices: 1, invoiced: 15000,
          lastAt: '2026-12-17',
        },
      ],
    });

    await mount();
    const cells = [...host.querySelectorAll('tbody tr')].map(tr => tr.children[3]!.textContent!.trim());
    expect(cells[0]).toBe('300 no currency');
    expect(cells[0]).not.toContain('₽');
    expect(cells[0]).not.toContain('$');
    expect(cells[1]).toContain('₽');
    expect(cells[1]).not.toContain('$');
  });
});
