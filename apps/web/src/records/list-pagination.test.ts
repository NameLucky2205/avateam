// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import type { ObjectType, RecordFull, RecordSearchInput } from '../api';

const mocks = vi.hoisted(() => ({
  searchRecords: vi.fn(), objectType: vi.fn(), teams: vi.fn(), recordCounts: vi.fn(),
  exportRecordsCsv: vi.fn(), warning: vi.fn(), tick: undefined as (() => Promise<void>) | undefined,
}));
vi.mock('../api', () => ({ api: mocks }));
vi.mock('../auth', async () => ({ currentUser: (await import('vue')).ref({ id: 7, role: 'owner' }) }));
vi.mock('../composables/useVisiblePolling', () => ({
  useVisiblePolling: (tick: () => Promise<void>) => { mocks.tick = tick; },
}));
vi.mock('@/components/ui/sonner', () => ({ toast: { warning: mocks.warning, success: vi.fn(), error: vi.fn() } }));

const { default: RecordsView } = await import('../RecordsView.vue');

interface ListState {
  rows: RecordFull[];
  filteredRows: RecordFull[];
  sortedRows: RecordFull[];
  uniqueProjects: Array<{ id: number }>;
  loadingMore: boolean;
  filterPriority: string;
  filterAssignee: string;
  filterStatus: string;
  visibleKeys: string[];
  toggleColumn: (key: string) => void;
  toggleSort: (key: string) => void;
  loadMore: () => Promise<void>;
  load: () => Promise<void>;
  prepareToolbarFilters: (open?: boolean) => void;
  exportCsv: () => Promise<void>;
}

let app: App | undefined;
let host: HTMLDivElement | undefined;
let records: RecordFull[];
const type: ObjectType = { id: 1, key: 'deal', name: 'Сделки', fields: [], statuses: [] } as unknown as ObjectType;
const flush = async () => { for (let i = 0; i < 5; i++) { await Promise.resolve(); await nextTick(); } };

function row(id: number, patch: Partial<RecordFull> = {}): RecordFull {
  return {
    id, title: `Запись ${id}`, objectTypeId: 1, objectTypeKey: 'deal', objectTypeName: 'Сделка',
    statusKey: null, statusName: null, statusColor: null, statusId: null, assignees: [], data: {},
    dueAt: null, startAt: null, createdAt: '2026-11-01T00:00:00Z', updatedAt: null,
    projectId: null, projectName: null, counterpartyId: null, counterpartyName: null,
    teamId: null, teamName: null, parentId: null, parentTitle: null, authorId: null,
    ...patch,
  } as RecordFull;
}

function page(body: RecordSearchInput) {
  const ascending = body.sort?.[0]?.dir === 'asc';
  const ordered = [...records].sort((a, b) => ascending ? a.id - b.id : b.id - a.id);
  const limit = body.limit ?? 200;
  const start = ((body.page ?? 1) - 1) * limit;
  return { data: ordered.slice(start, start + limit), meta: { total: body.withTotal === false ? null : records.length } };
}

async function mount(): Promise<ListState> {
  host = document.createElement('div');
  document.body.append(host);
  // Exercise the real component setup/watchers without rendering thousands of
  // UI-library nodes. The tests observe record requests and actual list state.
  app = createApp({ ...RecordsView, render: () => null }, { objectTypeKey: 'deal' });
  const vm = app.mount(host);
  await flush();
  return (vm.$ as unknown as { setupState: ListState }).setupState;
}

beforeEach(() => {
  vi.clearAllMocks();
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  records = Array.from({ length: 450 }, (_, i) => row(i + 1));
  mocks.searchRecords.mockImplementation(async (body: RecordSearchInput) => page(body));
  mocks.objectType.mockResolvedValue(type);
  mocks.teams.mockResolvedValue([]);
  mocks.recordCounts.mockResolvedValue({ total: records.length, buckets: { open: records.length, all: records.length, closed: 0 } });
  mocks.exportRecordsCsv.mockResolvedValue({ csv: 'id', rows: 200, truncated: false });
  URL.createObjectURL = vi.fn(() => 'blob:test');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});
