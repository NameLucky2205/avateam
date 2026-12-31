import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  chat: vi.fn(),
  getRecord: vi.fn(),
  runChatTool: vi.fn(),
}));

vi.mock('../db.js', async (original) => ({
  ...(await original<object>()),
  pool: { query: mocks.query },
}));

vi.mock('../metamodel.js', async (original) => ({
  ...(await original<object>()),
  accountId: async () => 1,
}));

vi.mock('./provider.js', async (original) => {
  const actual = await original<typeof import('./provider.js')>();
  return {
    ...actual,
    getAiProvider: () => ({ chat: mocks.chat }),
  };
});

vi.mock('./providers-registry.js', () => ({
  resolveAiProvider: async () => ({ chat: mocks.chat }),
  resolveProviderDetailed: async () => ({ provider: { chat: mocks.chat }, row: null }),
}));

vi.mock('./assistant-invoke.js', async (original) => ({
  ...(await original<object>()),
  invokeAssistantTool: (name: string, args: Record<string, unknown>, viewer: unknown) => mocks.runChatTool(name, args, viewer),
}));

vi.mock('../records.js', async (original) => ({
  ...(await original<object>()),
  getRecord: mocks.getRecord,
}));

vi.mock('./chat-tools.js', async (original) => {
  const actual = await original<typeof import('./chat-tools.js')>();
  return {
    ...actual,
    runChatTool: mocks.runChatTool,
  };
});

vi.mock('../user-timezone.js', () => ({
  datesTimeZone: async () => 'UTC',
}));

import { applyTaskShortcuts, type ActionContext } from './action-context.js';
import { aiRouter, runAiAgent } from './agents.js';
import { parseCreateRecordProposal } from './create-record-proposal.js';
import { claimActionExecution, markActionExecuted, releaseActionClaim } from './chats.js';
import { chatToolOutput, MAX_CHAT_TOOL_RESULT_CHARS } from './chat-tool-output.js';
import { collectReferences } from './references.js';

const VIEWER: Viewer = { userId: 7, role: 'member', isStaff: true };
const CTX: ActionContext = {
  now: new Date('2026-10-05T10:00:00Z'), // Monday
  timeZone: 'Europe/Moscow',
  userId: 7,
  userName: 'Антон',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getRecord.mockResolvedValue(null);
});

describe('#623 collectReferences extracts clickable cards from board_cards', () => {
  it('extracts id, title, typeKey->objectTypeKey, and statusName from { boardId, cards, count }', () => {
    const refs = collectReferences('board_cards', {
      boardId: 12,
      count: 2,
      cards: [
        { id: 101, title: 'Починить авторизацию', typeKey: 'task', statusName: 'В работе', columnId: 3 },
        { id: 102, title: 'Проверить логи', typeKey: 'task', statusName: null, columnId: 4 },
      ],
    });

    expect(refs).toEqual([
      { id: 101, title: 'Починить авторизацию', objectTypeKey: 'task', statusName: 'В работе' },
      { id: 102, title: 'Проверить логи', objectTypeKey: 'task', statusName: null },
    ]);
  });

  it('returns empty list for an empty board_cards payload', () => {
    expect(collectReferences('board_cards', { boardId: 12, count: 0, cards: [] })).toEqual([]);
  });
});

