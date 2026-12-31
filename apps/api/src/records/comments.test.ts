import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type pg from 'pg';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  txQuery: vi.fn(),
  getRecord: vi.fn(),
  viewerOfActor: vi.fn(),
  recordVisibleTo: vi.fn(),
  recordReadScopeSql: vi.fn(),
  withRecordActor: vi.fn((_actorId: number | null | undefined, fn: () => unknown) => fn()),
  emit: vi.fn(),
  notifyMany: vi.fn(),
  watcherUserIds: vi.fn(async () => []),
  commentAttachmentFiles: vi.fn(async () => []),
}));

vi.mock('../db.js', async (original) => ({
  ...(await original<object>()),
  pool: { query: mocks.poolQuery },
  tx: (fn: (c: { query: typeof mocks.txQuery }) => Promise<unknown>) => fn({ query: mocks.txQuery }),
  currentAccountId: () => 1,
}));
vi.mock('../metamodel.js', async (original) => ({
  ...(await original<object>()),
  accountId: async () => 1,
}));
vi.mock('../events.js', () => ({ emit: mocks.emit }));
vi.mock('../notifications.js', () => ({ notifyMany: mocks.notifyMany }));
vi.mock('../comments/attachments.js', () => ({ commentAttachmentFiles: mocks.commentAttachmentFiles }));
vi.mock('./assignees.js', () => ({
  watcherUserIds: mocks.watcherUserIds,
  addAssignee: vi.fn(),
  removeAssignee: vi.fn(),
}));
vi.mock('./read.js', () => ({ getRecord: mocks.getRecord }));
vi.mock('./rights.js', () => ({
  viewerOfActor: mocks.viewerOfActor,
  assertMayChangeTask: vi.fn(),
}));
vi.mock('./scope.js', () => ({
  recordReadScopeSql: mocks.recordReadScopeSql,
  recordVisibleTo: mocks.recordVisibleTo,
  withRecordActor: mocks.withRecordActor,
}));

import { addComment, aiDraftForRecord, linkMentionedRecords } from './comments.js';
import { editComment } from '../comments.js';
import { AiUnavailableError } from '../ai/provider.js';
import { recordExtrasRouter } from '../routes/record-extras-routes.js';
import { runWithLocale } from '../client-locale.js';
import type { Viewer } from './scope.js';

