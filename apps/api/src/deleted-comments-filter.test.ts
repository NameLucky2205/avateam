import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from './records/scope.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  getRecord: vi.fn(),
  viewerOfActor: vi.fn(),
  aiComplete: vi.fn(),
  replyTargetOf: vi.fn(),
  deliverToClient: vi.fn(),
  createRun: vi.fn(),
  finishRun: vi.fn(),
}));

vi.mock('./db.js', () => ({
  pool: { query: mocks.query },
  tx: async <T>(fn: (c: { query: typeof mocks.query }) => Promise<T>) => fn({ query: mocks.query }),
  currentAccountId: () => 1,
  runWithAccount: <T>(_acc: number, fn: () => T) => fn(),
  bypassQuery: mocks.query,
}));

vi.mock('./metamodel.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./metamodel.js')>();
  return { ...actual, accountId: async () => 1, listObjectTypes: vi.fn(async () => []) };
});

vi.mock('./permission-context.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./permission-context.js')>();
  return {
    ...actual,
    runWithActorPermissions: <T>(_uid: number, fn: () => Promise<T>) => fn(),
    customPermissionReadSql: () => '',
  };
});

vi.mock('./dev/project-access.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./dev/project-access.js')>();
  return {
    ...actual,
    readScopeOf: async () => ({}),
    readScopeForRecords: async () => ({}),
  };
});

vi.mock('./records/read.js', () => ({
  getRecord: mocks.getRecord,
}));

vi.mock('./records/rights.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./records/rights.js')>();
  return {
    ...actual,
    viewerOfActor: mocks.viewerOfActor,
  };
});

vi.mock('./records/scope.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./records/scope.js')>();
  return {
    ...actual,
    recordReadScopeSql: () => '',
    withRecordActor: <T>(_actorId: number | null | undefined, fn: () => Promise<T>) => fn(),
  };
});

vi.mock('./ai/provider.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ai/provider.js')>();
  return {
    ...actual,
    getAiProvider: () => ({ complete: mocks.aiComplete, chat: vi.fn() }),
  };
});

vi.mock('./channels/bots/reply.js', () => ({
  replyTargetOf: mocks.replyTargetOf,
  deliverToClient: mocks.deliverToClient,
  deliveryPayload: () => ({}),
}));

vi.mock('./workflows/model.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./workflows/model.js')>();
  return {
    ...actual,
    createRun: mocks.createRun,
    finishRun: mocks.finishRun,
  };
});

vi.mock('./user-timezone.js', () => ({
  userTimezone: async () => 'UTC',
  datesTimeZone: async () => 'UTC',
}));

vi.mock('./permissions.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./permissions.js')>();
  return {
    ...actual,
    fieldRuleCache: () => async () => [],
    applyFieldViewRules: (_rules: unknown, data: unknown) => data,
  };
});

import { executeWorkflow } from './workflows/engine.js';
import { getChronicle } from './chronicle.js';
import { aiDraftForRecord, toggleReaction } from './records/comments.js';
import { runAgent } from './ai/agents.js';
import { findTool } from './mcp/tools.js';
import { getCalendarSuggestion, listCalendarSuggestions } from './calendar/suggestions.js';

const STAFF: Viewer = { userId: 7, role: 'member', isStaff: true };
const EXTERNAL: Viewer = { userId: 9, role: 'member', isStaff: false };

function executedSqls(): string[] {
  return mocks.query.mock.calls.map(([sql]) => String(sql));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });
  mocks.getRecord.mockResolvedValue({ id: 100, title: 'Обращение #100', statusKey: 'open', data: {} });
  mocks.viewerOfActor.mockResolvedValue(STAFF);
  mocks.aiComplete.mockResolvedValue('Вежливый ответ клиенту');
  mocks.replyTargetOf.mockResolvedValue({ channel: 'telegram', to: 'chat-1' });
  mocks.deliverToClient.mockResolvedValue({ externalId: 'ext-1' });
  mocks.createRun.mockResolvedValue(1);
  mocks.finishRun.mockResolvedValue(undefined);
});