describe('#622 create_record validation allows templateId and dev fields', () => {
  it('accepts templateId (preset & numeric) and merges severity/component/environment/discipline into data', () => {
    const presetResult = parseCreateRecordProposal({
      objectTypeKey: 'task',
      title: 'Ошибка оплаты',
      templateId: 'bug',
      severity: 'p1',
      component: 'api',
      environment: 'prod',
      discipline: 'backend',
      assigneeIds: [7],
      dueAt: '2026-12-31T20:59:00.000Z',
      data: { steps: '1. Нажать Оплатить', expected: 'Успешный платёж' },
    });

    expect(presetResult).toMatchObject({
      objectTypeKey: 'task',
      title: 'Ошибка оплаты',
      templateId: 'bug',
      assigneeIds: [7],
      dueAt: '2026-12-31T20:59:00.000Z',
      data: {
        steps: '1. Нажать Оплатить',
        expected: 'Успешный платёж',
        severity: 'P1',
        component: 'api',
        environment: 'prod',
        discipline: 'backend',
      },
    });

    const numericTemplate = parseCreateRecordProposal({
      objectTypeKey: 'task',
      title: 'Из шаблона #15',
      templateId: 15,
      assigneeIds: [7],
      dueAt: '2026-12-31T20:59:00.000Z',
    });
    expect(numericTemplate.templateId).toBe(15);
  });

  it('rejects unknown fields, invalid severity/discipline, and templateId on non-task', () => {
    expect(() => parseCreateRecordProposal({
      objectTypeKey: 'task',
      title: 'Лишнее поле',
      unknownField: 123,
    })).toThrow();

    expect(() => parseCreateRecordProposal({
      objectTypeKey: 'task',
      title: 'Невалидная серьёзность',
      severity: 'P9',
    })).toThrow(/severity/);

    expect(() => parseCreateRecordProposal({
      objectTypeKey: 'task',
      title: 'Невалидное направление',
      discipline: 'unknown_disc',
    })).toThrow(/discipline/);

    expect(() => parseCreateRecordProposal({
      objectTypeKey: 'deal',
      title: 'Сделка с шаблоном задачи',
      templateId: 'spec',
    })).toThrow(/шаблона/);
  });

  it('produces ProposedAction in runAiAgent when model calls create_record with templateId and dev metadata', async () => {
    mocks.chat.mockResolvedValueOnce({
      text: 'Проверьте задачу:',
      toolCalls: [{
        id: 'tc-create',
        name: 'create_record',
        arguments: {
          objectTypeKey: 'task',
          title: 'Исправить API',
          templateId: 'spec',
          severity: 'P2',
          component: 'api',
          environment: 'staging',
          discipline: 'backend',
          assigneeIds: [7],
          dueAt: '2026-10-09T20:59:00.000Z',
        },
      }],
    });
    mocks.runChatTool.mockResolvedValueOnce({ users: [{ id: 7, name: 'Антон', login: 'anton' }] });

    const res = await runAiAgent('Создай задачу по шаблону spec', VIEWER);
    expect(res.actions).toHaveLength(1);
    expect(res.actions?.[0]?.args).toMatchObject({
      objectTypeKey: 'task',
      title: 'Исправить API',
      templateId: 'spec',
      data: {
        severity: 'P2',
        component: 'api',
        environment: 'staging',
        discipline: 'backend',
      },
    });
  });
});

describe('#621 chatToolOutput board_cards preserves assignees, dueAt, priority, and status', () => {
  it('keeps assignees, localized dueAt, priority, statusName, severity, estimate, and blockedByCount', () => {
    const raw = chatToolOutput(
      'board_cards',
      {
        boardId: 9,
        count: 2,
        cards: [
          {
            id: 501,
            title: 'Оптимизировать поиск',
            columnId: 10,
            statusKey: 'in_progress',
            statusName: 'В работе',
            dueAt: '2026-10-10T12:00:00.000Z',
            priority: 1,
            severity: 'P1',
            estimate: 5,
            blockedByCount: 2,
            assignees: [{ id: 7, name: 'Иван Соколов', role: 'assignee' }],
          },
          {
            id: 502,
            title: 'Задача без срока',
            columnId: 11,
            statusKey: 'backlog',
            statusName: 'Бэклог',
            dueAt: null,
            priority: null,
            severity: null,
            estimate: null,
            blockedByCount: 0,
            assignees: [],
          },
        ],
      },
      'Europe/Moscow',
    );

    const parsed = JSON.parse(raw) as {
      boardId: number;
      count: number;
      cards: Array<Record<string, unknown>>;
    };
    expect(parsed.boardId).toBe(9);
    expect(parsed.count).toBe(2);
    expect(parsed.cards[0]).toMatchObject({
      id: 501,
      statusKey: 'in_progress',
      statusName: 'В работе',
      dueAt: '10.10.2026 15:00',
      priority: 1,
      severity: 'P1',
      estimate: 5,
      blockedByCount: 2,
      assignees: [{ id: 7, name: 'Иван Соколов' }],
    });
    expect(parsed.cards[1]).toMatchObject({
      id: 502,
      assignees: [],
    });
    expect(parsed.cards[1]?.dueAt).toBeUndefined();
    expect(parsed.cards[1]?.priority).toBeUndefined();
    expect(parsed.cards[1]?.blockedByCount).toBeUndefined();
  });

  it('dynamically caps verbose cards without breaking JSON structure', () => {
    const cards = Array.from({ length: 30 }, (_, i) => ({
      id: i + 1,
      title: `Очень длинное название карточки номер ${i + 1} `.repeat(3),
      columnId: 1,
      statusKey: 'open',
      statusName: 'Открыта',
      dueAt: '2026-10-15T10:00:00Z',
      priority: 2,
      assignees: Array.from({ length: 6 }, (__, j) => ({
        id: j + 1,
        name: `Сотрудник Разработчик Номер ${j + 1}`,
        role: 'assignee',
      })),
    }));

    const raw = chatToolOutput('board_cards', { boardId: 1, count: 30, cards }, 'UTC');
    expect(raw.length).toBeLessThanOrEqual(MAX_CHAT_TOOL_RESULT_CHARS);
    const parsed = JSON.parse(raw) as {
      truncated?: boolean;
      preview?: string;
      count: number;
      cards: Array<{ assignees: unknown[] }>;
    };
    expect(parsed.preview).toBeUndefined();
    expect(parsed.truncated).toBe(true);
    expect(parsed.count).toBe(30);
    expect(parsed.cards.length).toBeGreaterThan(0);
    expect(parsed.cards[0]?.assignees).toHaveLength(6);
  });
});

