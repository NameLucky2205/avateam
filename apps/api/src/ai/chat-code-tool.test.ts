import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpTool } from '../mcp/args.js';
import type { Viewer } from '../records.js';

const { toolHandlers } = vi.hoisted(() => ({
  toolHandlers: new Map<string, McpTool>(),
}));

vi.mock('../mcp/tools.js', () => ({
  findTool: (name: string) => toolHandlers.get(name) ?? null,
}));

import {
  CHAT_ANALYSIS_READ_TOOLS,
  CHAT_ANALYSIS_TOOL_DEF,
  CHAT_ANALYSIS_TOOL_NAME,
  runChatAnalysisTool,
} from './chat-code-tool.js';

const VIEWER: Viewer = { userId: 42, role: 'member', isStaff: true };

beforeEach(() => {
  toolHandlers.clear();
});

function registerMockTool(
  name: string,
  handler: McpTool['handler'],
  inputSchema: McpTool['inputSchema'] = { type: 'object', properties: {} },
): ReturnType<typeof vi.fn> {
  const fn = vi.fn(handler);
  toolHandlers.set(name, {
    name,
    description: `mock ${name}`,
    inputSchema,
    handler: fn,
  });
  return fn;
}

describe('Read-only аналитический инструмент run_analysis (chat-code-tool)', () => {
  it('экспортирует корректную схему инструмента и белый список только из read-only инструментов', () => {
    expect(CHAT_ANALYSIS_TOOL_NAME).toBe('run_analysis');
    expect(CHAT_ANALYSIS_TOOL_DEF.name).toBe('run_analysis');
    expect(CHAT_ANALYSIS_TOOL_DEF.description).toContain('erp.call');
    expect(CHAT_ANALYSIS_TOOL_DEF.parameters).toMatchObject({
      type: 'object',
      required: ['code'],
    });
    expect(CHAT_ANALYSIS_READ_TOOLS).not.toContain('run_analysis');
    expect(CHAT_ANALYSIS_READ_TOOLS).not.toContain('create_record');
    expect(CHAT_ANALYSIS_READ_TOOLS).not.toContain('update_record');
    expect(CHAT_ANALYSIS_READ_TOOLS).not.toContain('add_comment');
    expect(CHAT_ANALYSIS_READ_TOOLS).not.toContain('set_status');
  });

  it('выполняет многошаговую аналитику под viewer, нормализует аргументы и собирает RecordReference из всех вызовов', async () => {
    const listRecords = registerMockTool('list_records', async () => ([
      { id: 101, title: 'Сделка Альфа', objectTypeKey: 'deal', statusName: 'В работе', amount: 120000, ownerId: 1 },
      { id: 102, title: 'Сделка Бета', objectTypeKey: 'deal', statusName: 'Выиграна', amount: 300000, ownerId: 2 },
      { id: 103, title: 'Сделка Гамма', objectTypeKey: 'deal', statusName: 'В работе', amount: 80000, ownerId: 1 },
    ]));
    const getRecord = registerMockTool(
      'get_record',
      async (args) => ({ id: (args as { id: number }).id, title: 'Сделка Бета', objectTypeKey: 'deal', statusName: 'Выиграна' }),
      { type: 'object', properties: { id: { type: 'integer' } } },
    );
    const wikiSearch = registerMockTool('wiki_search', async () => ({
      pages: [{ id: 77, title: 'Регламент продаж', space: 'wiki', kind: 'page' }],
    }));

    const res = await runChatAnalysisTool(
      {
        purpose: 'Посчитать сумму сделок по статусам',
        code: `
          const deals = await erp.call('list_records', { objectTypeKey: 'deal' });
          const top = deals.reduce((a, b) => (b.amount > a.amount ? b : a));
          const detail = await erp.call('get_record', { id: String(top.id) });
          const kb = await erp.call('wiki_search', { query: 'продажи' });
          console.log('Всего сделок:', deals.length);
          const byStatus = {};
          for (const d of deals) {
            byStatus[d.statusName] = (byStatus[d.statusName] || 0) + d.amount;
          }
          return { total: deals.length, byStatus, topId: detail.id, kbCount: kb.pages.length };
        `,
      },
      VIEWER,
    );

    expect(res.output.result).toEqual({
      total: 3,
      byStatus: { 'В работе': 200000, 'Выиграна': 300000 },
      topId: 102,
      kbCount: 1,
    });
    expect(res.output.logs).toEqual(['Всего сделок: 3']);
    expect(res.output.stats.callsCount).toBe(3);
    expect(res.output.stats.durationMs).toBeGreaterThanOrEqual(0);

    // viewer передан во все внутренние вызовы; аргумент id нормализован в число
    expect(listRecords).toHaveBeenCalledWith({ objectTypeKey: 'deal' }, VIEWER);
    expect(getRecord).toHaveBeenCalledWith({ id: 102 }, VIEWER);
    expect(wikiSearch).toHaveBeenCalledWith({ query: 'продажи' }, VIEWER);

    // Ссылки собраны из всех вызовов и дедуплицированы (102 не дублируется)
    expect(res.references).toEqual([
      { id: 101, title: 'Сделка Альфа', objectTypeKey: 'deal', statusName: 'В работе' },
      { id: 102, title: 'Сделка Бета', objectTypeKey: 'deal', statusName: 'Выиграна' },
      { id: 103, title: 'Сделка Гамма', objectTypeKey: 'deal', statusName: 'В работе' },
      { id: 77, title: 'Регламент продаж', objectTypeKey: 'wiki', statusName: 'Компания', kind: 'wiki', space: 'wiki' },
    ]);
  });

  it('строго запрещает пишущие инструменты и рекурсивный вызов run_analysis с 403', async () => {
    const createRecord = registerMockTool('create_record', async () => ({ id: 999 }));
    const setStatus = registerMockTool('set_status', async () => ({ ok: true }));
    const logTokens = registerMockTool('log_tokens', async () => ({ ok: true }));

    for (const forbidden of ['create_record', 'set_status', 'add_comment', 'run_analysis', 'log_tokens']) {
      await expect(
        runChatAnalysisTool({ code: `return await erp.call('${forbidden}', {});` }, VIEWER),
      ).rejects.toMatchObject({
        status: 403,
        message: 'В аналитическом коде доступны только инструменты чтения',
      });
    }

    expect(createRecord).not.toHaveBeenCalled();
    expect(setStatus).not.toHaveBeenCalled();
    expect(logTokens).not.toHaveBeenCalled();
  });

  it('не даёт обойти запрет записи через try/catch внутри скрипта', async () => {
    const createRecord = registerMockTool('create_record', async () => ({ id: 999 }));

    const res = await runChatAnalysisTool(
      {
        code: `
          let msg = null;
          try {
            await erp.call('create_record', { objectTypeKey: 'task', title: 'Взлом' });
          } catch (e) {
            msg = e.message;
          }
          return { msg, tools: erp.tools };
        `,
      },
      VIEWER,
    );

    expect(res.output.result).toMatchObject({
      msg: 'В аналитическом коде доступны только инструменты чтения',
    });
    expect(createRecord).not.toHaveBeenCalled();
  });

  it('соблюдает лимиты: пустой код (400), maxToolCalls = 15 и maxResultBytes = 16 КБ (413)', async () => {
    await expect(runChatAnalysisTool({ code: '   ' }, VIEWER)).rejects.toMatchObject({
      status: 400,
    });

    const listUsers = registerMockTool('list_users', async () => ({ users: [] }));
    await expect(
      runChatAnalysisTool(
        {
          code: `
            for (let i = 0; i < 16; i++) {
              await erp.call('list_users', {});
            }
            return 'done';
          `,
        },
        VIEWER,
      ),
    ).rejects.toThrow(/Превышен лимит вызовов/);
    expect(listUsers).toHaveBeenCalledTimes(15);

    await expect(
      runChatAnalysisTool({ code: 'return "x".repeat(20 * 1024);' }, VIEWER),
    ).rejects.toMatchObject({
      status: 413,
      code: 'sandbox_result_too_large',
    });
  });
});
