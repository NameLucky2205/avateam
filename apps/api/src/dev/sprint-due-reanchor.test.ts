// Модульные тесты пересчёта сроков спринта (#737) без подключения к PostgreSQL.
import type pg from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  emit: vi.fn(),
}));

vi.mock('../events.js', () => ({ emit: mocks.emit }));

import { reanchorSprintDues } from './sprint-due-reanchor.js';

describe('reanchorSprintDues (#737)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('не выполняет запросы при совпадении часовых поясов', async () => {
    const query = vi.fn();
    const res = await reanchorSprintDues({ query } as unknown as pg.PoolClient, {
      accountId: 1, fromTz: 'Asia/Yakutsk', toTz: 'Asia/Yakutsk', actorId: 7,
    });
    expect(res).toEqual([]);
    expect(query).not.toHaveBeenCalled();
    expect(mocks.emit).not.toHaveBeenCalled();
  });

  it('сначала сверяет boardId из истории срока, а не схлопывает доски по is_primary до проверки истории', async () => {
    const oldDue = new Date('2027-01-31T23:59:00.000Z');
    const newDue = new Date('2027-01-31T14:59:00.000Z');
    const query = vi.fn()
      .mockResolvedValueOnce({
        rows: [{
          recordId: 501,
          boardId: 22,
          boardName: 'QA-TEST B',
          oldDue,
          newDue,
        }],
      })
      .mockResolvedValueOnce({ rows: [] });

    const res = await reanchorSprintDues({ query } as unknown as pg.PoolClient, {
      accountId: 1, fromTz: 'Etc/UTC', toTz: 'Asia/Yakutsk', actorId: 7,
    });

    const sql = String(query.mock.calls[0]![0]);
    const params = query.mock.calls[0]![1];
    expect(params).toEqual([1, 'Etc/UTC', 'Asia/Yakutsk']);
    // Запрос не обрезает доски через DISTINCT ON (r.id) до чтения истории срока.
    expect(sql).not.toContain('SELECT DISTINCT ON (r.id)');
    expect(sql).toContain('candidate_records AS');
    expect(sql).toContain('last_due AS');
    expect(sql).toContain('JOIN record_locations l ON l.record_id = ld.record_id AND l.board_id = ld.board_id');
    expect(sql).toContain("last.ch->>'boardId' ~ '^[0-9]+$'");

    expect(res).toEqual([{
      recordId: 501,
      boardId: 22,
      oldDue: '2027-01-31T23:59:00.000Z',
      newDue: '2027-01-31T14:59:00.000Z',
    }]);

    // Записывает в ленту изменение срока с исходным boardId дополнительной доски и эмитит событие.
    expect(query.mock.calls[1]![0]).toContain('INSERT INTO record_actions');
    const payload = JSON.parse(String(query.mock.calls[1]![1][2]));
    expect(payload.changes[0]).toMatchObject({
      key: 'dueAt',
      source: 'sprint',
      boardId: 22,
      old: '2027-01-31T23:59:00.000Z',
      new: '2027-01-31T14:59:00.000Z',
    });
    expect(mocks.emit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        accountId: 1,
        aggregateType: 'record',
        aggregateId: 501,
        type: 'record.updated',
        payload: { changed: ['dueAt'] },
        actorId: 7,
      }),
    );
  });
});