describe('#620 chatToolOutput wiki_get preserves embedded board blocks', () => {
  it('keeps text blocks and includes embedded type="board" blocks in both content and boards', () => {
    const raw = chatToolOutput('wiki_get', {
      id: 77,
      title: 'Релиз Q4',
      space: 'wiki',
      kind: 'page',
      updatedAt: '2026-10-05T08:00:00Z',
      createdByName: 'Антон',
      blocks: [
        { type: 'text', html: '<p>План работ на четвёртый квартал.</p>' },
        {
          type: 'board',
          boardId: 33,
          name: 'Спринт 42',
          closedAt: null,
          view: 'columns',
          summary: {
            totalCards: 12,
            doneCards: 7,
            totalPoints: 40,
            donePoints: 25,
            unestimated: 1,
            startsOn: '2026-10-01',
            endsOn: '2026-10-14',
            burn: Array.from({ length: 14 }, (_, i) => ({ date: `2026-10-${i + 1}`, done: i })),
            closing: null,
          },
          columns: [
            { name: 'В работе', cards: [{ id: 1001, seq: 1, title: 'Миграция БД' }] },
            { name: 'Готово', cards: [{ id: 1002, seq: 2, title: 'Релиз API' }] },
          ],
        },
        {
          type: 'board',
          boardId: 99,
          name: null,
          closedAt: null,
          view: 'summary',
          summary: null,
          columns: [],
        },
      ],
    });

    const parsed = JSON.parse(raw) as {
      content: string;
      boards?: Array<Record<string, unknown>>;
    };
    expect(parsed.content).toBe('План работ на четвёртый квартал.');

    expect(parsed.boards).toHaveLength(2);
    expect(parsed.boards?.[0]).toMatchObject({
      boardId: 33,
      name: 'Спринт 42',
      view: 'columns',
      summary: { totalCards: 12, doneCards: 7, totalPoints: 40, donePoints: 25 },
      columns: [
        { name: 'В работе', count: 1, cards: [{ id: 1001, title: 'Миграция БД' }] },
        { name: 'Готово', count: 1, cards: [{ id: 1002, title: 'Релиз API' }] },
      ],
    });
    expect(parsed.boards?.[1]).toMatchObject({ boardId: 99, name: null, summary: null });
  });

  it('omits boards property for plain text-only wiki pages', () => {
    const raw = chatToolOutput('wiki_get', {
      id: 78,
      title: 'Регламент',
      space: 'wiki',
      kind: 'page',
      updatedAt: '2026-10-05T08:00:00Z',
      blocks: [{ type: 'text', html: '<p>Только текст</p>' }],
    });
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    expect(parsed.content).toBe('Только текст');
    expect(parsed.boards).toBeUndefined();
  });
});

