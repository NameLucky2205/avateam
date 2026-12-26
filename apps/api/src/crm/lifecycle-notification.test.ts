import { afterEach, describe, expect, it, vi } from 'vitest';
const { query, bypass, notify, clientQuery } = vi.hoisted(() => ({ query: vi.fn(), bypass: vi.fn(), notify: vi.fn(), clientQuery: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query }, bypassQuery: bypass, runWithAccount: (_id: number, fn: () => unknown) => fn(), tx: (fn: (db: unknown) => unknown) => fn({ query: clientQuery }) }));
vi.mock('../metamodel.js', () => ({ accountTimezone: async () => 'UTC' }));
vi.mock('../records.js', () => ({ setStatusInTransaction: vi.fn() }));
vi.mock('../notifications.js', () => ({ notifyMany: notify }));
import { setStatusInTransaction } from '../records.js';
import { tickCrmLifecycle } from './lifecycle.js';
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });
describe('гонки и повторы жизненного цикла', () => {
  const contract = { id: 11, data: { auto_lifecycle: true, end: '2099-12-01' }, status_id: 4, revision: 'v1',
    start_at: '2021-01-01', due_at: null, status_key: 'signed', type_key: 'contract' };
  it('ждёт исправления разных сроков, затем возобновляет контроль и напоминания', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-29T10:00:00Z'));
    const fixed = { ...contract, data: { auto_lifecycle: true, end: '2026-11-01' }, due_at: '2026-11-01T10:00:00Z', author_id: 7 };
    bypass.mockResolvedValue({ rows: [{ id: 2 }] });
    query.mockResolvedValueOnce({ rows: [{ ...fixed, due_at: '2026-11-02T10:00:00Z' }] })
      .mockResolvedValueOnce({ rows: [fixed] });
    clientQuery.mockImplementation(async (sql: string) => sql.includes('FROM records')
      ? { rows: [fixed] } : sql.includes('FROM record_assignees') ? { rows: [] }
      : { rows: [{ record_id: 11 }], rowCount: 1 });
    await tickCrmLifecycle();
    expect(clientQuery).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(setStatusInTransaction).not.toHaveBeenCalled();
    await tickCrmLifecycle();
    expect(setStatusInTransaction).toHaveBeenCalledWith(expect.anything(), 11, 'active', null, { system: true });
    expect(notify).toHaveBeenCalledOnce();
  });
  it.each([{ start_at: '2099-01-01' }, { revision: 'v2' }, { status_id: 5 }])('откладывает смену статуса, если под блокировкой изменились %j', async patch => {
    bypass.mockResolvedValue({ rows: [{ id: 2 }] }); query.mockResolvedValue({ rows: [contract] });
    clientQuery.mockResolvedValue({ rows: [{ ...contract, ...patch }] });
    await tickCrmLifecycle();
    expect(clientQuery).toHaveBeenCalledOnce();
    expect(setStatusInTransaction).not.toHaveBeenCalled();
  });
  it('проверяет следующую карточку после сбоя, а при новом обходе повторяет первую', async () => {
    bypass.mockResolvedValue({ rows: [{ id: 2 }] });
    query.mockResolvedValueOnce({ rows: [contract, { ...contract, id: 12 }] }).mockResolvedValueOnce({ rows: [contract] });
    clientQuery.mockResolvedValue({ rows: [contract] });
    vi.mocked(setStatusInTransaction).mockRejectedValueOnce(new Error('откат'));
    await tickCrmLifecycle();
    expect(vi.mocked(setStatusInTransaction).mock.calls.map(call => call[1])).toEqual([11, 12]);
    await tickCrmLifecycle();
    expect(vi.mocked(setStatusInTransaction).mock.calls.map(call => call[1])).toEqual([11, 12, 11]);
  });
});

describe('содержимое напоминания о продлении договора', () => {
  it('не переносит скрытое поле окончания или вычисляемое число дней в общий текст', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-29T10:00:00Z'));
    const contract = { id: 11, title: 'Секретное название', data: { auto_lifecycle: true, end: '2026-11-01' },
      due_at: null, start_at: null, status_since: '2026-01-01T00:00:00Z', author_id: 7, assignees: [8], status_key: 'active', type_key: 'contract' };
    bypass.mockResolvedValue({ rows: [{ id: 2 }] }); query.mockResolvedValue({ rows: [contract] });
    clientQuery.mockImplementation(async (sql: string) => sql.includes('FROM records')
      ? { rows: [contract] } : sql.includes('FROM record_assignees') ? { rows: [{ user_id: 9 }] }
      : { rows: [{ record_id: 11 }], rowCount: 1 });
    await tickCrmLifecycle();
    expect(notify).toHaveBeenCalledWith(2, [9, 7], 'contract_renewal', 'Проверьте, требуется ли продление договора.', 11, expect.anything());
    const text = notify.mock.calls[0]?.[3];
    expect(text).not.toContain('2026-11-01'); expect(text).not.toContain('3 дн'); expect(text).not.toContain(contract.title);
  });
});
