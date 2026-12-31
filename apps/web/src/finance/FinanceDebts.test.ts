// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, type App } from 'vue';
import type { DebtsReport } from '../api';
import FinanceDebts from './FinanceDebts.vue';

const { debts } = vi.hoisted(() => ({ debts: vi.fn() }));
vi.mock('../api', () => ({ api: { finance: { debts } } }));

const report: DebtsReport = {
  today: '2026-05-01',
  asOf: '2026-05-01T10:00:00Z',
  receivable: { amount: 1500, byAge: [1500, 0, 0, 0], byGroup: { customers: 1500, suppliers: 0, other: 0 }, count: 2 },
  payable: { amount: 0, byAge: [0, 0, 0, 0], byGroup: { customers: 0, suppliers: 0, other: 0 }, count: 0 },
  rows: [
    {
      side: 'receivable', group: 'customers', ref: 'cp-1', title: 'ООО Альфа', amount: 1000, byAge: [1000, 0, 0, 0],
      counterpartyId: 501, caseId: 701,
    },
    {
      side: 'receivable', group: 'customers', ref: 'cp-2', title: 'ИП Без Привязки', amount: 500, byAge: [500, 0, 0, 0],
      counterpartyId: null, caseId: null,
    },
  ],
  missing: [],
  error: null,
};

let app: App;
afterEach(() => {
  app.unmount();
  vi.resetAllMocks();
});

describe('FinanceDebts ERP drill-down (Audit 4 #13)', () => {
  it('открывает карточку контрагента и договора по клику и оставляет статичный текст для несвязанных строк', async () => {
    const opened: number[] = [];
    debts.mockResolvedValueOnce(report);
    const host = document.createElement('div');
    app = createApp({
      render: () => h(FinanceDebts, { 'onOpen-record': (id: number) => { opened.push(id); } }),
    });
    app.mount(host);
    await vi.waitFor(() => expect(host.textContent).toContain('ООО Альфа'));

    const rows = host.querySelectorAll('tbody tr');
    const mappedRow = rows[0]!;
    const unmappedRow = rows[1]!;

    const buttonsInMapped = [...mappedRow.querySelectorAll<HTMLButtonElement>('button')];
    expect(buttonsInMapped.map((b) => b.textContent?.trim())).toEqual(['ООО Альфа', '#701']);
    buttonsInMapped[0]!.click();
    buttonsInMapped[1]!.click();
    expect(opened).toEqual([501, 701]);

    // Несопоставленная строка — без кликабельных кнопок
    expect(unmappedRow.querySelectorAll('button')).toHaveLength(0);
    expect(unmappedRow.textContent).toContain('ИП Без Привязки');
  });
});
