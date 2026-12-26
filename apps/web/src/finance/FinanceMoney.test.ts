// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { createApp, nextTick } from 'vue';
import FinanceMoney from './FinanceMoney.vue';

const { details, fetchMoney } = vi.hoisted(() => ({ details: vi.fn(), fetchMoney: vi.fn() }));
vi.mock('../api', () => ({ api: { finance: {
  money: fetchMoney,
  moneyDetails: details,
} } }));

it.each([
  { by: 'item', net: -10 }, { by: 'party', net: -10 },
  { by: 'item', net: null }, { by: 'party', net: null },
])('в спорном месяце скрывает непроверенные суммы и их расшифровки ($by, поток $net)', async ({ by, net }) => {
  const report = {
    months: ['2026-01', '2026-02'], columns: ['2026-01', '2026-02'], accounts: [], planExcluded: [],
    incompleteMonths: ['2026-02'], error: 'ДДС за 2026-02 неполны',
    rows: [{ section: 'income', title: 'Поступления', byMonth: [27, null], total: null }],
    income: [27, null], outcome: [0, null], net: [27, net],
  };
  fetchMoney.mockResolvedValue(report);
  details.mockClear();
  const host = document.createElement('div');
  const app = createApp(FinanceMoney);
  app.mount(host);
  try {
    await nextTick();
    await nextTick();
    if (by === 'party') {
      [...host.querySelectorAll('button')].find((b) => b.textContent === 'По контрагентам')!.click();
      await vi.waitFor(() => expect(fetchMoney).toHaveBeenLastCalledWith(expect.objectContaining({ by }), false));
      await nextTick();
    }
    expect(host.textContent).toContain('ДДС за 2026-02 неполны');
    const line = (label: string) => [...host.querySelectorAll('tbody tr')]
      .find((tr) => tr.firstElementChild?.textContent?.trim() === label)!;
    const values = (label: string) => [...line(label).querySelectorAll('td')].slice(1).map((td) => td.textContent?.trim());
    expect(values('Итого поступления')).toEqual(['27', '—', '—']);
    expect(values('Итого выплаты')).toEqual(['0', '—', '—']);
    expect(values('Чистый денежный поток')).toEqual(net === null ? ['27', '—', '—'] : ['27', '-10', '17']);
    const buttons = host.querySelectorAll<HTMLButtonElement>('button[aria-label^="Платежи"]');
    expect(buttons).toHaveLength(1);
    buttons[0]!.closest('tr')!.click();
    await nextTick();
    expect(details).not.toHaveBeenCalled();
  } finally { app.unmount(); }
});

it('платежи раскрываются кнопкой месяца, Escape возвращает фокус в ячейку', async () => {
  fetchMoney.mockResolvedValue({
    months: ['2026-01'], columns: ['2026-01', '2026-02'], accounts: [], planExcluded: [],
    rows: [{ section: 'income', title: 'Аренда', byMonth: [300.98, 0], total: 300.98 }],
    income: [300.98, 0], outcome: [0, 0], net: [300.98, 0],
  });
  details.mockResolvedValue({ payments: [], count: 0, total: 0 });
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(FinanceMoney);
  app.mount(host);
  try {
    await nextTick();
    await nextTick();
    const buttons = host.querySelectorAll<HTMLButtonElement>('button[aria-label^="Платежи"]');
    // Январь и итог. У непрочитанного февраля нет кнопки.
    expect(buttons.length).toBe(2);
    const january = buttons[0]!;
    expect(january.getAttribute('aria-label')).toContain('Аренда');
    expect(january.textContent).toBe('300,98');
    january.focus();
    january.click();
    await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).not.toBeNull(), { timeout: 5000 });
    expect(details).toHaveBeenCalledWith(expect.objectContaining({ month: '2026-01' }));
    const dialog = document.querySelector('[role=dialog]')!;
    await vi.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(january));
  } finally {
    app.unmount();
    host.remove();
  }
});
