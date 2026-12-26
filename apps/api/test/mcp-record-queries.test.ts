import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  list: vi.fn(), search: vi.fn(), funnel: vi.fn(),
}));
vi.mock('../src/records.js', () => ({
  listRecords: mocks.list, searchRecordsByFilter: mocks.search, getFunnel: mocks.funnel,
}));
vi.mock('../src/overdue.js', () => ({ dayTimeZone: async () => 'America/New_York' }));
vi.mock('../src/user-timezone.js', () => ({ userTimezone: async () => 'Asia/Yakutsk' }));

import { listRecordsTool, recordQueryTools } from '../src/mcp/record-queries.js';

const viewer = { userId: 1, role: 'member' as const, isStaff: true };
const deadlines = recordQueryTools.find(tool => tool.name === 'list_record_deadlines')!;
const funnel = recordQueryTools.find(tool => tool.name === 'get_deal_funnel')!;

beforeEach(() => {
  vi.resetAllMocks();
  vi.setSystemTime(new Date('2026-03-08T13:00:00Z'));
});
afterEach(() => { vi.useRealTimers(); });

describe('MCP-выборки записей', () => {
  it('сочетает фильтры и сохраняет формат list_records', async () => {
    const rows = [{ id: 12 }];
    mocks.list.mockResolvedValue(rows);
    expect(await listRecordsTool.handler({ objectTypeKey: 'task' }, viewer)).toBe(rows);
    expect(mocks.list).toHaveBeenCalledWith('task', viewer, { limit: 50 });
    mocks.search.mockResolvedValue({ data: rows });
    expect(await listRecordsTool.handler({ objectTypeKey: 'task', assigneeId: 9, statusKey: 'new', projectId: 7 }, viewer)).toBe(rows);
    expect(mocks.search).toHaveBeenCalledWith(viewer, {
      objectTypeKey: 'task', taskScope: 'all', limit: 50, withTotal: false,
      filter: { logic: 'AND', items: [
        { field: 'statusKey', op: 'eq', value: 'new' }, { field: 'assigneeId', op: 'eq', value: 9 }, { field: 'projectId', op: 'eq', value: 7 },
      ] },
    });
  });

  it('считает окно календарными днями при переводе часов и сохраняет срез клиента', async () => {
    const dueAt = '2026-03-08T08:00:00.000Z';
    const meta = { total: 2, page: 2, limit: 1 };
    mocks.search.mockResolvedValue({ data: [{ id: 12, dueAt, data: { amount: 500 } }], meta });
    const client = { ...viewer, isStaff: false };
    const from = '2026-03-08T05:00:00.000Z';
    const before = '2026-03-09T04:00:00.000Z';
    const result = await deadlines.handler({ mode: 'upcoming', days: 1, page: 2, limit: 1, assigneeId: 3 }, client);
    expect(result).toMatchObject({ from, before, meta, data: [{ id: 12, dueAt, dueAtLocal: '08.03.2026 17:00' }] });
    expect(result).not.toHaveProperty('data.0.data');
    expect(mocks.search).toHaveBeenCalledWith(client, {
      objectTypeKey: undefined, taskScope: 'mine', sort: [{ field: 'dueAt', dir: 'asc' }], page: 2, limit: 1,
      filter: { logic: 'AND', items: [
        { field: 'lifeState', op: 'eq', value: 'open' }, { field: 'deleteRequestedAt', op: 'is_null' },
        { field: 'assigneeId', op: 'eq', value: 3 }, { field: 'dueAt', op: 'gte', value: from }, { field: 'dueAt', op: 'lt', value: before },
      ] },
    });
  });

  it('отклоняет неверный диапазон и параметры до поиска', async () => {
    await expect(listRecordsTool.handler({ objectTypeKey: 'task', dueFrom: '2026-03-09T00:00:00Z', dueBefore: '2026-03-08T00:00:00Z' }, viewer)).rejects.toThrow('dueFrom');
    await expect(listRecordsTool.handler({ objectTypeKey: 'task', dueFrom: '2026-03-09' }, viewer)).rejects.toThrow();
    await expect(deadlines.handler({ mode: 'upcoming', days: 366 }, viewer)).rejects.toThrow();
    await expect(deadlines.handler({ mode: 'overdue', days: 1 }, viewer)).rejects.toThrow('days');
    await expect(deadlines.handler({ mode: 'upcoming', assigneeId: 0 }, viewer)).rejects.toThrow();
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it('делегирует воронку текущему viewer и возвращает только этапы', async () => {
    const byStatus = [{ statusKey: 'new', count: 5, sum: 1200, withAmount: 3 }];
    mocks.funnel.mockResolvedValue({ byStatus, bySource: [] });
    await expect(funnel.handler({}, viewer)).resolves.toEqual({ byStatus });
    expect(mocks.funnel).toHaveBeenCalledWith('deal', viewer);
    mocks.funnel.mockResolvedValue(null);
    await expect(funnel.handler({}, viewer)).rejects.toMatchObject({ status: 404 });
  });
});
