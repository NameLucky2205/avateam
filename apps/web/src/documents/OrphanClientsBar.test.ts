// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import OrphanClientsBar from './OrphanClientsBar.vue';

/**
 * Жучок №222: «Клиента нет в ERP» с кнопками «Завести клиентов из 1С» и «Дубли
 * клиентов» QA не нашёл — группа стояла под сотнями счетов. Полоса над
 * таблицей видна сразу и ведёт к тем же действиям.
 */
let app: App | undefined;
let host: HTMLDivElement | undefined;
const on = { show: vi.fn(), parties: vi.fn(), duplicates: vi.fn() };

async function mount(props: { onClientsTab: boolean; onecConfigured: boolean }): Promise<HTMLDivElement> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(OrphanClientsBar, {
    summary: { invoices: 355, clients: 121, debt: 15_470_000 }, ...props,
    onShow: on.show, onParties: on.parties, onDuplicates: on.duplicates,
  }) });
  app.mount(host);
  await nextTick();
  return host;
}
const buttons = (root: HTMLElement) => [...root.querySelectorAll('button')].map(button => button.textContent?.trim());
const click = (root: HTMLElement, label: string) => [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === label)!.click();

afterEach(() => { app?.unmount(); host?.remove(); app = undefined; host = undefined; vi.clearAllMocks(); });

describe('полоса «Клиента нет в ERP»', () => {
  it('во вкладке «Счета»: числа и три кнопки, каждая — своё действие', async () => {
    const root = await mount({ onClientsTab: false, onecConfigured: true });
    const text = root.textContent ?? '';
    expect(text).toContain('Клиента нет в ERP');
    expect(text).toContain('355 счетов');
    expect(text).toContain('121 клиент из 1С');
    expect(text).toContain('ждём');
    expect(buttons(root)).toEqual(['Показать группу', 'Завести клиентов из 1С', 'Дубли клиентов']);
    click(root, 'Показать группу');
    click(root, 'Завести клиентов из 1С');
    click(root, 'Дубли клиентов');
    expect([on.show, on.parties, on.duplicates].map(fn => fn.mock.calls.length)).toEqual([1, 1, 1]);
  });

  it('во вкладке «Клиенты» объясняет, что их здесь нет, и ведёт к их счетам', async () => {
    const root = await mount({ onClientsTab: true, onecConfigured: true });
    expect(root.textContent).toContain('В этой вкладке только клиенты из ERP');
    expect(buttons(root)[0]).toBe('Показать их счета');
  });

  it('без подключённой 1С «Завести клиентов из 1С» не предлагается', async () => {
    const root = await mount({ onClientsTab: false, onecConfigured: false });
    expect(buttons(root)).toEqual(['Показать группу', 'Дубли клиентов']);
  });
});