afterEach(() => { app?.unmount(); host?.remove(); app = undefined; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('постраничный реестр', () => {
  it('после смены убывания на возрастание начинает с первой страницы и не теряет записи', async () => {
    const state = await mount();
    expect(mocks.searchRecords).toHaveBeenCalledTimes(1);
    expect(state.rows.map((r) => r.id)).toEqual(Array.from({ length: 200 }, (_, i) => 450 - i));
    state.toggleSort('id');
    await flush();
    expect(state.rows[0]?.id).toBe(1);
    await state.loadMore();
    await state.loadMore();
    expect(state.rows.map((r) => r.id)).toEqual(Array.from({ length: 450 }, (_, i) => i + 1));
    expect(mocks.searchRecords.mock.calls.slice(1).map(([body]) => body.page)).toEqual([1, 2, 3]);
  });

  it('восстанавливает сохранённую сортировку до первого запроса записей', async () => {
    localStorage.setItem('avateam:records:deal:columns', JSON.stringify({ sort: { key: 'f:rank', dir: 'asc' } }));
    mocks.objectType.mockResolvedValue({ ...type, fields: [{ id: 1, key: 'rank', name: 'Ранг', type: 'number', options: {} }] });
    const state = await mount();
    expect(mocks.searchRecords.mock.calls.filter(([body]) => body.page === 1)).toHaveLength(1);
    expect(mocks.searchRecords.mock.calls[0]?.[0].sort).toBeUndefined();
    expect(state.rows).toHaveLength(450);
  });

  it('числовые JSON-поля сортирует как числа, включая строки со следующих страниц', async () => {
    mocks.objectType.mockResolvedValue({ ...type, fields: [{ id: 1, key: 'rank', name: 'Ранг', type: 'number', options: {} }] });
    records = records.map((r) => ({ ...r, data: { rank: r.id === 1 ? 1 : r.id === 2 ? 2 : 10 } }));
    const state = await mount();
    state.toggleSort('f:rank');
    await flush();
    expect(state.rows).toHaveLength(450);
    expect(state.sortedRows.slice(0, 3).map((r) => r.data.rank)).toEqual([1, 2, 10]);
  });

  it('явную сортировку названий сохраняет в естественном порядке чисел', async () => {
    records = records.map((r) => ({ ...r, title: r.id === 1 ? 'Запись 2' : r.id === 2 ? 'Запись 10' : `Я ${r.id}` }));
    const state = await mount();
    state.toggleSort('title');
    await flush();
    expect(state.rows).toHaveLength(450);
    expect(state.sortedRows.slice(0, 2).map((r) => r.title)).toEqual(['Запись 2', 'Запись 10']);
    expect(mocks.searchRecords.mock.calls.every(([body]) => body.sort === undefined)).toBe(true);
  });

  it('статусы сортирует по видимому названию, а не ключу сервера', async () => {
    records = [row(1, { statusKey: 'z', statusName: 'Альфа' }), row(2, { statusKey: 'a', statusName: 'Янтарь' })];
    const state = await mount();
    state.toggleSort('status');
    await flush();
    expect(state.sortedRows.map((r) => r.id)).toEqual([1, 2]);
  });

  it('игнорирует старую следующую страницу после смены сортировки', async () => {
    const state = await mount();
    let finish!: (value: ReturnType<typeof page>) => void;
    mocks.searchRecords.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const pending = state.loadMore();
    await flush();
    state.toggleSort('id');
    await flush();
    finish({ data: [row(999)], meta: { total: 450 } });
    await pending;
    expect(state.rows.map((r) => r.id)).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
    expect(state.loadingMore).toBe(false);
  });

  it('старое фоновое обновление не стирает догруженную страницу', async () => {
    const state = await mount();
    let finish!: (value: ReturnType<typeof page>) => void;
    mocks.searchRecords.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const refresh = mocks.tick!();
    await flush();
    await state.loadMore();
    expect(state.rows).toHaveLength(400);
    finish({ data: [row(999)], meta: { total: 450 } });
    await refresh;
    expect(state.rows).toHaveLength(400);
    expect(state.rows.some((r) => r.id === 999)).toBe(false);
  });

  it('открытие фильтра во время первой загрузки догружает варианты со следующих страниц', async () => {
    records[0] = row(1, { projectId: 91, projectName: 'Проект со следующей страницы' });
    let finish!: (value: ReturnType<typeof page>) => void;
    mocks.searchRecords.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const state = await mount();
    state.prepareToolbarFilters(true);
    finish(page({ page: 1, limit: 200 }));
    await flush();
    expect(state.rows).toHaveLength(450);
    expect(state.uniqueProjects).toContainEqual({ id: 91, name: 'Проект со следующей страницы' });
  });

  it('быстрый фильтр находит запись за первой страницей и экспортирует только совпадения', async () => {
    records[0] = row(1, { data: { priority: 1 } });
    const state = await mount();
    state.filterPriority = '1';
    await flush();
    expect(state.filteredRows.map((r) => r.id)).toEqual([1]);
    await state.exportCsv();
    expect(mocks.exportRecordsCsv.mock.calls[0]?.[3]).toEqual([1]);
  });

  it('открытие фильтра во время догрузки страницы не теряет запрос на полный набор вариантов', async () => {
    records = Array.from({ length: 1000 }, (_, i) => row(i + 1));
    const state = await mount();
    let finish!: (value: ReturnType<typeof page>) => void;
    mocks.searchRecords.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const pending = state.loadMore();
    state.prepareToolbarFilters(true);
    finish(page({ page: 2, limit: 200 }));
    await pending;
    await flush();
    expect(state.rows).toHaveLength(1000);
  });

  it('не начинает экспорт до завершения догрузки для фильтра', async () => {
    const state = await mount();
    let finish!: (value: ReturnType<typeof page>) => void;
    mocks.searchRecords.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    state.filterPriority = '1';
    await flush();
    await state.exportCsv();
    expect(mocks.exportRecordsCsv).not.toHaveBeenCalled();
    expect(mocks.warning).toHaveBeenCalledWith('Дождитесь загрузки списка', expect.any(Object));
    finish(page({ page: 2, limit: 200 }));
    await flush();
  });

  it('пустой результат активного фильтра передаёт пустой набор id для CSV', async () => {
    records = [row(1)];
    const state = await mount();
    state.filterPriority = '1';
    await flush();
    await state.exportCsv();
    expect(mocks.exportRecordsCsv.mock.calls[0]?.[3]).toEqual([]);
  });

  it('сохраняет отбор по имени исполнителя и статусу', async () => {
    records[0] = row(1, {
      assignees: [{ id: 10, name: 'Анна Иванова', role: 'assignee' }],
      data: {
        _planfixStatus: { id: 17, name: 'Импортирован', isActive: true },
      },
    });
    const state = await mount();
    state.filterAssignee = 'name:Анна Иванова';
    state.filterStatus = 'pf:17';
    await flush();
    expect(state.filteredRows.map((r) => r.id)).toEqual([1]);
    await state.exportCsv();
    expect(mocks.exportRecordsCsv.mock.calls[0]?.[3]).toEqual([1]);
  });

  it('при полном совпадении первой страницы не экспортирует неподходящие записи за потолком', async () => {
    records = Array.from({ length: 2100 }, (_, i) => row(i + 1, { data: { priority: i >= 100 ? 1 : 2 } }));
    const state = await mount();
    state.filterPriority = '1';
    await flush();
    expect(state.rows).toHaveLength(2000);
    await state.exportCsv();
    const ids = mocks.exportRecordsCsv.mock.calls[0]?.[3] as number[];
    expect(ids).toHaveLength(2000);
    expect(ids.every((id) => id > 100)).toBe(true);
    expect(mocks.warning).toHaveBeenCalledWith('Выгружена загруженная часть списка', expect.any(Object));
  });

  it('не запоминает колонки по неполной странице и сохраняет ручной выбор при догрузке', async () => {
    const state = await mount();
    expect(localStorage.getItem('avateam.list.autoColumns.v2.deal')).toBeNull();
    state.toggleColumn('created');
    const selected = [...state.visibleKeys];
    await state.loadMore();
    expect(state.visibleKeys).toEqual(selected);
  });

  it('пересчитывает автоматические колонки по догруженным строкам и запоминает только полный набор', async () => {
    mocks.objectType.mockResolvedValue({ ...type, fields: [{ id: 1, key: 'rank', name: 'Ранг', type: 'number', options: {} }] });
    records = records.map((r) => r.id <= 200 ? { ...r, data: { rank: r.id } } : r);
    const state = await mount();
    expect(state.visibleKeys).not.toContain('f:rank');
    expect(localStorage.getItem('avateam.list.autoColumns.v2.deal')).toBeNull();
    state.prepareToolbarFilters(true);
    await flush();
    expect(state.visibleKeys).toContain('f:rank');
    expect(JSON.parse(localStorage.getItem('avateam.list.autoColumns.v2.deal')!).keys).toContain('f:rank');
  });
});