const MEMBER: Viewer = { userId: 42, role: 'member', isStaff: true };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getRecord.mockResolvedValue({ id: 10, title: 'Обращение #10', rights: { comment: true } });
  mocks.viewerOfActor.mockResolvedValue(MEMBER);
  mocks.recordVisibleTo.mockResolvedValue(true);
  mocks.recordReadScopeSql.mockImplementation((viewer: Viewer, params: unknown[]) => {
    params.push(viewer.userId);
    return `AND EXISTS (SELECT 1 FROM test_rbac WHERE uid = $${params.length})`;
  });
  mocks.poolQuery.mockResolvedValue({ rows: [{ text: 'Помогите с оплатой' }], rowCount: 1 });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('#772 linkMentionedRecords RBAC + deleted_at IS NULL + account_id', () => {
  it('filters candidate IDs by account_id, deleted_at IS NULL, and viewer recordReadScopeSql inside withRecordActor', async () => {
    // Only record #200 passes visibility & deleted_at IS NULL; #100 (private/unauthorized) & #101 (deleted) are excluded
    mocks.txQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT r.id')) {
        return { rows: [{ id: 200 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });

    const client = { query: mocks.txQuery } as unknown as pg.PoolClient;
    const linked = await linkMentionedRecords(client, 1, 10, [10, 100, 101, 200, 200, -5, 0], MEMBER);

    expect(linked).toEqual([200]);
    expect(mocks.withRecordActor).toHaveBeenCalledWith(42, expect.any(Function));
    expect(mocks.recordReadScopeSql).toHaveBeenCalledWith(MEMBER, expect.any(Array));

    const selectCall = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes('SELECT r.id'));
    expect(selectCall).toBeDefined();
    const [selectSql, selectParams] = selectCall!;
    expect(String(selectSql)).toContain('r.account_id = $1');
    expect(String(selectSql)).toContain('r.id = ANY($2::bigint[])');
    expect(String(selectSql)).toContain('r.deleted_at IS NULL');
    expect(String(selectSql)).toContain('test_rbac WHERE uid = $3');
    expect(selectParams).toEqual([1, [100, 101, 200], 42]);

    // Only the authorized, non-deleted record #200 gets linked in record_links
    const linkInserts = mocks.txQuery.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO record_links'));
    expect(linkInserts).toHaveLength(1);
    expect(linkInserts[0]?.[1]).toEqual([10, 200]);
  });

  it('addComment passes viewer to linkMentionedRecords and never exposes unauthorized or deleted IDs in payload.records', async () => {
    mocks.txQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT title FROM records')) return { rows: [{ title: 'Моя задача' }], rowCount: 1 };
      if (sql.includes('SELECT r.id')) return { rows: [{ id: 200 }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });

    await addComment(10, 'См. записи', 42, {
      html: '<p><span data-mention="record" data-id="100">secret</span> <span data-mention="record" data-id="101">deleted</span> <span data-mention="record" data-id="200">visible</span></p>',
      viewer: MEMBER,
    });

    const selectCall = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes('SELECT r.id'));
    expect(String(selectCall?.[0])).toContain('r.deleted_at IS NULL');
    expect(String(selectCall?.[0])).toContain('test_rbac WHERE uid = $3');

    const actionInsert = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO record_actions'));
    const payload = JSON.parse(String(actionInsert?.[1]?.[3])) as { records: number[] };
    expect(payload.records).toEqual([200]);

    const linkInserts = mocks.txQuery.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO record_links'));
    expect(linkInserts).toHaveLength(1);
    expect(linkInserts[0]?.[1]).toEqual([10, 200]);
  });

  it('editComment enforces viewer RBAC and deleted_at IS NULL on mentioned records inside withRecordActor', async () => {
    mocks.txQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM record_actions a JOIN records r')) {
        return {
          rows: [{
            id: 55,
            recordId: 10,
            authorId: 42,
            type: 'comment',
            text: 'Старый текст',
            isDeleted: false,
            editHistory: [],
            isPinned: false,
            payload: {},
          }],
          rowCount: 1,
        };
      }
      if (sql.includes('SELECT r.id')) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 1 };
    });

    await editComment(
      55,
      'Обновлено',
      MEMBER,
      '<p><span data-mention="record" data-id="100">private</span> <span data-mention="record" data-id="101">deleted</span></p>',
    );

    expect(mocks.withRecordActor).toHaveBeenCalledWith(42, expect.any(Function));
    const selectCall = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes('SELECT r.id'));
    expect(String(selectCall?.[0])).toContain('r.deleted_at IS NULL');
    expect(String(selectCall?.[0])).toContain('test_rbac WHERE uid = $3');

    const linkInserts = mocks.txQuery.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO record_links'));
    expect(linkInserts).toHaveLength(0);

    const updateCall = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes('UPDATE record_actions'));
    expect(updateCall?.[1]?.[4]).toBe('[]');
  });
});

