import { beforeEach, describe, expect, it, vi } from 'vitest';
const { query, transactionQuery, tx, changeStatus } = vi.hoisted(() => ({
  query: vi.fn(), transactionQuery: vi.fn(), tx: vi.fn(), changeStatus: vi.fn(),
}));
vi.mock('../db.js', () => ({ pool: { query }, tx }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1, accountTimezone: async () => 'UTC' }));
vi.mock('../records.js', () => ({ recordReadScopeSql: vi.fn(), setStatusInTransaction: changeStatus }));
import { moveRecord } from './boards.js';
const client = { query: transactionQuery };
function row(rows: unknown[]) { return { rows, rowCount: rows.length }; }

beforeEach(() => {
  vi.resetAllMocks();
  query.mockResolvedValueOnce(row([{ boardId: 2, statusKey: 'in_progress' }]))
    .mockResolvedValueOnce(row([{ closedAt: null }]));
  transactionQuery.mockResolvedValue(row([]));
  tx.mockImplementation(async (run) => run(client));
});
describe('перенос между досками', () => {
  it('переносит главное размещение и меняет статус в той же транзакции', async () => {
    transactionQuery.mockResolvedValueOnce(row([{ id: 9 }]))
      .mockResolvedValueOnce(row([]))
      .mockResolvedValueOnce(row([{ removed: 1, wasPrimary: true }]))
      .mockResolvedValueOnce(row([{ isPrimary: false }]));
    await expect(moveRecord(9, 20, 81, undefined, 1)).resolves.toEqual({ statusChanged: true });
    // Снятие с исходной доски — общим detachFromBoard: аккаунт, доска, запись, проект доски-получателя.
    expect(transactionQuery).toHaveBeenCalledWith(expect.stringContaining('DELETE FROM record_locations'), [1, 1, 9, null]);
    expect(transactionQuery).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO record_locations'), [1, 9, 2, 20, 0, true]);
    expect(changeStatus).toHaveBeenCalledWith(client, 9, 'in_progress', 81);
  });
  it('запрет смены статуса прерывает транзакцию переноса', async () => {
    transactionQuery.mockResolvedValueOnce(row([{ id: 9 }]))
      .mockResolvedValueOnce(row([]))
      .mockResolvedValueOnce(row([{ removed: 1, wasPrimary: true }]))
      .mockResolvedValueOnce(row([]));
    changeStatus.mockRejectedValueOnce(new Error('Переход недоступен'));
    await expect(moveRecord(9, 20, 81, undefined, 1)).rejects.toThrow('Переход недоступен');
    expect(changeStatus).toHaveBeenCalledWith(client, 9, 'in_progress', 81);
  });
  it('устаревшее исходное размещение даёт конфликт до добавления нового', async () => {
    transactionQuery.mockResolvedValueOnce(row([{ id: 9 }])).mockResolvedValueOnce(row([])).mockResolvedValueOnce(row([]));
    await expect(moveRecord(9, 20, 81, undefined, 1)).rejects.toMatchObject({ status: 409 });
    expect(transactionQuery.mock.calls.some(([sql]) => sql.includes('INSERT'))).toBe(false);
  });
  it('размещение через MCP без исходной доски сохраняет прежнее главное место', async () => {
    transactionQuery.mockResolvedValueOnce(row([{ id: 9 }]))
      .mockResolvedValueOnce(row([])).mockResolvedValueOnce(row([{ exists: 1 }]));
    await expect(moveRecord(9, 20, 81)).resolves.toEqual({ statusChanged: false });
    expect(transactionQuery.mock.calls.some(([sql]) => sql.includes('DELETE'))).toBe(false);
    expect(changeStatus).not.toHaveBeenCalled();
  });
});
