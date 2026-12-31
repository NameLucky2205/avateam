import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpTool } from '../mcp/args.js';
import type { Viewer } from '../records.js';
import type { ChatMessage } from './provider.js';

const { chat, getRecord, getWikiPage, runMcpTool, mcpToolMap } = vi.hoisted(() => ({
  chat: vi.fn(),
  getRecord: vi.fn(),
  getWikiPage: vi.fn(),
  runMcpTool: vi.fn(),
  mcpToolMap: new Map<string, McpTool>(),
}));

vi.mock('./provider.js', async (original) => ({
  ...(await original<object>()),
  getAiProvider: () => ({ chat }),
}));

vi.mock('../records.js', async (original) => ({
  ...(await original<object>()),
  getRecord,
}));

vi.mock('../dev/wiki.js', async (original) => ({
  ...(await original<object>()),
  getPage: getWikiPage,
}));

vi.mock('../mcp/tools.js', async (original) => {
  const actual = await original<typeof import('../mcp/tools.js')>();
  return {
    ...actual,
    findTool: (name: string) => mcpToolMap.get(name) ?? actual.findTool(name),
  };
});

vi.mock('./chat-tools.js', async (original) => {
  const actual = await original<typeof import('./chat-tools.js')>();
  return {
    ...actual,
    runChatTool: (name: string, args: Record<string, unknown>, viewer: Viewer) =>
      runMcpTool(name, args, viewer),
  };
});
vi.mock('./assistant-invoke.js', async (original) => ({
  ...(await original<object>()),
  invokeAssistantTool: (name: string, args: Record<string, unknown>, viewer: Viewer) =>
    runMcpTool(name, args, viewer),
}));

vi.mock('./assistant-invoke.js', async (original) => {
  const actual = await original<typeof import('./assistant-invoke.js')>();
  return {
    ...actual,
    invokeAssistantTool: (name: string, args: Record<string, unknown>, viewer: Viewer) =>
      runMcpTool(name, args, viewer),
  };
});

import { chatToolDefs, findChatTool, isWriteTool } from './chat-tools.js';
import { CHAT_ANALYSIS_TOOL_NAME } from './chat-code-tool.js';
import { aiRouter, runAiAgent } from './agents.js';
import express from 'express';
import type { Server } from 'node:http';

const VIEWER: Viewer = { userId: 21, role: 'member', isStaff: true };

beforeEach(() => {
  vi.clearAllMocks();
  mcpToolMap.clear();
  getRecord.mockResolvedValue(null);
  getWikiPage.mockResolvedValue(null);
});