describe('#632 aiDraftForRecord and POST /records/:id/ai-draft failure propagation', () => {
  it('throws AiUnavailableError on upstream HTTP error instead of returning "(ИИ недоступен)"', async () => {
    vi.stubEnv('AI_PROVIDER', 'openai-compatible');
    vi.stubEnv('AI_API_KEY', 'sk-test-key');
    vi.stubEnv('AI_BASE_URL', 'http://gateway.test/v1');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('bad gateway', { status: 502 }));

    await expect(runWithLocale('ru', () => aiDraftForRecord(10, MEMBER))).rejects.toBeInstanceOf(AiUnavailableError);
  });

  it('throws AiUnavailableError on empty or truncated-reasoning AI completion', async () => {
    vi.stubEnv('AI_PROVIDER', 'openai-compatible');
    vi.stubEnv('AI_API_KEY', 'sk-test-key');
    vi.stubEnv('AI_BASE_URL', 'http://gateway.test/v1');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ choices: [{ message: { content: '<think>reasoning cut off' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    await expect(runWithLocale('ru', () => aiDraftForRecord(10, MEMBER))).rejects.toMatchObject({
      name: 'AiUnavailableError',
      status: 503,
    });
  });

  it('returns HTTP 503 with user-friendly error on POST /api/records/:id/ai-draft when AI gateway fails', async () => {
    vi.stubEnv('AI_PROVIDER', 'openai-compatible');
    vi.stubEnv('AI_API_KEY', 'sk-test-key');
    vi.stubEnv('AI_BASE_URL', 'http://gateway.test/v1');
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).includes('gateway.test')) {
        return new Response('upstream unavailable', { status: 502 });
      }
      return realFetch(url, init);
    });

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = { userId: 42, accountId: 1, role: 'member', login: 'm', isStaff: true } as never;
      next();
    });
    app.use('/api', recordExtrasRouter);

    let srv!: Server;
    await new Promise<void>((resolve) => { srv = app.listen(0, '127.0.0.1', resolve); });
    const addr = srv.address();
    const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    try {
      const res = await realFetch(`${base}/api/records/10/ai-draft`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      const body = await res.json() as { error?: string; text?: string };
      expect(res.status).toBe(503);
      expect(body.text).toBeUndefined();
      expect(body.error).toBe('ИИ сейчас недоступен. Попробуйте повторить вопрос через минуту.');
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});

describe('#633 aiDraftForRecord excludes unsent AI drafts and separates staff comments', () => {
  it('filters out payload.draft = true in SQL and labels customer message vs staff comment separately', async () => {
    vi.stubEnv('AI_PROVIDER', 'mock');
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [
        { id: 1, text: 'Не приходит письмо активации', direction: 'in', type: 'message' },
        { id: 2, text: 'Проверили SMTP — домен клиента отклонил SPF', direction: null, type: 'comment' },
      ],
      rowCount: 2,
    });

    const draft = await runWithLocale('ru', () => aiDraftForRecord(10, MEMBER));

    const sql = String(mocks.poolQuery.mock.calls[0]?.[0] ?? '');
    expect(sql).toContain("COALESCE(payload->>'draft', 'false') <> 'true'");
    expect(sql).toContain("direction='in'");
    expect(sql).toContain("type='comment'");
    expect(draft.text).toContain('Сообщение клиента: Не приходит письмо активации');
    expect(draft.text).not.toContain('Сообщение клиента: Проверили SMTP');
  });

  it('does not label a standalone public staff comment as customer message', async () => {
    vi.stubEnv('AI_PROVIDER', 'mock');
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [
        { id: 5, text: 'Уточнить номер договора у бухгалтерии', direction: null, type: 'comment' },
      ],
      rowCount: 1,
    });

    const draft = await runWithLocale('ru', () => aiDraftForRecord(10, MEMBER));
    expect(draft.text).toContain('Комментарий сотрудника: Уточнить номер договора у бухгалтерии');
    expect(draft.text).not.toContain('Сообщение клиента:');
  });
});

describe('#752 addComment emits action.added domain event for webhooks', () => {
  it('emits action.added with recordId, actionId and actionType=comment', async () => {
    mocks.txQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT title FROM records')) return { rows: [{ title: 'Сделка #10' }], rowCount: 1 };
      if (sql.includes('INSERT INTO record_actions')) return { rows: [{ id: 777 }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });

    await addComment(10, 'Новый комментарий', 42, { viewer: MEMBER });

    expect(mocks.emit).toHaveBeenCalledTimes(1);
    expect(mocks.emit).toHaveBeenCalledWith(
      expect.objectContaining({ query: mocks.txQuery }),
      {
        accountId: 1,
        aggregateType: 'record',
        aggregateId: 10,
        type: 'action.added',
        payload: { recordId: 10, actionType: 'comment', actionId: 777 },
        actorId: 42,
      },
    );
  });
});