describe('#619 applyTaskShortcuts does not overwrite explicitly named assignees', () => {
  it('preserves explicit assigneeIds when prompt mentions "на меня" elsewhere (e.g. complaint text)', () => {
    const result = applyTaskShortcuts(
      { objectTypeKey: 'task', title: 'Проверить жалобу клиента на меня', assigneeIds: [42] },
      'Создай задачу на Ивана: проверить жалобу клиента на меня',
      CTX,
    );
    expect(result.assigneeIds).toEqual([42]);
  });

  it('ignores "на меня" inside unquoted task title even when assigneeIds was omitted', () => {
    const result = applyTaskShortcuts(
      { objectTypeKey: 'task', title: 'Проверить жалобу клиента на меня' },
      'Создай задачу проверить жалобу клиента на меня',
      CTX,
    );
    expect(result.assigneeIds).toBeUndefined();
  });

  it('does not apply prompt-wide shortcuts across multiple tasks in one batch', async () => {
    const direct = applyTaskShortcuts(
      { objectTypeKey: 'task', title: 'Первая', assigneeIds: [42] },
      'Создай две задачи: первую на Ивана, вторую на меня со сроком в пятницу',
      CTX,
      { multipleTasks: true },
    );
    expect(direct.assigneeIds).toEqual([42]);
    expect(direct.dueAt).toBeUndefined();

    // End-to-end through runAiAgent with 2 create_record calls in one turn
    mocks.chat.mockResolvedValueOnce({
      text: 'Проверьте две задачи:',
      toolCalls: [
        {
          id: 'tc1',
          name: 'create_record',
          arguments: { objectTypeKey: 'task', title: 'Первая', assigneeIds: [42], dueAt: '2026-10-08T12:00:00Z' },
        },
        {
          id: 'tc2',
          name: 'create_record',
          arguments: { objectTypeKey: 'task', title: 'Вторая', assigneeIds: [7], dueAt: '2026-10-09T12:00:00Z' },
        },
      ],
    });
    mocks.runChatTool.mockResolvedValue({
      users: [
        { id: 7, name: 'Антон', login: 'anton' },
        { id: 42, name: 'Иван', login: 'ivan' },
      ],
    });

    const res = await runAiAgent('Создай две задачи: первую на Ивана, вторую на меня', VIEWER);
    expect(res.actions).toHaveLength(2);
    expect(res.actions?.[0]?.args.assigneeIds).toEqual([42]);
    expect(res.actions?.[1]?.args.assigneeIds).toEqual([7]);
  });

  it('still resolves unambiguous single-task "на меня" shortcut when assigneeIds is empty', () => {
    const result = applyTaskShortcuts(
      { objectTypeKey: 'task', title: 'Созвон с клиентом', assigneeIds: [] },
      'Создай задачу «Созвон с клиентом» на меня со сроком в пятницу',
      CTX,
    );
    expect(result.assigneeIds).toEqual([7]);
    expect(typeof result.dueAt).toBe('string');
  });

  it('does not overwrite or force solo assignee on "на Ивана и на меня"', () => {
    const result = applyTaskShortcuts(
      { objectTypeKey: 'task', title: 'Совместная задача', assigneeIds: [] },
      'Создай задачу «Совместная задача» на Ивана и на меня',
      CTX,
    );
    expect(result.assigneeIds).toEqual([]);
  });
});

