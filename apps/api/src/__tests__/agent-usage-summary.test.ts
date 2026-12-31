// Проверка полной агрегации расхода токенов при >200 заходах агентов (#733).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));

import { usageOf } from '../agent-usage.js';

describe('agent-usage: usageOf (#733)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(42);
  });

  it('считает totalIn/totalOut/totalCached, totalEntries и byAgent по всем строкам, а LIMIT 200 ограничивает только entries', async () => {
    const recentRows = Array.from({ length: 200 }, (_, i) => ({
      id: String(201 - i),
      agent_id: '10',
      agent_name: 'Claude Dev',
      agent_login: 'claude-dev',
      tokens_in: '100',
      tokens_out: '10',
      tokens_cached: '1000',
      model: 'claude-sonnet',
      note: `run ${201 - i}`,
      created_at: new Date(Date.UTC(2026, 11, 30, 12, 0, 200 - i)).toISOString(),
    }));

    // Полная SQL-агрегация включает 201-й более ранний заход другого агента (#20),
    // не попавший в LIMIT 200.
    const aggRows = [
      {
        agent_id: '10',
        agent_name: 'Claude Dev',
        agent_login: 'claude-dev',
        runs_count: 200,
        tokens_in: '20000',
        tokens_out: '2000',
        tokens_cached: '200000',
      },
      {
        agent_id: '20',
        agent_name: 'Early Reviewer',
        agent_login: 'early-reviewer',
        runs_count: 1,
        tokens_in: '100',
        tokens_out: '10',
        tokens_cached: '1000',
      },
    ];

    mocks.query
      .mockResolvedValueOnce({ rows: recentRows })
      .mockResolvedValueOnce({ rows: aggRows });

    const summary = await usageOf(700);

    expect(mocks.query).toHaveBeenCalledTimes(2);
    expect(mocks.query.mock.calls[0]![0]).toContain('LIMIT 200');
    expect(mocks.query.mock.calls[0]![1]).toEqual([700, 42]);
    expect(mocks.query.mock.calls[1]![0]).toContain('GROUP BY');
    expect(mocks.query.mock.calls[1]![0]).not.toContain('LIMIT 200');
    expect(mocks.query.mock.calls[1]![1]).toEqual([700, 42]);

    expect(summary.entries).toHaveLength(200);
    expect(summary.totalEntries).toBe(201);
    expect(summary.totalIn).toBe(20_100);
    expect(summary.totalOut).toBe(2_010);
    expect(summary.totalCached).toBe(201_000);
    expect(summary.byAgent).toEqual([
      {
        agentId: 10,
        name: 'Claude Dev',
        login: 'claude-dev',
        tokensIn: 20_000,
        tokensOut: 2_000,
        tokensCached: 200_000,
      },
      {
        agentId: 20,
        name: 'Early Reviewer',
        login: 'early-reviewer',
        tokensIn: 100,
        tokensOut: 10,
        tokensCached: 1_000,
      },
    ]);
  });

  it('корректно возвращает нули и пустые списки при отсутствии заходов', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    const summary = await usageOf(701);
    expect(summary).toEqual({
      entries: [],
      totalEntries: 0,
      totalIn: 0,
      totalOut: 0,
      totalCached: 0,
      byAgent: [],
    });
  });
});
