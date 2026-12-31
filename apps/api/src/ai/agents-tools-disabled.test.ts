import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { Viewer } from '../records.js';
import { AiUnavailableError } from './provider.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  chat: vi.fn(),
  complete: vi.fn(),
  getRecord: vi.fn(),
  runChatTool: vi.fn(),
  runChatAnalysisTool: vi.fn(),
}));

vi.mock('../db.js', async (original) => ({
  ...(await original<object>()),
  pool: { query: mocks.query },
}));

vi.mock('../metamodel.js', async (original) => ({
  ...(await original<object>()),
  accountId: async () => 1,
}));

vi.mock('../user-timezone.js', () => ({
  datesTimeZone: async () => 'UTC',
}));

vi.mock('./provider.js', async (original) => {
  const actual = await original<typeof import('./provider.js')>();
  return {
    ...actual,
    getAiProvider: () => ({
      chat: mocks.chat,
      complete: mocks.complete,
    }),
  };
});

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

vi.mock('./chat-code-tool.js', async (original) => {
  const actual = await original<typeof import('./chat-code-tool.js')>();
  return {
    ...actual,
    runChatAnalysisTool: mocks.runChatAnalysisTool,
  };
});

import { aiRouter, readProvider, runAiAgent, runAgent } from './agents.js';
import { runWithLocale } from '../client-locale.js';

const VIEWER: Viewer = { userId: 7, role: 'member', isStaff: true };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getRecord.mockResolvedValue(null);
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM users u')) {
      return { rows: [{ roleId: null, active: null, status: 'active' }], rowCount: 1 };
    }
    if (sql.includes('FROM ai_agents')) {
      return {
        rows: [{
          id: 10,
          name: 'Plain Agent',
          system_prompt: 'Ты помощник без инструментов.',
          model: 'main',
          temperature: 0.3,
          provider: 'openai-compatible',
          tools_enabled: false,
        }],
        rowCount: 1,
      };
    }
    if (sql.includes('FROM ai_sources')) {
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  });
});

describe('#630 runAiAgent with toolsEnabled: false', () => {
  it('does not pass tool definitions and ignores read tool_calls (list_users, get_record, run_analysis)', async () => {
    mocks.chat.mockResolvedValueOnce({
      text: '',
      toolCalls: [
        { id: 'tc1', name: 'list_users', arguments: { limit: 10 } },
        { id: 'tc2', name: 'run_analysis', arguments: { code: 'return 1;' } },
      ],
    });

    const result = await runWithLocale('ru', () => runAiAgent('Покажи всех пользователей', VIEWER, { agentId: 10 }));

    expect(mocks.chat).toHaveBeenCalledTimes(1);
    const chatOpts = mocks.chat.mock.calls[0]?.[0] as { tools?: unknown };
    expect(chatOpts.tools).toBeUndefined();
    expect(mocks.runChatTool).not.toHaveBeenCalled();
    expect(mocks.runChatAnalysisTool).not.toHaveBeenCalled();
    expect(result.actions).toBeUndefined();
    expect(result.text).toBe('У этого агента отключены инструменты.');
  });

  it('ignores write tool_calls and returns zero ProposedAction cards when toolsEnabled is false', async () => {
    mocks.chat.mockResolvedValueOnce({
      text: 'Я могу только подсказать текстом.',
      toolCalls: [
        {
          id: 'tc-write',
          name: 'create_record',
          arguments: { objectTypeKey: 'task', title: 'Нельзя создавать', assigneeIds: [7], dueAt: '2026-12-31T12:00:00Z' },
        },
      ],
    });

    const result = await runAiAgent('Создай задачу', VIEWER, { agentId: 10 });

    expect(mocks.chat).toHaveBeenCalledTimes(1);
    expect(mocks.runChatTool).not.toHaveBeenCalled();
    expect(result.actions).toBeUndefined();
    expect(result.text).toBe('Я могу только подсказать текстом.');
  });

  it('returns localized English message when model only emits tool calls with toolsEnabled: false', async () => {
    mocks.chat.mockResolvedValueOnce({
      text: '',
      toolCalls: [{ id: 'tc1', name: 'get_record', arguments: { id: 1 } }],
    });

    const result = await runWithLocale('en', () => runAiAgent('Get record #1', VIEWER, { agentId: 10 }));

    expect(mocks.runChatTool).not.toHaveBeenCalled();
    expect(result.actions).toBeUndefined();
    expect(result.text).toBe('Tools are disabled for this agent.');
  });
});

