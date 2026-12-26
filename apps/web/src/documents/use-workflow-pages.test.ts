// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, type App } from 'vue';
import type { WorkflowHomePage, WorkflowHomeQuery } from '@avateam/shared';
import { useWorkflowPages } from './use-workflow-pages';

let app: App | undefined;
afterEach(() => { app?.unmount(); app = undefined; });
function mount(read: Parameters<typeof useWorkflowPages>[0]) {
  let state!: ReturnType<typeof useWorkflowPages>;
  app = createApp({ setup: () => { state = useWorkflowPages(read); return () => h('div'); } });
  app.mount(document.createElement('div'));
  return state;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const query = { scope: 'mine', tab: 'deal', filters: {}, search: '', sort: { key: 'pay', dir: 1 }, group: '',
  offset: 0, limit: 100, today: '2030-01-01', mode: 'table', viewFilters: [] } as WorkflowHomeQuery;
const revision = 'a'.repeat(64);
const row = (id: number) => ({ type: 'case', id }) as WorkflowHomePage['rows'][number];
function result(ids: number[], nextOffset: number | null = null): WorkflowHomePage & { revision: string } {
  return { rows: ids.map(row), offset: 0, limit: 100, total: 300, unfilteredTotal: 300, nextOffset,
    tabCounts: { deal: 300, invoices: 0, clients: 0, today: 0 }, tabTotals: { deal: 300, invoices: 0, clients: 0, today: 0 },
    tabNouns: ['запись', 'записи', 'записей'], effectiveFilters: {}, parsed: null,
    dict: { stages: [], types: [], regions: [], cities: [], managers: [] }, stages: { deal: [], contract: [] },
    todayCounts: { overdue: 0, soon: 0, plan: 0, call: 0 }, facets: [], kpis: [],
    footTotals: { sum: 500, debt: 200 }, groups: [], cities: [], orphanSummary: null, debtBase: null, viewCounts: {}, today: '2030-01-01', revision };
}

describe('server workflow pages', () => {
  it('loads a bounded first page and appends once without replacing whole-selection totals', async () => {
    const read = vi.fn().mockResolvedValueOnce(result([1, 2], 2)).mockResolvedValueOnce({ ...result([2, 3]), offset: 2 });
    const state = mount(read);
    await state.load(query);
    await state.loadMore();
    expect(read.mock.calls[0]![0]).toMatchObject({ offset: 0, limit: 100 });
    expect(read.mock.calls[1]![0]).toMatchObject({ offset: 2, limit: 200, revision });
    expect(state.page.value?.rows.map(item => item.id)).toEqual([1, 2, 3]);
    expect(state.page.value?.footTotals).toEqual({ sum: 500, debt: 200 });
  });

  it('keeps previous page on filter/search change (zero CLS), aborts old request and ignores late results', async () => {
    const old = deferred<WorkflowHomePage>();
    const next = deferred<WorkflowHomePage>();
    const read = vi.fn().mockResolvedValueOnce(result([1], 1)).mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    const state = mount(read);
    await state.load(query);
    const more = state.loadMore();
    state.invalidate();
    expect(state.page.value?.rows.map(item => item.id)).toEqual([1]);
    const loading = state.load({ ...query, filters: { pay: 'overdue' } });
    expect(state.page.value?.rows.map(item => item.id)).toEqual([1]);
    expect(read.mock.calls[1]![1].aborted).toBe(true);
    next.resolve(result([9]));
    await loading;
    old.resolve(result([2]));
    await more;
    expect(state.page.value?.rows.map(item => item.id)).toEqual([9]);
    expect(state.error.value).toBe('');
  });

  it('clears previous page on tab/scope switch or explicit invalidate(true)', async () => {
    const next = deferred<WorkflowHomePage>();
    const read = vi.fn().mockResolvedValueOnce(result([1])).mockReturnValueOnce(next.promise);
    const state = mount(read);
    await state.load(query);
    const loading = state.load({ ...query, tab: 'invoices' });
    expect(state.page.value).toBeNull();
    next.resolve(result([7]));
    await loading;
    expect(state.page.value?.rows.map(item => item.id)).toEqual([7]);
    state.invalidate(true);
    expect(state.page.value).toBeNull();
  });

  it('does not request the next page twice and retains shown rows on a failed append', async () => {
    const more = deferred<WorkflowHomePage>();
    const read = vi.fn().mockResolvedValueOnce(result([1], 1)).mockReturnValueOnce(more.promise);
    const state = mount(read);
    await state.load(query);
    const first = state.loadMore();
    await state.loadMore();
    expect(read).toHaveBeenCalledTimes(2);
    more.reject(new Error('Сервис недоступен'));
    await first;
    expect(state.page.value?.rows.map(item => item.id)).toEqual([1]);
    expect(state.error.value).toBe('Сервис недоступен');
    expect(state.loadingMore.value).toBe(false);
  });

  it('aborts the request on unmount and ignores its eventual result', async () => {
    const wait = deferred<WorkflowHomePage>();
    const read = vi.fn().mockReturnValue(wait.promise);
    const state = mount(read);
    const work = state.load(query);
    app!.unmount(); app = undefined;
    expect(read.mock.calls[0]![1].aborted).toBe(true);
    wait.resolve(result([1]));
    await work;
    expect(state.page.value).toBeNull();
  });

  it('reloads the first page instead of combining different data revisions', async () => {
    const read = vi.fn().mockResolvedValueOnce(result([1], 1))
      .mockRejectedValueOnce(Object.assign(new Error('Список изменился'), { status: 409 }))
      .mockResolvedValueOnce({ ...result([9]), revision: 'b'.repeat(64) });
    const state = mount(read);
    await state.load(query);
    await state.loadMore();
    expect(read.mock.calls[2]![0]).toMatchObject({ offset: 0, limit: 100 });
    expect(read.mock.calls[2]![0].revision).toBeUndefined();
    expect(state.page.value?.rows.map(item => item.id)).toEqual([9]);
    expect(state.notice.value).toContain('Список изменился');
  });
});
