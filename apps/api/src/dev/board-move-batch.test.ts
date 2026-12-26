import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  txQuery: vi.fn(),
  tx: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.poolQuery },
  tx: mocks.tx,
}));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../records.js', () => ({ recordReadScopeSql: () => '' }));
vi.mock('./project-access.js', () => ({
  hiddenProjectRecordIds: async () => [],
  notHiddenSql: () => 'TRUE',
}));

import { enableMoveOnStatusBatch } from './board-move-batch.js';

const ADMIN: Viewer = { userId: 1, role: 'admin', isStaff: true };
const MEMBER: Viewer = { userId: 2, role: 'member', isStaff: true };

const COLS = [
  { id: 10, name: 'Бэклог', statusKey: 'new', stage: 'backlog', position: 0 },
  { id: 11, name: 'В работе', statusKey: 'in_progress', stage: 'active', position: 1 },
  { id: 12, name: 'Готово', statusKey: 'done', stage: 'done', position: 2 },
];

beforeEach(() => {
  vi.resetAllMocks();
  mocks.tx.mockImplementation(async (run: (db: { query: typeof mocks.txQuery }) => Promise<unknown>) =>
    run({ query: mocks.txQuery }),
  );
});

describe('enableMoveOnStatusBatch — unit (GitLab #336)', () => {
  it('отказывает 403 обычному участнику (member)', async () => {
    await expect(enableMoveOnStatusBatch(MEMBER, { dryRun: true })).rejects.toMatchObject({ status: 403 });
    expect(mocks.poolQuery).not.toHaveBeenCalled();
  });

  it('пустой boardIds возвращает пустой отчёт без запросов', async () => {
    const res = await enableMoveOnStatusBatch(ADMIN, { boardIds: [], dryRun: true });
    expect(res).toEqual({ boards: [], totalBoards: 0, totalMoves: 0, dryRun: true });
    expect(mocks.poolQuery).not.toHaveBeenCalled();
  });

  it('dryRun=true строит отчёт расхождений без UPDATE/INSERT и пропускает статусы без существующей колонки', async () => {
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ id: 5, name: 'Спринт 1' }] })
      .mockResolvedValueOnce({ rows: COLS })
      .mockResolvedValueOnce({
        rows: [
          { id: 101, title: 'Закрытая в бэклоге', columnId: 10, typeKey: 'task', statusKey: 'done', statusName: 'Выполнена', active: false },
          { id: 102, title: 'Уже на месте', columnId: 11, typeKey: 'task', statusKey: 'in_progress', statusName: 'В работе', active: true },
          { id: 103, title: 'Статус без колонки', columnId: 10, typeKey: 'task', statusKey: 'waiting_client', statusName: 'Ждём клиента', active: true },
        ],
      });

    const report = await enableMoveOnStatusBatch(ADMIN, { dryRun: true });
    expect(report).toEqual({
      dryRun: true,
      totalBoards: 1,
      totalMoves: 1,
      boards: [
        {
          boardId: 5,
          boardName: 'Спринт 1',
          moves: [
            {
              recordId: 101,
              title: 'Закрытая в бэклоге',
              statusKey: 'done',
              fromColumnId: 10,
              fromColumnName: 'Бэклог',
              toColumnId: 12,
              toColumnName: 'Готово',
            },
          ],
        },
      ],
    });
    expect(mocks.tx).not.toHaveBeenCalled();
  });

  it('dryRun=false включает move_on_status, двигает карточку и пишет журнал и запись ленты в транзакции', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: 5, name: 'Спринт 1' }] })
      .mockResolvedValueOnce({ rows: COLS })
      .mockResolvedValueOnce({
        rows: [
          { id: 101, title: 'Закрытая в бэклоге', columnId: 10, typeKey: 'task', statusKey: 'done', statusName: 'Выполнена', active: false },
        ],
      })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // UPDATE boards
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // UPDATE record_locations
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // INSERT board_status_reconciliations
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // INSERT record_actions

    const report = await enableMoveOnStatusBatch(ADMIN, { boardIds: [5], dryRun: false });
    expect(report.dryRun).toBe(false);
    expect(report.totalBoards).toBe(1);
    expect(report.totalMoves).toBe(1);
    expect(report.boards[0]?.moves[0]).toMatchObject({
      recordId: 101,
      fromColumnId: 10,
      toColumnId: 12,
    });
    const sqls = mocks.txQuery.mock.calls.map(([sql]) => String(sql));
    expect(sqls.some((s) => s.includes('UPDATE boards SET move_on_status = TRUE'))).toBe(true);
    expect(sqls.some((s) => s.includes('UPDATE record_locations'))).toBe(true);
    expect(sqls.some((s) => s.includes('INSERT INTO board_status_reconciliations'))).toBe(true);
    expect(sqls.some((s) => s.includes('INSERT INTO record_actions'))).toBe(true);
  });
});
