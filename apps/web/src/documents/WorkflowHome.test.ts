// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App, type Slots } from 'vue';
import type { WorkflowHomePage } from '@avateam/shared';
import type { CaseRow } from './home-model';

const mocks = vi.hoisted(() => ({ query: vi.fn(), home: vi.fn(), export: vi.fn(), changeUser: (_id: number) => {} }));
vi.mock('./api', () => ({ workflowApi: mocks }));
vi.mock('../auth', async () => {
  const { ref } = await import('vue');
  const currentUser = ref({ id: 7, role: 'owner' });
  mocks.changeUser = id => { currentUser.value = { id, role: 'owner' }; };
  return { currentUser };
});
vi.mock('./use-onec-status', async () => {
  const { ref } = await import('vue');
  return { useOnecStatus: () => ({ status: ref(null), freshness: ref({ state: 'off', successAt: null }),
    busy: ref(false), importError: ref(''), loadError: ref(''), runImport: vi.fn() }) };
});
vi.mock('@/components/ui/popover', async () => {
  const { h } = await import('vue');
  const pass = { setup: (_props: unknown, { slots }: { slots: Slots }) => () => h('div', {}, slots.default?.()) };
  return { Popover: pass, PopoverContent: pass, PopoverTrigger: pass };
});
vi.mock('./OnecLinkDialog.vue', () => ({ default: { render: () => null } }));
vi.mock('./OnecPartiesDialog.vue', () => ({ default: { render: () => null } }));
vi.mock('./InnDuplicatesDialog.vue', () => ({ default: { render: () => null } }));
vi.mock('./OnecReconciliationDialog.vue', () => ({ default: { render: () => null } }));
vi.mock('../crm/ReceivablesReport.vue', () => ({ __esModule: true, default: { render: () => null } }));
import WorkflowHome from './WorkflowHome.vue';

let app: App | undefined;
let host: HTMLDivElement;
const revision = 'a'.repeat(64);
const BaseURL = URL;
const caseRow = (id: number): CaseRow => ({ type: 'case', id, pay: 'wait', overdue: 0, closedDebt: 0, nextDue: null, managers: [], managerIds: [],
  party: { id: id + 100, title: `Клиент ${id}`, inn: '1234567890', city: 'Якутск', region: 'Якутия', lat: 62, lon: 129 },
  c: { id, kind: 'deal', title: `Договор ${id}`, stage: 'work', stageName: 'В работе', stageColor: '#123456', stageActive: true,
    partyId: id + 100, assignees: [], amount: 100, amountFromField: false, currency: 'RUB', contractKind: null,
    invoiced: 100, paid: 20, unallocated: 0, debt: 80, invoiceCount: 1, plannedDueAt: null, createdAt: '2030-01-01', updatedAt: '2030-01-01' } });