describe('AI-ассистент: Stage 2 (run_analysis + маскировщик ПДн 152-ФЗ)', () => {
  it('регистрирует run_analysis как читающий инструмент, но НЕ допускает его в findChatTool (/api/ai/act)', () => {
    const names = chatToolDefs().map((t) => t.name);
    expect(names).toContain(CHAT_ANALYSIS_TOOL_NAME);
    expect(isWriteTool(CHAT_ANALYSIS_TOOL_NAME)).toBe(false);
    expect(findChatTool(CHAT_ANALYSIS_TOOL_NAME)).toBeUndefined();
  });

  it('маскирует ПДн из ответов инструментов до отправки в LLM и восстанавливает их в ответе и ProposedAction', async () => {
    const sentSnapshots: ChatMessage[][] = [];

    runMcpTool.mockResolvedValueOnce({
      id: 501,
      title: 'ООО «Альфа»',
      objectTypeKey: 'contact',
      statusName: 'Активен',
      data: {
        email: 'director@alfa.ru',
        phone: '+7 (999) 123-45-67',
        inn: '7707083893',
        rs: '40702810900000012345',
      },
    });

    chat
      .mockImplementationOnce(async ({ messages }: { messages: ChatMessage[] }) => {
        sentSnapshots.push(structuredClone(messages));
        return {
          text: '',
          toolCalls: [{ id: 'tc1', name: 'get_record', arguments: { id: 501 } }],
        };
      })
      .mockImplementationOnce(async ({ messages }: { messages: ChatMessage[] }) => {
        sentSnapshots.push(structuredClone(messages));
        return {
          text: 'Подготовил комментарий для [EMAIL_1] (тел. [PHONE_1], ИНН [INN_1], р/с [ACCOUNT_1]).',
          toolCalls: [
            {
              id: 'tc2',
              name: 'add_comment',
              arguments: {
                recordId: 501,
                text: 'Отправить акт на [EMAIL_1], контакт [PHONE_1], ИНН [INN_1]',
              },
            },
          ],
        };
      });

    const result = await runAiAgent('Подготовь комментарий с контактами клиента #501', VIEWER);

    // Вторая итерация к LLM не содержит ни одного реального ПДн!
    const toolMsg = sentSnapshots[1]?.find((m) => m.role === 'tool')?.content ?? '';
    expect(toolMsg).toContain('[EMAIL_1]');
    expect(toolMsg).toContain('[PHONE_1]');
    expect(toolMsg).toContain('[INN_1]');
    expect(toolMsg).toContain('[ACCOUNT_1]');
    expect(toolMsg).not.toContain('director@alfa.ru');
    expect(toolMsg).not.toContain('+7 (999) 123-45-67');
    expect(toolMsg).not.toContain('7707083893');
    expect(toolMsg).not.toContain('40702810900000012345');

    // Авторизованный viewer получает полностью восстановленный текст, args и title действия
    expect(result.text).toContain('director@alfa.ru');
    expect(result.text).toContain('+7 (999) 123-45-67');
    expect(result.text).toContain('7707083893');
    expect(result.text).toContain('40702810900000012345');
    expect(result.actions).toHaveLength(1);
    expect(result.actions?.[0]?.args).toMatchObject({
      recordId: 501,
      text: 'Отправить акт на director@alfa.ru, контакт +7 (999) 123-45-67, ИНН 7707083893',
    });
    expect(result.actions?.[0]?.title).toContain('director@alfa.ru');
    expect(result.piiRedactedCount).toBe(4);
    expect(result.references?.[0]?.id).toBe(501);
  });

  it('маскирует ПДн из вопроса пользователя перед LLM, но передаёт реальное значение в локальный поиск', async () => {
    const sentSnapshots: ChatMessage[][] = [];

    runMcpTool.mockResolvedValueOnce({
      data: [
        { id: 777, title: 'Иван Петров', objectTypeKey: 'contact', statusName: null, email: 'ivan@corp.ru' },
      ],
    });

    chat
      .mockImplementationOnce(async ({ messages }: { messages: ChatMessage[] }) => {
        sentSnapshots.push(structuredClone(messages));
        return {
          text: '',
          toolCalls: [{ id: 'tc1', name: 'search_records', arguments: { query: '[EMAIL_1]' } }],
        };
      })
      .mockImplementationOnce(async ({ messages }: { messages: ChatMessage[] }) => {
        sentSnapshots.push(structuredClone(messages));
        return { text: 'Найден контакт #777 с почтой [EMAIL_1].' };
      });

    const result = await runAiAgent('Найди клиента ivan@corp.ru', VIEWER);

    // LLM видит только [EMAIL_1] и в вопросе, и в ответе инструмента
    const firstUser = sentSnapshots[0]?.find((m) => m.role === 'user')?.content ?? '';
    expect(firstUser).toBe('Найди клиента [EMAIL_1]');
    const toolMsg = sentSnapshots[1]?.find((m) => m.role === 'tool')?.content ?? '';
    expect(toolMsg).toContain('[EMAIL_1]');
    expect(toolMsg).not.toContain('ivan@corp.ru');

    // Локальный инструмент поиска получил настоящий email!
    expect(runMcpTool).toHaveBeenCalledWith('search_records', { query: 'ivan@corp.ru' }, VIEWER);

    // Итоговый ответ восстановлен и содержит счётчик уникальных ПДн = 1
    expect(result.text).toBe('Найден контакт #777 с почтой ivan@corp.ru.');
    expect(result.piiRedactedCount).toBe(1);
  });

  it('выполняет run_analysis в QuickJS-песочнице, маскирует его вывод, сохраняет ссылки и упоминает run_analysis в system prompt', async () => {
    const sentSnapshots: ChatMessage[][] = [];

    mcpToolMap.set('list_records', {
      name: 'list_records',
      description: 'mock list_records',
      inputSchema: { type: 'object', properties: { objectTypeKey: { type: 'string' } } },
      handler: async () => ([
        { id: 801, title: 'Контакт 1', objectTypeKey: 'contact', statusName: 'Активен', email: 'one@client.ru', amount: 100000 },
        { id: 802, title: 'Контакт 2', objectTypeKey: 'contact', statusName: 'Активен', email: 'two@client.ru', amount: 250000 },
      ]),
    });

    chat
      .mockImplementationOnce(async ({ messages }: { messages: ChatMessage[] }) => {
        sentSnapshots.push(structuredClone(messages));
        return {
          text: '',
          toolCalls: [
            {
              id: 'analysis-1',
              name: CHAT_ANALYSIS_TOOL_NAME,
              arguments: {
                purpose: 'Суммировать сделки и вернуть лидера',
                code: `
                  const items = await erp.call('list_records', { objectTypeKey: 'contact' });
                  const total = items.reduce((s, r) => s + r.amount, 0);
                  const top = items.reduce((a, b) => (b.amount > a.amount ? b : a));
                  console.log('Лидер:', top.email);
                  return { count: items.length, total, topId: top.id, topEmail: top.email };
                `,
              },
            },
          ],
        };
      })
      .mockImplementationOnce(async ({ messages }: { messages: ChatMessage[] }) => {
        sentSnapshots.push(structuredClone(messages));
        return { text: 'Всего 2 контакта на 350000. Лидер #802: [EMAIL_1].' };
      });

    const result = await runAiAgent('Посчитай итоги по контактам', VIEWER);

    // System prompt инструктирует о run_analysis
    const sys = sentSnapshots[0]?.[0]?.content ?? '';
    expect(sys).toContain('run_analysis');

    // Вывод run_analysis (и result, и logs) пришёл к LLM с замаскированным email
    const toolContent = sentSnapshots[1]?.find((m) => m.role === 'tool')?.content ?? '';
    expect(toolContent).toContain('[EMAIL_1]');
    expect(toolContent).not.toContain('two@client.ru');
    expect(toolContent).toContain('"total":350000');

    // Ответ восстановлен и несёт кликабельные ссылки из внутреннего erp.call
    expect(result.text).toBe('Всего 2 контакта на 350000. Лидер #802: two@client.ru.');
    expect(result.piiRedactedCount).toBe(1);
    expect(result.references?.map((r) => r.id)).toEqual([801, 802]);
  });

  it('не падает и возвращает модели ошибку, если скрипт run_analysis попытался вызвать пишущий инструмент', async () => {
    const sentSnapshots: ChatMessage[][] = [];

    chat
      .mockImplementationOnce(async () => ({
        text: '',
        toolCalls: [
          {
            id: 'bad-analysis',
            name: CHAT_ANALYSIS_TOOL_NAME,
            arguments: {
              code: `await erp.call('create_record', { objectTypeKey: 'task', title: 'Нельзя' }); return 'ok';`,
            },
          },
        ],
      }))
      .mockImplementationOnce(async ({ messages }: { messages: ChatMessage[] }) => {
        sentSnapshots.push(structuredClone(messages));
        return { text: 'Для создания задачи нужно ваше подтверждение.' };
      });

    const result = await runAiAgent('Создай задачу через анализ', VIEWER);
    const toolContent = sentSnapshots[0]?.find((m) => m.role === 'tool')?.content ?? '';
    expect(toolContent).toContain('В аналитическом коде доступны только инструменты чтения');
    expect(result.text).toBe('Для создания задачи нужно ваше подтверждение.');
    expect(result.piiRedactedCount).toBeUndefined();
  });

  it('поддерживает отключение маскировки через opts.redactPii = false', async () => {
    const sentSnapshots: ChatMessage[][] = [];
    runMcpTool.mockResolvedValueOnce({ id: 1, title: 'К', email: 'raw@example.com' });

    chat
      .mockImplementationOnce(async () => ({
        text: '',
        toolCalls: [{ id: 'c1', name: 'get_record', arguments: { id: 1 } }],
      }))
      .mockImplementationOnce(async ({ messages }: { messages: ChatMessage[] }) => {
        sentSnapshots.push(structuredClone(messages));
        return { text: 'Email: raw@example.com' };
      });

    const result = await runAiAgent('Покажи контакт', VIEWER, { redactPii: false });
    const toolContent = sentSnapshots[0]?.find((m) => m.role === 'tool')?.content ?? '';
    expect(toolContent).toContain('raw@example.com');
    expect(result.piiRedactedCount).toBeUndefined();
  });

  it('не вызывает getWikiPage (не накручивает view_count) для прошлых ссылок вики в истории чата', async () => {
    chat.mockResolvedValueOnce({ text: 'Уточните вопрос по статье.' });
    const res = await runAiAgent('А где это написано?', VIEWER, {
      history: [
        {
          role: 'assistant',
          content: 'По статье «Регламент»...',
          references: [{ id: 77, title: 'Регламент', objectTypeKey: 'wiki', statusName: 'Компания', kind: 'wiki', space: 'wiki' }],
        },
      ],
    });
    expect(getWikiPage).not.toHaveBeenCalled();
    expect(res.references).toBeUndefined();
  });

  it('перехватывает ошибки валидации Zod при пишущем вызове и возвращает их в цикл LLM вместо падения', async () => {
    const sentSnapshots: ChatMessage[][] = [];
    chat
      .mockImplementationOnce(async () => ({
        text: '',
        toolCalls: [{ id: 'bad-write', name: 'create_record', arguments: { objectTypeKey: 'task', title: '', unknownField: 1 } }],
      }))
      .mockImplementationOnce(async ({ messages }: { messages: ChatMessage[] }) => {
        sentSnapshots.push(structuredClone(messages));
        return { text: 'Укажите корректное название задачи.' };
      });

    const result = await runAiAgent('Создай задачу без названия', VIEWER);
    expect(result.text).toBe('Укажите корректное название задачи.');
    const toolMsg = sentSnapshots[0]?.find((m) => m.role === 'tool')?.content ?? '';
    expect(toolMsg).toContain('"error"');
  });

  it('возвращает 404 на невалидные :id в маршрутах aiRouter вместо 500 22P02', async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = { userId: 1, accountId: 1, role: 'owner', login: 'admin', isStaff: true } as never;
      next();
    });
    app.use('/api', aiRouter);
    let srv!: Server;
    await new Promise<void>((resolve) => { srv = app.listen(0, '127.0.0.1', resolve); });
    const addr = srv.address();
    const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    try {
      for (const [method, path] of [
        ['GET', '/api/ai/agents/abc'],
        ['POST', '/api/ai/agents/abc/run'],
        ['PATCH', '/api/ai/agents/0'],
        ['DELETE', '/api/ai/agents/-5'],
        ['POST', '/api/ai/agents/1.5/sources'],
        ['DELETE', '/api/ai/sources/not-an-id'],
        ['GET', '/api/ai/chats/abc'],
        ['PATCH', '/api/ai/chats/abc'],
        ['DELETE', '/api/ai/chats/abc'],
      ] as const) {
        const res = await fetch(`${base}${path}`, {
          method,
          headers: { 'content-type': 'application/json' },
          ...(method !== 'GET' && method !== 'DELETE' ? { body: JSON.stringify({ prompt: 'hi', title: 't', name: 'n' }) } : {}),
        });
        expect(res.status, `${method} ${path}`).toBe(404);
      }
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
