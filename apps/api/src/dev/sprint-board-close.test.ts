// Модульный тест закрытия доски-спринта (#473): возврат задачи в очередь передаёт skipReturnReason: true.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  setStatusInTransaction: vi.fn(),
  assertMayDrop: vi.fn(),
  changeableIds: vi.fn(),
  dropFromSprint: vi.fn(),
  returnToQueue: vi.fn(),
}));

vi.mock('../records.js', () => ({
  setStatusInTransaction: mocks.setStatusInTransaction,
}));
vi.mock('./sprint-close.js', async (orig) => ({
  ...await orig<typeof import('./sprint-close.js')>(),
  assertMayDrop: mocks.assertMayDrop,
  changeableIds: mocks.changeableIds,
  dropFromSprint: mocks.dropFromSprint,
  returnToQueue: mocks.returnToQueue,
}));

import { prepareBoardClose } from './sprint-board-close.js';

const viewer: Viewer = { userId: 15, role: 'member', isStaff: true };

describe('dev/sprint-board-close (#473)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.assertMayDrop.mockResolvedValue(undefined);
    mocks.changeableIds.mockResolvedValue(new Set([501]));
    mocks.dropFromSprint.mockResolvedValue(undefined);
    mocks.returnToQueue.mockResolvedValue(undefined);
    mocks.setStatusInTransaction.mockResolvedValue(undefined);
  });

  it('передаёт skipReturnReason: true при возврате задачи с проверки в колонку бэклога рабочей доски', async () => {
    const cQuery = vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: '501' }], rowCount: 1 }) // SELECT records FOR UPDATE
      .mockResolvedValueOnce({ rows: [{ id: '10' }], rowCount: 1 }) // SELECT boards FOR UPDATE
      .mockResolvedValueOnce({
        rows: [{ recordId: '501', boardId: '20', columnId: '201', statusKey: 'new', rank: -1 }],
        rowCount: 1,
      }) // toProjectQueue lookup
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }) // UPDATE record_locations is_primary = false
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }) // INSERT record_locations
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }); // INSERT record_actions

    const prepared = await prepareBoardClose(
      { id: 10, name: 'Спринт 12', projectId: 7 },
      1,
      [501],
      [{ recordId: 501, to: 'backlog' }],
      false,
      viewer,
    );

    await prepared.apply({ query: cQuery } as unknown as pg.PoolClient);

    expect(mocks.setStatusInTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.setStatusInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      501,
      'new',
      viewer.userId,
      expect.objectContaining({
        role: viewer.role,
        comment: 'Возвращено в бэклог при закрытии спринта «Спринт 12»',
        skipReturnReason: true,
      }),
    );
  });

  it('не меняет статус задач, недоступных для правки закрывающему', async () => {
    mocks.changeableIds.mockResolvedValue(new Set());
    const cQuery = vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: '501' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: '10' }], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{ recordId: '501', boardId: '20', columnId: '201', statusKey: 'new', rank: -1 }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    const prepared = await prepareBoardClose(
      { id: 10, name: 'Спринт 12', projectId: 7 },
      1,
      [501],
      [{ recordId: 501, to: 'backlog' }],
      false,
      viewer,
    );

    await prepared.apply({ query: cQuery } as unknown as pg.PoolClient);

    expect(mocks.setStatusInTransaction).not.toHaveBeenCalled();
  });
});
