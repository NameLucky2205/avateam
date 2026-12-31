import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  tx: vi.fn(),
  accountId: vi.fn(),
  viewerOfActor: vi.fn(),
  isRecordAuditor: vi.fn(),
  assertMayChangeTask: vi.fn(),
  assertMayHandleTicket: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.poolQuery },
  tx: mocks.tx,
}));

vi.mock('../events.js', () => ({ emit: vi.fn() }));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../records/assignees.js', () => ({ isRecordAuditor: mocks.isRecordAuditor }));
vi.mock('../records/rights.js', () => ({
  viewerOfActor: mocks.viewerOfActor,
  assertMayChangeTask: mocks.assertMayChangeTask,
}));
vi.mock('../helpdesk/rights.js', () => ({
  assertMayHandleTicket: mocks.assertMayHandleTicket,
}));

import { addEntry, updateEntry, deleteEntry, getSummariesForRecord } from './model.js';

describe('data-tags/model (#504): defense-in-depth RBAC в addEntry/updateEntry/deleteEntry', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.viewerOfActor.mockResolvedValue({ userId: 10, role: 'member', isStaff: true });
    mocks.isRecordAuditor.mockResolvedValue(false);
    mocks.assertMayChangeTask.mockResolvedValue(undefined);
    mocks.assertMayHandleTicket.mockResolvedValue(undefined);
  });

  it('отклоняет наблюдателя-аудитора с 403 до открытия транзакции', async () => {
    mocks.isRecordAuditor.mockResolvedValue(true);
    await expect(addEntry(55, 2, {}, 10)).rejects.toMatchObject({ status: 403 });
    await expect(updateEntry(55, 1, {}, 10)).rejects.toMatchObject({ status: 403 });
    await expect(deleteEntry(55, 1, 10)).rejects.toMatchObject({ status: 403 });
    expect(mocks.tx).not.toHaveBeenCalled();
  });

  it('отклоняет внешнего клиента (isStaff: false) с 403 до открытия транзакции', async () => {
    mocks.viewerOfActor.mockResolvedValue({ userId: 99, role: 'member', isStaff: false });
    await expect(addEntry(55, 2, {}, 99)).rejects.toMatchObject({ status: 403 });
    expect(mocks.tx).not.toHaveBeenCalled();
  });

  it('пробрасывает 403 из assertMayChangeTask и assertMayHandleTicket', async () => {
    mocks.assertMayChangeTask.mockRejectedValueOnce(Object.assign(new Error('denied task'), { status: 403 }));
    await expect(addEntry(55, 2, {}, 10)).rejects.toMatchObject({ status: 403 });

    mocks.assertMayHandleTicket.mockRejectedValueOnce(Object.assign(new Error('denied ticket'), { status: 403 }));
    await expect(updateEntry(55, 1, {}, 10)).rejects.toMatchObject({ status: 403 });
    expect(mocks.tx).not.toHaveBeenCalled();
  });

  it('getSummariesForRecord использует переданный db вместо pool (H4)', async () => {
    const customDb = {
      query: vi.fn().mockResolvedValueOnce({ rows: [{ tag_key: 'smeta', summary: { total: 150 } }] }),
    };
    const res = await getSummariesForRecord(77, customDb as never);
    expect(res).toEqual({ smeta: { total: 150 } });
    expect(customDb.query).toHaveBeenCalledTimes(1);
    expect(mocks.poolQuery).not.toHaveBeenCalled();
  });
});

describe('data-tags/model (#741): валидация подполей date и datetime', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.viewerOfActor.mockResolvedValue({ userId: 10, role: 'member', isStaff: true });
    mocks.isRecordAuditor.mockResolvedValue(false);
    mocks.assertMayChangeTask.mockResolvedValue(undefined);
    mocks.assertMayHandleTicket.mockResolvedValue(undefined);
  });

  function mockTxWithTagFields(fields: Array<{ key: string; label?: string; type: string; required?: boolean }>) {
    mocks.tx.mockImplementation(async (fn: (c: { query: ReturnType<typeof vi.fn> }) => Promise<unknown>) => {
      const c = {
        query: vi.fn(async (sql: string) => {
          if (sql.includes('FROM records')) return { rowCount: 1, rows: [{}] };
          if (sql.includes('FROM data_tags WHERE id=$1')) return { rowCount: 1, rows: [{ id: 2, name: 'QA', fields }] };
          if (sql.includes('FROM data_tag_entries WHERE id=$1')) {
            return { rowCount: 1, rows: [{ id: 1, dataTagId: 2, recordId: 55, values: {} }] };
          }
          if (sql.includes('INSERT INTO record_actions')) return { rowCount: 1, rows: [{ id: 100 }] };
          if (sql.includes('INSERT INTO data_tag_entries') || sql.includes('UPDATE data_tag_entries')) {
            return {
              rowCount: 1,
              rows: [{ id: 1, dataTagId: 2, recordId: 55, actionId: 100, values: {}, createdBy: 10, createdAt: '', updatedAt: '' }],
            };
          }
          return { rowCount: 0, rows: [] };
        }),
      };
      return fn(c);
    });
  }

  it('принимает ISO datetime с поясом, UTC и локальный datetime-local, отклоняет мусор и не-строки', async () => {
    mockTxWithTagFields([
      { key: 'day', label: 'Дата', type: 'date' },
      { key: 'when', label: 'Дата и время', type: 'datetime' },
    ]);

    await expect(addEntry(55, 2, { day: '2026-12-27', when: '2026-12-27T14:30:00+09:00' }, 10)).resolves.toBeDefined();
    await expect(updateEntry(55, 1, { day: '2026-12-28', when: '2026-12-28T05:30:00.000Z' }, 10)).resolves.toBeDefined();
    await expect(updateEntry(55, 1, { when: '2026-12-28T14:30' }, 10)).resolves.toBeDefined();

    await expect(addEntry(55, 2, { when: 'не дата' }, 10)).rejects.toMatchObject({ status: 400 });
    await expect(addEntry(55, 2, { when: 12 }, 10)).rejects.toMatchObject({ status: 400 });
    await expect(updateEntry(55, 1, { day: 20261227 }, 10)).rejects.toMatchObject({ status: 400 });

    // Несуществующие календарные даты (rollover) и пустые пробелы должны отклоняться с 400.
    await expect(addEntry(55, 2, { day: '2026-02-31' }, 10)).rejects.toMatchObject({ status: 400 });
    await expect(addEntry(55, 2, { day: '2026-02-29' }, 10)).rejects.toMatchObject({ status: 400 });
    await expect(addEntry(55, 2, { day: 'Feb 31 2026' }, 10)).rejects.toMatchObject({ status: 400 });
    await expect(addEntry(55, 2, { when: '2026-02-31T10:00:00Z' }, 10)).rejects.toMatchObject({ status: 400 });
    await expect(addEntry(55, 2, { day: '   ' }, 10)).rejects.toMatchObject({ status: 400 });
    await expect(addEntry(55, 2, { day: '2024-02-29' }, 10)).resolves.toBeDefined();
  });
});