describe('#488 soft-deleted comments (is_deleted = true) excluded across all 6 comment readers', () => {
  it('1. workflows stepChannelReply filters is_deleted = false and refuses to send when only deleted comments exist', async () => {
    // Only deleted comment exists -> query with is_deleted = false returns 0 rows
    mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });

    const result = await executeWorkflow(
      {
        id: 1,
        name: 'Auto reply',
        active: true,
        trigger: { type: 'manual' },
        steps: [{ id: 's1', type: 'channel_reply', config: {} }],
        createdBy: 7,
        createdAt: new Date().toISOString(),
      },
      { accountId: 1, recordId: 100, triggerEvent: {}, viewer: STAFF },
    );

    const selectSql = executedSqls().find((s) => s.includes('FROM record_actions') && s.includes("type = 'comment'"));
    expect(selectSql).toBeDefined();
    expect(selectSql).toContain('is_hidden = false');
    expect(selectSql).toContain('is_deleted = false');
    expect(mocks.deliverToClient).not.toHaveBeenCalled();
    expect(result.status).toBe('failed');
  });

  it('2. chronicle getChronicle excludes is_deleted = true in feed, search, total, and facet counts', async () => {
    mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });

    await getChronicle(STAFF, { limit: 20 });
    const feedSqls = executedSqls().filter((s) => s.includes('FROM record_actions a'));
    expect(feedSqls.length).toBeGreaterThanOrEqual(4);
    for (const sql of feedSqls) {
      expect(sql).toContain('a.is_deleted = false');
    }

    mocks.query.mockClear();
    await getChronicle(STAFF, { limit: 20, q: 'удалённый секрет' });
    const searchSqls = executedSqls().filter((s) => s.includes('FROM record_actions a'));
    expect(searchSqls.length).toBeGreaterThanOrEqual(4);
    for (const sql of searchSqls) {
      expect(sql).toContain('a.is_deleted = false');
    }
  });

  it('3. records/comments aiDraftForRecord and toggleReaction filter is_deleted = false', async () => {
    await aiDraftForRecord(100, STAFF);

    const draftSql = executedSqls().find((s) => s.includes('FROM record_actions'));
    expect(draftSql).toBeDefined();
    expect(draftSql).toContain('is_hidden = false');
    expect(draftSql).toContain('is_deleted = false');

    // No deleted comment leaked into AI prompt
    const promptSent = (mocks.aiComplete.mock.calls[0]?.[0] as { prompt: string }).prompt;
    expect(promptSent).not.toContain('Сообщение клиента:');

    mocks.query.mockClear();
    mocks.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(toggleReaction(555, STAFF.userId, '👍')).rejects.toMatchObject({ status: 404 });
    const reactSql = executedSqls().find((s) => s.includes('FROM record_actions a'));
    expect(reactSql).toContain('a.is_deleted = false');
  });

  it('4. ai/agents runAgent -> buildUserPrompt filters is_deleted = false before calling LLM', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM ai_agents')) {
        return {
          rows: [{
            id: 5,
            name: 'Support Agent',
            system_prompt: 'Help',
            model: 'main',
            temperature: 0.2,
            provider: 'openai-compatible',
            tools_enabled: false,
          }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });

    await runAgent(5, { prompt: 'Ответь клиенту', recordId: 100, viewer: STAFF });

    const actionsSql = executedSqls().find((s) => s.includes('FROM record_actions'));
    expect(actionsSql).toBeDefined();
    expect(actionsSql).toContain('is_hidden = false');
    expect(actionsSql).toContain('is_deleted = false');
  });

  it('5. MCP list_mentions filters ra.is_deleted = false in LATERAL comment lookup for staff and external viewers', async () => {
    const tool = findTool('list_mentions');
    expect(tool).not.toBeNull();

    await tool!.handler({ limit: 10 }, STAFF);
    const staffSql = executedSqls().find((s) => s.includes('FROM record_actions ra'));
    expect(staffSql).toBeDefined();
    expect(staffSql).toContain('ra.is_deleted = false');

    mocks.query.mockClear();
    await tool!.handler({ limit: 10 }, EXTERNAL);
    const extSql = executedSqls().find((s) => s.includes('FROM record_actions ra'));
    expect(extSql).toBeDefined();
    expect(extSql).toContain('ra.is_deleted = false');
    expect(extSql).toContain('NOT ra.is_hidden');
  });

  it('6. calendar suggestions boardSources excludes is_deleted = true in list and single-item fetch', async () => {
    await listCalendarSuggestions(STAFF, { limit: 10 });
    const listCommentSql = executedSqls().find((s) => s.includes('JOIN record_actions a'));
    expect(listCommentSql).toBeDefined();
    expect(listCommentSql).toContain('a.is_deleted = false');

    mocks.query.mockClear();
    await expect(getCalendarSuggestion(STAFF, 'comment:777')).rejects.toMatchObject({ status: 404 });
    const itemCommentSql = executedSqls().find((s) => s.includes('JOIN record_actions a'));
    expect(itemCommentSql).toBeDefined();
    expect(itemCommentSql).toContain('a.is_deleted = false');
  });
});