function page(ids = [1, 2], extra: Partial<WorkflowHomePage> = {}): WorkflowHomePage {
  return { revision, rows: ids.map(caseRow), offset: 0, limit: 100, nextOffset: 2, total: 300, unfilteredTotal: 900,
    tabCounts: { deal: 300, invoices: 700, clients: 200, today: 40 }, tabTotals: { deal: 900, invoices: 700, clients: 200, today: 40 },
    tabNouns: ['запись', 'записи', 'записей'], effectiveFilters: {}, parsed: null,
    dict: { stages: [], types: [], regions: [], cities: [], managers: [] }, stages: { deal: [], contract: [] },
    facets: [], kpis: [{ label: 'Ждём денег', value: '9 999 ₽', sub: 'По всей выборке' }], footTotals: { sum: 900000, debt: 800000 }, groups: [], cities: [],
    orphanSummary: null, debtBase: 'Долг по всей выборке', viewCounts: {}, today: '2030-01-01',
    todayCounts: { overdue: 10, soon: 10, plan: 10, call: 10 }, ...extra };
}
async function flush() { for (let i = 0; i < 8; i++) await Promise.resolve(); await nextTick(); }
async function mount() {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(WorkflowHome, { canSeeAll: true, timeZone: 'Asia/Yakutsk', version: 'test' }) });
  app.mount(host); await flush();
}
function click(label: string) {
  const button = [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
  if (!button) throw new Error(`Button not found: ${label}`);
  button.click();
}
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks();
  mocks.changeUser(7);
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value), removeItem: (key: string) => stored.delete(key), clear: () => stored.clear() });
  mocks.query.mockResolvedValue(page());
  mocks.export.mockResolvedValue({ csv: '\uFEFFКлиент\r\nВсе клиенты\r\n', count: 300 });
  vi.stubGlobal('URL', class extends BaseURL {
    static createObjectURL = vi.fn(() => 'blob:workflow');
    static revokeObjectURL = vi.fn();
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});
afterEach(() => { app?.unmount(); host?.remove(); app = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('workflow server pagination UI', () => {
  it('связывает поиск только с существующим списком подсказок (#371)', async () => {
    await mount();
    const search = host.querySelector<HTMLInputElement>('input[aria-label="Поиск и фильтры"]')!;
    expect(search.hasAttribute('aria-controls')).toBe(false);
    search.dispatchEvent(new Event('focus')); await nextTick();
    expect(search.getAttribute('aria-controls')).toBe('wh-suggest');
    expect(host.querySelector('#wh-suggest')).not.toBeNull();
    search.dispatchEvent(new Event('blur')); await nextTick();
    expect(search.hasAttribute('aria-controls')).toBe(false);
    expect(host.querySelector('#wh-suggest')).toBeNull();
  });

  it('показывает долг USD в карточке, итогах, на карте и в доступной подписи города', async () => {
    const row = caseRow(1);
    row.c.currency = 'USD';
    const money = { sum: 0, debt: 0, currencies: [{ currency: 'USD', sum: 100, debt: 80 }] };
    mocks.query.mockResolvedValue(page([], {
      rows: [row], footTotals: money, kpis: [],
      cities: [{ city: 'Якутск', region: null, lat: 62, lon: 129, n: 1, worst: 'wait', offMap: false, ...money }],
    }));
    await mount();
    expect(host.querySelector('.wh-table thead')?.textContent).not.toContain('₽');
    expect(host.querySelector('.wh-table tbody')?.textContent).toContain('80 USD');
    expect(host.querySelector('.wh-foot')?.textContent).toContain('ждём 80 USD');
    click('Карта');
    await vi.advanceTimersByTimeAsync(1); await flush();
    expect(host.querySelector('.wh-map .mb')?.getAttribute('aria-label')).toContain('ждём 80 USD');
    expect(host.querySelector('.wh-map .side .num')?.textContent).toBe('80 USD');
    expect(host.querySelector('.wh-map')?.textContent).not.toContain('₽');
  });

  it('shows full selection counts and financial totals independently of two loaded rows', async () => {
    await mount();
    expect(mocks.home).not.toHaveBeenCalled();
    expect(mocks.query.mock.calls[0]![0]).toMatchObject({ scope: 'all', offset: 0, limit: 100, mode: 'table' });
    expect(host.querySelectorAll('[data-row]')).toHaveLength(2);
    expect(host.textContent).toContain('9 999 ₽');
    expect(host.querySelector('.wh-foot')?.textContent).toContain('300 найденных');
    expect(host.querySelector('.wh-foot')?.textContent).toContain('900 записей');
  });

  it('requests another bounded page using the same revision and preserves exact totals', async () => {
    mocks.query.mockResolvedValueOnce(page()).mockResolvedValueOnce(page([3], { offset: 2, nextOffset: null }));
    await mount();
    click('Показать ещё 200'); await flush();
    expect(mocks.query.mock.calls[1]![0]).toMatchObject({ offset: 2, limit: 200, revision });
    expect(host.querySelectorAll('[data-row]')).toHaveLength(3);
    expect(host.textContent).toContain('9 999 ₽');
  });

  it('resets pagination when sorting changes and rejects a late older page', async () => {
    let finish!: (value: WorkflowHomePage) => void;
    mocks.query.mockResolvedValueOnce(page()).mockReturnValueOnce(new Promise<WorkflowHomePage>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(page([9], { nextOffset: null }));
    await mount(); click('Показать ещё 200');
    host.querySelector<HTMLButtonElement>('th button')!.click();
    await vi.advanceTimersByTimeAsync(1); await flush();
    expect(mocks.query.mock.calls[2]![0]).toMatchObject({ offset: 0, sort: { key: 'cl' } });
    expect(mocks.query.mock.calls[2]![0].revision).toBeUndefined();
    finish(page([3])); await flush();
    expect(host.textContent).toContain('Клиент 9');
    expect(host.textContent).not.toContain('Клиент 3');
  });

  it('asks the server to export every match using the current columns and revision', async () => {
    await mount(); click('Выгрузить CSV'); await flush();
    expect(mocks.export).toHaveBeenCalledWith(expect.objectContaining({ offset: 0, revision,
      columns: expect.arrayContaining(['cl', 'amount', 'debt']) }), expect.any(AbortSignal));
    expect(host.textContent).toContain('Выгружено 300 строк');
  });

  it('loads map aggregates explicitly instead of recomputing them from the page', async () => {
    mocks.query.mockResolvedValueOnce(page()).mockResolvedValueOnce(page([], { nextOffset: null, cities: [
      { city: 'Якутск', region: 'Якутия', lat: 62, lon: 129, n: 999, sum: 100000, debt: 50000, worst: 'wait', offMap: false },
    ] }));
    await mount(); click('Карта'); await vi.advanceTimersByTimeAsync(1); await flush();
    expect(mocks.query.mock.calls[1]![0]).toMatchObject({ mode: 'map', offset: 0 });
    expect(host.querySelector('.wh-map')?.textContent).toContain('999');
  });

  it('refreshes a changed selection before allowing another full export', async () => {
    mocks.export.mockRejectedValue(Object.assign(new Error('Список изменился'), { status: 409 }));
    mocks.query.mockResolvedValueOnce(page()).mockResolvedValueOnce(page([9], { revision: 'b'.repeat(64) }));
    await mount(); click('Выгрузить CSV'); await flush();
    expect(mocks.query).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain('Повторите выгрузку');
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('commits an example using the server interpretation of that example', async () => {
    const parsed: WorkflowHomePage['parsed'] = { filters: { city: 'Якутск', pay: 'overdue' }, understood: [], rest: '', openId: null, tab: null };
    mocks.query.mockImplementation(async (input) => page([1], { parsed: input.search ? parsed : null }));
    await mount();
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Поиск и фильтры"]')!;
    input.dispatchEvent(new FocusEvent('focus')); await nextTick();
    [...host.querySelectorAll('button')].find(button => button.textContent?.includes('якутск просрочка'))!.click();
    await flush(); await vi.advanceTimersByTimeAsync(1); await flush();
    expect(mocks.query.mock.calls.some(([request]) => request.search === 'якутск просрочка')).toBe(true);
    expect(mocks.query.mock.calls.at(-1)![0]).toMatchObject({ search: '', filters: { city: 'Якутск', pay: 'overdue' } });
    expect(input.value).toBe('');
  });

  it('does not apply an older search when Enter beats the new debounce response', async () => {
    const oldParsed: WorkflowHomePage['parsed'] = { filters: { mgr: 'me' }, understood: [], rest: '', openId: null, tab: null };
    const newParsed: WorkflowHomePage['parsed'] = { filters: { city: 'Якутск', pay: 'overdue' }, understood: [], rest: '', openId: null, tab: null };
    let finish!: (value: WorkflowHomePage) => void;
    mocks.query.mockResolvedValueOnce(page()).mockResolvedValueOnce(page([1], { parsed: oldParsed }))
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue(page([1]));
    await mount();
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Поиск и фильтры"]')!;
    input.value = 'мои'; input.dispatchEvent(new Event('input')); await nextTick();
    await vi.advanceTimersByTimeAsync(200); await flush();
    input.value = 'якутск просрочка'; input.dispatchEvent(new Event('input')); await nextTick();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await flush();
    expect(mocks.query.mock.calls.at(-1)![0].search).toBe('якутск просрочка');
    expect(input.value).toBe('якутск просрочка');
    finish(page([1], { parsed: newParsed })); await flush(); await vi.advanceTimersByTimeAsync(1); await flush();
    expect(mocks.query.mock.calls.at(-1)![0]).toMatchObject({ search: '', filters: { city: 'Якутск', pay: 'overdue' } });
    expect(mocks.query.mock.calls.at(-1)![0].filters.mgr).toBeUndefined();
  });

  it('reloads an identical query for a new viewer and ignores the former viewer response', async () => {
    let finish!: (value: WorkflowHomePage) => void;
    mocks.query.mockResolvedValueOnce(page()).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(page([9]));
    await mount(); click('Показать ещё 200');
    mocks.changeUser(8); await nextTick(); await vi.advanceTimersByTimeAsync(1); await flush();
    expect(mocks.query).toHaveBeenCalledTimes(3);
    expect(mocks.query.mock.calls[1]![1].aborted).toBe(true);
    finish(page([3])); await flush();
    expect(host.textContent).toContain('Клиент 9');
    expect(host.textContent).not.toContain('Клиент 3');
  });

  it('C7-07: включает tabular-nums для подписи KPI и ячеек с суммами и датами', async () => {
    await mount();
    const kpiSub = host.querySelector('.wh-kpi-sub')!;
    expect(kpiSub.className).toContain('tabular-nums');
    const amountCell = host.querySelector('tbody td.num')!;
    expect(amountCell.className).toContain('tabular-nums');
  });

  it('#730: передаёт timeZone на сервер и показывает столбец «Создана в ERP» в локальном поясе', async () => {
    const row = caseRow(1);
    row.c.createdAt = '2026-12-31T16:00:00Z';
    mocks.query.mockResolvedValue(page([], { rows: [row] }));
    await mount();
    expect(mocks.query.mock.calls[0]![0]).toMatchObject({ timeZone: 'Asia/Yakutsk' });
    expect(host.querySelector('.wh-table tbody')?.textContent).toContain('01.01.2027');
    expect(host.querySelector('.wh-table tbody')?.textContent).not.toContain('31.12.2026');
  });
});