describe('#627 POST /api/ai/act requires server-stored proposalId and prevents double execution', () => {
  it('claims proposal atomically so 5 parallel confirmations execute once, and rejects raw tool/args without proposalId', async () => {
    const proposalState: { status: 'proposed' | 'confirmed' | 'failed' } = { status: 'proposed' };
    const storedRow = () => ({
      id: 701,
      user_id: 7,
      chat_id: 91,
      message_id: 501,
      action_index: 0,
      tool: 'add_comment',
      args: { recordId: 10, text: 'Ок' },
      args_hash: 'h',
      preview: {},
      status: proposalState.status,
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      ai_agent_id: null,
      provider: 'mock',
      model: null,
    });

    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('UPDATE ai_action_proposals') && sql.includes("status = 'proposed'") && sql.includes('expires_at > now()')) {
        if (proposalState.status === 'proposed') {
          proposalState.status = 'confirmed';
          return { rows: [storedRow()], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('SELECT * FROM ai_action_proposals')) {
        return { rows: [storedRow()], rowCount: 1 };
      }
      if (sql.includes('UPDATE ai_action_proposals') && sql.includes("status = 'failed'")) {
        proposalState.status = 'failed';
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('UPDATE ai_chat_messages')) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    let releaseTool!: () => void;
    const gate = new Promise<void>((resolve) => { releaseTool = resolve; });
    mocks.runChatTool.mockImplementationOnce(async () => {
      await gate;
      return { createdId: 777 };
    });

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = { userId: 7, accountId: 1, role: 'member', login: 'anton', isStaff: true } as never;
      next();
    });
    app.use('/api', aiRouter);
    app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(err.status ?? 500).json({ error: err.message });
    });

    let srv!: Server;
    await new Promise<void>((resolve) => { srv = app.listen(0, '127.0.0.1', resolve); });
    const addr = srv.address();
    const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    try {
      const pending = Array.from({ length: 5 }, () => fetch(`${base}/api/ai/act`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ proposalId: 701 }),
      }));
      await new Promise((r) => setTimeout(r, 40));
      releaseTool();

      const responses = await Promise.all(pending);
      expect(responses.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409, 409, 409, 409]);
      expect(mocks.runChatTool).toHaveBeenCalledTimes(1);

      // Запрос без proposalId (с сырыми tool/args) отклоняется 400.
      const rawToolRes = await fetch(`${base}/api/ai/act`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tool: 'add_comment',
          args: { recordId: 999, text: 'Подменено' },
          chatId: 91,
          messageId: 501,
          actionIndex: 0,
        }),
      });
      expect(rawToolRes.status).toBe(400);
      expect(mocks.runChatTool).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('guards claimId on chats.ts helpers and uses readPositiveInt in /ai/chat', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ executed: false, executing: false }], rowCount: 1 });
    expect(await claimActionExecution(91, 501, 0, 7)).toEqual({ status: 'in_progress' });

    mocks.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    expect(await releaseActionClaim(91, 501, 0, 7, 'stale-claim')).toBe(false);
    expect(mocks.query.mock.calls.at(-1)?.[0]).toContain("(m.actions -> $4::int ->> 'claimId') = $6");
    expect(mocks.query.mock.calls.at(-1)?.[1]).toContain('stale-claim');

    mocks.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    expect(await markActionExecuted(91, 501, 0, 7, 'stale-claim')).toBe(false);
    expect(mocks.query.mock.calls.at(-1)?.[0]).toContain("(m.actions -> $4::int ->> 'claimId') = $6");
    expect(mocks.query.mock.calls.at(-1)?.[1]).toContain('stale-claim');

    mocks.query.mockReset();
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = { userId: 7, accountId: 1, role: 'member', login: 'anton', isStaff: true } as never;
      next();
    });
    app.use('/api', aiRouter);
    app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(err.status ?? 500).json({ error: err.message });
    });

    let srv!: Server;
    await new Promise<void>((resolve) => { srv = app.listen(0, '127.0.0.1', resolve); });
    const addr = srv.address();
    const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    try {
      mocks.chat.mockResolvedValueOnce({ text: 'Готово', toolCalls: [] });
      mocks.query.mockImplementation(async (sql: string) => {
        if (sql.includes('INSERT INTO ai_chats')) return { rows: [{ id: 123, title: 'Привет', updatedAt: '2026-10-05T10:00:00Z' }], rowCount: 1 };
        if (sql.includes('INSERT INTO ai_chat_messages')) return { rows: [{ id: 1 }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      });

      const chatRes = await fetch(`${base}/api/ai/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: 'Привет', agentId: 1.5, chatId: -5 }),
      });
      expect(chatRes.status).toBe(200);
      const allParams = mocks.query.mock.calls.flatMap((c) => (Array.isArray(c[1]) ? c[1] : []));
      expect(allParams).not.toContain(-5);
      expect(allParams).not.toContain(1.5);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