describe('#632 runAgent propagates AI unavailability instead of fake placeholder', () => {
  it('calls complete with throwOnError: true and surfaces HTTP 503 on /api/ai/agents/:id/run', async () => {
    mocks.complete.mockRejectedValueOnce(
      new AiUnavailableError('ИИ сейчас недоступен. Попробуйте повторить вопрос через минуту.', 'HTTP 502', 'http'),
    );

    await expect(runAgent(10, { prompt: 'Привет', viewer: VIEWER })).rejects.toBeInstanceOf(AiUnavailableError);
    expect(mocks.complete).toHaveBeenCalledWith(expect.objectContaining({ throwOnError: true }));

    mocks.complete.mockRejectedValueOnce(
      new AiUnavailableError('ИИ не ответил вовремя. Попробуйте повторить вопрос.', 'timeout 30ms', 'timeout'),
    );

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = { userId: 7, accountId: 1, role: 'member', login: 'u', isStaff: true } as never;
      next();
    });
    app.use('/api', aiRouter);
    let srv!: Server;
    await new Promise<void>((resolve) => { srv = app.listen(0, '127.0.0.1', resolve); });
    const addr = srv.address();
    const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    try {
      const res = await fetch(`${base}/api/ai/agents/10/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: 'Привет' }),
      });
      const body = await res.json() as { error?: string };
      expect(res.status).toBe(503);
      expect(body.error).toBe('ИИ не ответил вовремя. Попробуйте повторить вопрос.');
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});

describe('#628 runAiAgent empty model response does not reply "Готово."', () => {
  it('returns explicit empty-reply notice instead of "Готово." when toolsEnabled is true and false', async () => {
    // toolsEnabled = false (agent 10)
    mocks.chat.mockResolvedValueOnce({ text: '   ' });
    const ruDisabled = await runWithLocale('ru', () => runAiAgent('Привет', VIEWER, { agentId: 10 }));
    expect(ruDisabled.text).toBe('ИИ вернул пустой ответ. Попробуйте повторить запрос.');
    expect(ruDisabled.text).not.toContain('Готово');

    // toolsEnabled = true (default chat without agentId)
    mocks.chat.mockResolvedValueOnce({});
    const enEnabled = await runWithLocale('en', () => runAiAgent('Hello', VIEWER));
    expect(enEnabled.text).toBe('AI returned an empty reply. Please try again.');
    expect(enEnabled.text).not.toContain('Done');
  });
});

describe('#624 saved model & temperature passed to provider in runAgent and runAiAgent', () => {
  it('forwards agent.model and agent.temperature to complete() and chat()', async () => {
    mocks.complete.mockResolvedValueOnce('Готовый ответ');
    await runAgent(10, { prompt: 'Подскажи статус', viewer: VIEWER });
    expect(mocks.complete).toHaveBeenCalledWith(expect.objectContaining({
      model: 'main',
      temperature: 0.3,
    }));

    mocks.chat.mockResolvedValueOnce({ text: 'Ответ чата' });
    await runAiAgent('Привет', VIEWER, { agentId: 10 });
    expect(mocks.chat).toHaveBeenCalledWith(expect.objectContaining({
      model: 'main',
      temperature: 0.3,
    }));
  });
});

describe('#626 readProvider and PATCH /api/ai/agents/:id preserve explicit "mock" provider', () => {
  it('keeps "mock" instead of converting it to null, while empty/null maps to null (env default)', async () => {
    expect(readProvider({ provider: 'mock' })).toBe('mock');
    expect(readProvider({ provider: 'MOCK' })).toBe('mock');
    expect(readProvider({ provider: 'openai' })).toBe('openai');
    expect(readProvider({ provider: '' })).toBeNull();
    expect(readProvider({ provider: null })).toBeNull();

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = { userId: 1, accountId: 1, role: 'owner', login: 'owner', isStaff: true } as never;
      next();
    });
    app.use('/api', aiRouter);
    let srv!: Server;
    await new Promise<void>((resolve) => { srv = app.listen(0, '127.0.0.1', resolve); });
    const addr = srv.address();
    const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    try {
      const res = await fetch(`${base}/api/ai/agents/10`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'mock' }),
      });
      expect(res.status).toBe(200);
      const updateCall = mocks.query.mock.calls.find(([sql]) => String(sql).includes('UPDATE ai_agents SET'));
      expect(updateCall).toBeDefined();
      expect(updateCall?.[1]).toContain('mock');
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});

describe('#633 runAgent buildUserPrompt excludes unsent AI drafts', () => {
  it('filters payload.draft=true and labels staff comments separately', async () => {
    mocks.getRecord.mockResolvedValueOnce({ id: 55, title: 'Тикет #55' });
    mocks.complete.mockResolvedValueOnce('Ответ');
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM ai_agents')) {
        return {
          rows: [{
            id: 10, name: 'Plain Agent', system_prompt: 'Help', model: 'main',
            temperature: 0.3, provider: 'mock', tools_enabled: false,
          }],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM record_actions')) {
        return {
          rows: [
            { id: 1, text: 'Вопрос клиента', direction: 'in', type: 'message' },
            { id: 2, text: 'Заметка оператора', direction: null, type: 'comment' },
          ],
          rowCount: 2,
        };
      }
      return { rows: [], rowCount: 0 };
    });

    await runWithLocale('ru', () => runAgent(10, { prompt: 'Подготовь ответ', recordId: 55, viewer: VIEWER }));

    const actionsCall = mocks.query.mock.calls.find(([sql]) => String(sql).includes('FROM record_actions'));
    expect(String(actionsCall?.[0])).toContain("COALESCE(payload->>'draft', 'false') <> 'true'");
    const sentPrompt = (mocks.complete.mock.calls[0]?.[0] as { prompt: string }).prompt;
    expect(sentPrompt).toContain('Сообщение клиента: Вопрос клиента');
    expect(sentPrompt).toContain('Комментарий сотрудника: Заметка оператора');
  });
});
