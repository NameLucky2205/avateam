import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  bypassQuery: vi.fn(),
  connect: vi.fn(),
  dropUnreferenced: vi.fn(async () => 2),
}));

vi.mock('./db.js', () => ({
  pool: { connect: mocks.connect, query: vi.fn() },
  bypassQuery: mocks.bypassQuery,
  bypassConnect: vi.fn(),
  runWithAccount: async (_acc: number, fn: () => Promise<unknown>) => fn(),
}));
vi.mock('./files/gc.js', () => ({ dropUnreferenced: mocks.dropUnreferenced }));

const { sweepDeletedRecords } = await import('./worker.js');

describe('уборка файлов записей разговоров при физическом удалении из Корзины (#299)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('собирает storage_key записей разговоров до DELETE FROM records и вызывает dropUnreferenced после COMMIT', async () => {
    const order: string[] = [];
    mocks.bypassQuery.mockResolvedValueOnce({ rows: [{ id: 55, account_id: 2 }] });
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql === 'BEGIN') { order.push('BEGIN'); return { rows: [] }; }
        if (sql.includes('FOR UPDATE')) return { rows: [{ id: 55 }] };
        if (sql.includes('FROM phone_call_recordings p')) {
          order.push('SELECT_RECORDINGS');
          return { rows: [{ storageKey: 'aa/bb/call-1' }, { storageKey: 'cc/dd/call-2' }] };
        }
        if (sql.startsWith('DELETE FROM records')) {
          order.push('DELETE_RECORD');
          return { rows: [], rowCount: 1 };
        }
        if (sql === 'COMMIT') { order.push('COMMIT'); return { rows: [] }; }
        return { rows: [], rowCount: 0 };
      }),
      release: vi.fn(),
    };
    mocks.connect.mockResolvedValueOnce(client);
    mocks.dropUnreferenced.mockImplementationOnce(async () => {
      order.push('DROP_UNREFERENCED');
      return 2;
    });

    await sweepDeletedRecords();

    expect(mocks.dropUnreferenced).toHaveBeenCalledWith(['aa/bb/call-1', 'cc/dd/call-2']);
    expect(order).toEqual(['BEGIN', 'SELECT_RECORDINGS', 'DELETE_RECORD', 'COMMIT', 'DROP_UNREFERENCED']);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it('не вызывает dropUnreferenced, если запись уже восстановлена до удаления', async () => {
    mocks.bypassQuery.mockResolvedValueOnce({ rows: [{ id: 55, account_id: 2 }] });
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FOR UPDATE')) return { rows: [] };
        return { rows: [], rowCount: 0 };
      }),
      release: vi.fn(),
    };
    mocks.connect.mockResolvedValueOnce(client);

    await sweepDeletedRecords();

    expect(mocks.dropUnreferenced).not.toHaveBeenCalled();
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});
