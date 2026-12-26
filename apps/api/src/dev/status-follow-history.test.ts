import { describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import { followStatusOnBoards } from './status-follow.js';
import { buildCumulativeFlow, type FlowEvent } from './cumulative-flow-rules.js';
describe('автоперенос по статусу оставляет историю для CFD', () => {
  it('записывает движение и автора в той же транзакции, прошлый день меняет этап диаграммы', async () => {
    const history: FlowEvent[] = [{ recordId: 10, at: '2026-10-01T09:00:00Z', stage: 'backlog' }];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('UPDATE record_locations')) return { rowCount: 1, rows: [{ recordId: 10, boardId: 3, columnId: 2, fromColumnId: 1 }] };
      if (sql.includes('INSERT INTO record_actions')) {
        const payload = JSON.parse(String(params[2]));
        expect(params[1]).toBe(7);
        expect(payload).toMatchObject({ kind: 'column_move', source: 'status_follow', boardId: 3, columnId: 2, fromColumnId: 1 });
        history.push({ recordId: Number(params[0]), at: '2026-10-02T12:00:00Z', stage: 'active' });
      }
      return { rows: [], rowCount: 1 };
    });
    expect(await followStatusOnBoards({ query } as unknown as pg.PoolClient, 10, 'in_progress', 7)).toBe(1);
    const points = buildCumulativeFlow(history, [{ recordId: 10, stage: 'active', addedAt: '2026-10-01T09:00:00Z' }],
      ['2026-10-01', '2026-10-02', '2026-10-03'], 'UTC', new Date('2026-10-03T12:00:00Z'));
    expect(points[0]!.counts.backlog).toBe(1);
    expect(points[1]!.counts.active).toBe(1);
  });
  it('когда ничего не перенесено, не добавляет ложное событие', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    expect(await followStatusOnBoards({ query }, 10, 'done', 7)).toBe(0);
    expect(query).toHaveBeenCalledTimes(1);
  });
});
