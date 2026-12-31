import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
  recordReadScopeSql: vi.fn(),
  readableBoardProjectSql: vi.fn(),
  compositionOf: vi.fn(),
  releaseHeads: vi.fn(),
  visibleProductsOf: vi.fn(),
  assertProjectAccess: vi.fn(),
  hiddenProjectRecordIds: vi.fn(),
  readScopeForRecords: vi.fn(),
  readScopeOf: vi.fn(),
  visibleProjectsAmong: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId, accountTimezone: vi.fn() }));
vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: (_userId: number, fn: () => unknown) => fn(),
}));
vi.mock('../records.js', () => ({
  recordReadScopeSql: mocks.recordReadScopeSql,
}));
vi.mock('./boards.js', () => ({
  readableBoardProjectSql: mocks.readableBoardProjectSql,
}));
vi.mock('./product-releases.js', () => ({
  compositionOf: mocks.compositionOf,
  releaseHeads: mocks.releaseHeads,
}));
vi.mock('./products.js', () => ({
  visibleProductsOf: mocks.visibleProductsOf,
}));
vi.mock('./project-access.js', () => ({
  assertProjectAccess: mocks.assertProjectAccess,
  hiddenProjectRecordIds: mocks.hiddenProjectRecordIds,
  readScopeForRecords: mocks.readScopeForRecords,
  readScopeOf: mocks.readScopeOf,
}));
vi.mock('./visible-projects.js', () => ({
  visibleProjectsAmong: mocks.visibleProjectsAmong,
}));

import { estimateTokenCostUsd, readAgentAnalytics } from './agent-analytics.js';

const staffViewer = { userId: 7, role: 'member' as const, isStaff: true };
const externalViewer = { userId: 19, role: 'member' as const, isStaff: false };

