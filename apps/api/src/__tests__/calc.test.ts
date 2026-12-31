import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ObjectType } from '../metamodel.js';

const mocks = vi.hoisted(() => ({
  txQuery: vi.fn(),
  accountTimezone: vi.fn<() => Promise<string>>(),
  getObjectTypeByKey: vi.fn<(key: string) => Promise<ObjectType | null>>(),
  getSummariesForRecord: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: vi.fn() },
  tx: async <T>(fn: (c: { query: typeof mocks.txQuery }) => Promise<T>) =>
    fn({ query: mocks.txQuery }),
}));

vi.mock('../metamodel.js', () => ({
  accountTimezone: () => mocks.accountTimezone(),
  getObjectTypeByKey: (key: string) => mocks.getObjectTypeByKey(key),
}));

vi.mock('../data-tags/model.js', () => ({
  getSummariesForRecord: (id: number, db?: unknown) => mocks.getSummariesForRecord(id, db),
}));

import { computeCalcForRecord, recomputeRecordCalc } from '../calc.js';

const dealWithDates: ObjectType = {
  id: 1,
  key: 'deal',
  name: 'Сделка',
  base: 'task',
  status_set_id: null,
  statuses: [],
  fields: [
    { id: 1, key: 'due', name: 'Срок', type: 'date', options: {}, set_name: '', position: 0 },
    { id: 2, key: 'today', name: 'Сегодня', type: 'calc', options: { formula: 'TODAY()', output: 'date' }, set_name: '', position: 1 },
    { id: 3, key: 'overdue', name: 'Просрочка', type: 'calc', options: { formula: 'DAYS_BETWEEN(due, TODAY())', output: 'number' }, set_name: '', position: 2 },
    { id: 4, key: 'next', name: 'Через 3 дня', type: 'calc', options: { formula: 'ADD_DAYS(TODAY(), 3)', output: 'date' }, set_name: '', position: 3 },
  ],
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  mocks.getSummariesForRecord.mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
});

describe('#728 — calc.ts использует часовой пояс организации для TODAY()', () => {
  it('computeCalcForRecord в 01:00 по Якутску (16:00 UTC) считает сегодняшней датой 2026-12-27', async () => {
    vi.setSystemTime(new Date('2026-12-26T16:00:00.000Z'));
    mocks.accountTimezone.mockResolvedValue('Asia/Yakutsk');

    const result = await computeCalcForRecord(dealWithDates, { due: '2026-12-26' }, null);

    expect(mocks.accountTimezone).toHaveBeenCalledOnce();
    expect(result).toEqual({
      today: '2026-12-27',
      overdue: 1,
      next: '2026-12-30',
    });
  });

  it('computeCalcForRecord в западном поясе вечером не забегает на завтрашний UTC-день', async () => {
    vi.setSystemTime(new Date('2026-12-27T02:00:00.000Z')); // 18:00 26.12 в Лос-Анджелесе
    mocks.accountTimezone.mockResolvedValue('America/Los_Angeles');

    const result = await computeCalcForRecord(dealWithDates, { due: '2026-12-26' }, null);

    expect(result).toEqual({
      today: '2026-12-26',
      overdue: 0,
      next: '2026-12-29',
    });
  });

  it('recomputeRecordCalc пересчитывает и сохраняет TODAY() по часовому поясу организации', async () => {
    vi.setSystemTime(new Date('2026-12-26T16:00:00.000Z'));
    mocks.accountTimezone.mockResolvedValue('Asia/Yakutsk');
    mocks.getObjectTypeByKey.mockResolvedValue(dealWithDates);
    mocks.txQuery
      .mockResolvedValueOnce({
        rows: [{ data: { due: '2026-12-26', today: '2026-12-26', overdue: 0, next: '2026-12-29' }, objectTypeKey: 'deal' }],
      })
      .mockResolvedValueOnce({ rows: [] });

    await recomputeRecordCalc(42);

    expect(mocks.txQuery).toHaveBeenCalledTimes(2);
    const updateCall = mocks.txQuery.mock.calls[1]!;
    expect(String(updateCall[0])).toContain('UPDATE records SET data=$1');
    const saved = JSON.parse(String((updateCall[1] as unknown[])[0])) as Record<string, unknown>;
    expect(saved).toEqual({
      due: '2026-12-26',
      today: '2026-12-27',
      overdue: 1,
      next: '2026-12-30',
    });
  });

  it('computeCalcForRecord и recomputeRecordCalc передают клиент транзакции db в getSummariesForRecord и не вызывают accountTimezone внутри tx (H4)', async () => {
    const otWithDataTag: ObjectType = {
      ...dealWithDates,
      fields: [
        { id: 1, key: 'sum', name: 'Сумма', type: 'calc', options: { formula: 'dataTag.smeta.total', output: 'number' }, set_name: '', position: 1 },
      ],
    };
    const fakeClient = { query: vi.fn() };
    mocks.getSummariesForRecord.mockResolvedValue({ smeta: { total: 420 } });

    const out = await computeCalcForRecord(otWithDataTag, {}, 99, {
      db: fakeClient as never,
      timeZone: 'Europe/Moscow',
      now: new Date('2026-12-26T10:00:00.000Z'),
    });
    expect(out).toEqual({ sum: 420 });
    expect(mocks.getSummariesForRecord).toHaveBeenCalledWith(99, fakeClient);
    expect(mocks.accountTimezone).not.toHaveBeenCalled();

    // Предзагруженные агрегаты обходят getSummariesForRecord.
    mocks.getSummariesForRecord.mockClear();
    const preloaded = await computeCalcForRecord(otWithDataTag, {}, 99, {
      dataTagSummaries: { smeta: { total: 777 } },
      timeZone: 'UTC',
    });
    expect(preloaded).toEqual({ sum: 777 });
    expect(mocks.getSummariesForRecord).not.toHaveBeenCalled();

    // recomputeRecordCalc вызывает accountTimezone ДО tx() и пробрасывает клиент c в getSummariesForRecord.
    const order: string[] = [];
    mocks.accountTimezone.mockImplementation(async () => { order.push('tz'); return 'UTC'; });
    mocks.getObjectTypeByKey.mockResolvedValue(otWithDataTag);
    mocks.txQuery
      .mockImplementationOnce(async () => { order.push('tx-select'); return { rows: [{ data: {}, objectTypeKey: 'deal' }] }; })
      .mockImplementationOnce(async () => { order.push('tx-update'); return { rows: [] }; });
    mocks.getSummariesForRecord.mockImplementation(async () => { order.push('summaries'); return { smeta: { total: 500 } }; });

    await recomputeRecordCalc(99);
    expect(order).toEqual(['tz', 'tx-select', 'summaries', 'tx-update']);
    expect(mocks.getSummariesForRecord).toHaveBeenCalledWith(99, expect.objectContaining({ query: mocks.txQuery }));
  });
});