describe('dev/agent-analytics (#451)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.recordReadScopeSql.mockReturnValue('');
    mocks.readableBoardProjectSql.mockReturnValue('');
    mocks.compositionOf.mockResolvedValue([]);
    mocks.releaseHeads.mockResolvedValue([]);
    mocks.visibleProductsOf.mockResolvedValue(new Map());
    mocks.assertProjectAccess.mockResolvedValue(undefined);
    mocks.hiddenProjectRecordIds.mockResolvedValue([]);
    mocks.readScopeForRecords.mockResolvedValue({});
    mocks.readScopeOf.mockResolvedValue({});
    mocks.visibleProjectsAmong.mockResolvedValue(new Set([42]));
  });

  it('не пускает внешних пользователей и проверяет порядок дат from/to', async () => {
    await expect(readAgentAnalytics(externalViewer)).rejects.toMatchObject({ status: 403 });
    await expect(
      readAgentAnalytics(staffViewer, { from: '2026-12-20', to: '2026-12-10' }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('estimateTokenCostUsd корректно считает стоимость по моделям', () => {
    // Sonnet: $3 / 1M in, $15 / 1M out, $0.30 / 1M cached
    expect(estimateTokenCostUsd(1_000_000, 100_000, 1_000_000, 'claude-sonnet-4')).toBe(4.8);
    // Opus: $15 / 1M in, $75 / 1M out, $1.5 / 1M cached
    expect(estimateTokenCostUsd(100_000, 20_000, 0, 'claude-opus-4')).toBe(3);
  });

  it('агрегирует задачи агентов, принятые с 1-го раза, возвраты, отклонения, расход и drill-down taskIds', async () => {
    mocks.releaseHeads.mockResolvedValueOnce([
      {
        id: 15, boardId: 30, name: 'Релиз 2.5', version: '2.5.0',
        endsOn: '2026-12-30', closedAt: null, productId: 42, productName: 'Team ERP',
      },
    ]);
    mocks.compositionOf.mockResolvedValueOnce([
      { releaseId: 15, recordId: 101 },
      { releaseId: 15, recordId: 102 },
      { releaseId: 15, recordId: 200 },
    ]);

    mocks.query
      // 1. agent users
      .mockResolvedValueOnce({
        rows: [
          { id: '50', login: 'claude-dev', name: 'Claude Dev', agentModel: 'claude-sonnet-4' },
          { id: '51', login: 'qa-bot', name: 'QA Агент', agentModel: 'claude-haiku-4' },
        ],
      })
      // 2. dev_agent_runs
      .mockResolvedValueOnce({
        rows: [
          {
            id: '9', projectId: '42', agentUserId: '51', agentKey: 'qa-bot',
            agentName: 'QA Агент', agentModel: 'claude-haiku-4', tokensUsed: 50000, itemIds: [103],
          },
        ],
      })
      // 3. scoped tasks
      .mockResolvedValueOnce({
        rows: [
          {
            id: '101', closed: true, cancelled: false, returnCount: 0, intakeState: 'accepted',
            authorId: '7', authorIsAgent: false, assigneeAgentIds: [50],
            dataTokensIn: 0, dataTokensOut: 0, dataCostUsd: 0, dataCostRub: 0,
          },
          {
            id: '102', closed: true, cancelled: false, returnCount: 2, intakeState: 'accepted',
            authorId: '7', authorIsAgent: false, assigneeAgentIds: [50],
            dataTokensIn: 0, dataTokensOut: 0, dataCostUsd: 0, dataCostRub: 0,
          },
          {
            id: '103', closed: false, cancelled: false, returnCount: 0, intakeState: 'rejected',
            authorId: '51', authorIsAgent: true, assigneeAgentIds: [],
            dataTokensIn: 0, dataTokensOut: 0, dataCostUsd: 0, dataCostRub: 0,
          },
        ],
      })
      // 4. record_agent_usage
      .mockResolvedValueOnce({
        rows: [
          {
            recordId: '101', agentId: '50', agentKey: 'claude-dev', agentName: 'Claude Dev',
            model: 'claude-sonnet-4', tokensIn: '200000', tokensOut: '50000', tokensCached: '100000',
          },
          {
            recordId: '102', agentId: '50', agentKey: 'claude-dev', agentName: 'Claude Dev',
            model: 'claude-sonnet-4', tokensIn: '300000', tokensOut: '50000', tokensCached: '0',
          },
        ],
      })
      // 5. release tasks state (2 closed, 1 by agent -> wait: both 101 & 102 closed by agent, 200 by human)
      .mockResolvedValueOnce({
        rows: [
          { id: '101', closed: true, cancelled: false, agentTouched: true },
          { id: '102', closed: true, cancelled: false, agentTouched: true },
          { id: '200', closed: true, cancelled: false, agentTouched: false },
        ],
      })
      // 6. release usage
      .mockResolvedValueOnce({
        rows: [
          { recordId: '101', model: 'claude-sonnet-4', tokensIn: '200000', tokensOut: '50000', tokensCached: '100000' },
          { recordId: '102', model: 'claude-sonnet-4', tokensIn: '300000', tokensOut: '50000', tokensCached: '0' },
        ],
      });

    const result = await readAgentAnalytics(staffViewer, { projectId: 42 });

    expect(mocks.assertProjectAccess).toHaveBeenCalledWith(42, staffViewer);
    expect(mocks.readableBoardProjectSql).toHaveBeenCalled();
    expect(mocks.recordReadScopeSql).toHaveBeenCalled();

    const claude = result.agents.find((a) => a.agentKey === 'claude-dev')!;
    expect(claude.doneCount).toBe(2);
    expect(claude.acceptedFirstTryCount).toBe(1);
    expect(claude.firstTryRatePct).toBe(50);
    expect(claude.returnedCount).toBe(1);
    expect(claude.totalReturns).toBe(2);
    expect(claude.tokensIn).toBe(500_000);
    expect(claude.tokensOut).toBe(100_000);
    expect(claude.tokensCached).toBe(100_000);
    expect(claude.taskIds.done).toEqual([101, 102]);
    expect(claude.taskIds.acceptedFirstTry).toEqual([101]);
    expect(claude.taskIds.returned).toEqual([102]);

    const qa = result.agents.find((a) => a.agentKey === 'qa-bot')!;
    expect(qa.rejectedCount).toBe(1);
    expect(qa.runsCount).toBe(1);
    expect(qa.tokensIn).toBe(50_000);
    expect(qa.taskIds.rejected).toEqual([103]);

    expect(result.releases).toHaveLength(1);
    expect(result.releases[0]!.agentDoneTasks).toBe(2);
    expect(result.releases[0]!.doneTasks).toBe(3);
    expect(result.releases[0]!.agentSharePct).toBe(67);
    expect(result.releases[0]!.agentTaskIds).toEqual([101, 102]);
  });

  it('возвращает 404 если запрошенный releaseId недоступен пользователю по RBAC', async () => {
    mocks.releaseHeads.mockResolvedValueOnce([]);
    await expect(readAgentAnalytics(staffViewer, { releaseId: 999 })).rejects.toMatchObject({ status: 404 });
  });

  it('#661: при 0 завершённых задач в релизе считает agentSharePct от затронутых агентами задач к totalTasks', async () => {
    mocks.releaseHeads.mockResolvedValueOnce([
      {
        id: 25, boardId: 40, name: 'Активный релиз', version: '3.0.0',
        endsOn: '2026-12-31', closedAt: null, productId: 42, productName: 'Team ERP',
      },
    ]);
    mocks.compositionOf.mockResolvedValueOnce([
      { releaseId: 25, recordId: 301 },
      { releaseId: 25, recordId: 302 },
      { releaseId: 25, recordId: 303 },
      { releaseId: 25, recordId: 304 },
    ]);

    mocks.query
      .mockResolvedValueOnce({ rows: [] }) // agent users
      .mockResolvedValueOnce({ rows: [] }) // dev_agent_runs
      .mockResolvedValueOnce({ rows: [] }) // scoped tasks
      .mockResolvedValueOnce({
        rows: [
          { id: '301', closed: false, cancelled: false, agentTouched: true },
          { id: '302', closed: false, cancelled: false, agentTouched: true },
          { id: '303', closed: false, cancelled: false, agentTouched: false },
          { id: '304', closed: false, cancelled: false, agentTouched: false },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });

    const result = await readAgentAnalytics(staffViewer, { projectId: 42 });
    expect(result.releases).toHaveLength(1);
    expect(result.releases[0]).toMatchObject({
      releaseId: 25,
      totalTasks: 4,
      doneTasks: 0,
      agentDoneTasks: 0,
      agentTaskCount: 2,
      agentSharePct: 50,
    });
  });
});
