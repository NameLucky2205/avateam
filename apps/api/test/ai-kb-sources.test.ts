import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../src/records.js';

const { chat, getRecord, getWikiPage, runMcpTool } = vi.hoisted(() => ({
  chat: vi.fn(),
  getRecord: vi.fn(),
  getWikiPage: vi.fn(),
  runMcpTool: vi.fn(),
}));

vi.mock('../src/ai/provider.js', async (original) => ({
  ...(await original<object>()),
  getAiProvider: () => ({ chat }),
}));

vi.mock('../src/records.js', async (original) => ({
  ...(await original<object>()),
  getRecord,
}));

vi.mock('../src/dev/wiki.js', async (original) => ({
  ...(await original<object>()),
  getPage: getWikiPage,
}));

vi.mock('../src/ai/chat-tools.js', async (original) => {
  const actual = await original<typeof import('../src/ai/chat-tools.js')>();
  return {
    ...actual,
    runChatTool: (name: string, args: Record<string, unknown>, viewer: Viewer) =>
      runMcpTool(name, args, viewer),
  };
});
vi.mock('../src/ai/assistant-invoke.js', async (original) => ({
  ...(await original<object>()),
  invokeAssistantTool: (name: string, args: Record<string, unknown>, viewer: Viewer) =>
    runMcpTool(name, args, viewer),
}));

import { chatToolDefs, isWriteTool } from '../src/ai/chat-tools.js';
import { collectReferences, mergeReferences } from '../src/ai/references.js';
import { chatToolOutput } from '../src/ai/chat-tool-output.js';
import { runAiAgent } from '../src/ai/agents.js';

const VIEWER: Viewer = { userId: 17, role: 'member', isStaff: true };

beforeEach(() => {
  vi.clearAllMocks();
  getRecord.mockResolvedValue(null);
  getWikiPage.mockResolvedValue(null);
});

describe('AI-ассистент: инструменты базы знаний и источники (#308)', () => {
  it('регистрирует wiki_search и wiki_get как читающие инструменты (isWriteTool === false)', () => {
    const names = chatToolDefs().map((t) => t.name);
    expect(names).toContain('wiki_search');
    expect(names).toContain('wiki_get');
    expect(isWriteTool('wiki_search')).toBe(false);
    expect(isWriteTool('wiki_get')).toBe(false);
  });

  it('извлекает источники статей из wiki_search и wiki_get без коллизии с id записей', () => {
    const fromWikiSearch = collectReferences('wiki_search', {
      space: 'all',
      count: 2,
      pages: [
        { id: 42, title: 'Регламент отпусков', space: 'wiki', kind: 'page' },
        { id: 91, title: 'Настройка ЭЦП', space: 'helpdesk', kind: 'page' },
      ],
    });
    expect(fromWikiSearch).toEqual([
      { id: 42, title: 'Регламент отпусков', objectTypeKey: 'wiki', statusName: 'Компания', kind: 'wiki', space: 'wiki' },
      { id: 91, title: 'Настройка ЭЦП', objectTypeKey: 'wiki', statusName: 'Поддержка', kind: 'wiki', space: 'helpdesk' },
    ]);

    const fromRecord = collectReferences('get_record', {
      id: 42, title: 'Задача #42', objectTypeKey: 'task', statusName: 'В работе',
    });

    const merged = mergeReferences([...fromRecord, ...fromWikiSearch]);
    expect(merged).toHaveLength(3);
    expect(merged.map((r) => `${r.kind ?? 'record'}:${r.id}`)).toEqual(['record:42', 'wiki:42', 'wiki:91']);
  });

  it('очищает HTML-разметку статьи в chatToolOutput для wiki_get', () => {
    const out = chatToolOutput('wiki_get', {
      id: 42,
      title: 'Регламент',
      space: 'wiki',
      kind: 'page',
      updatedAt: '2026-12-16T05:00:00.000Z',
      createdByName: 'Иван',
      blocks: [{ type: 'text', html: '<h2>Правило</h2><p>Согласуйте с руководителем.</p>' }],
    });
    const parsed = JSON.parse(out) as { title: string; content: string };
    expect(parsed.title).toBe('Регламент');
    expect(parsed.content).toContain('Правило');
    expect(parsed.content).toContain('Согласуйте с руководителем.');
    expect(parsed.content).not.toContain('<h2>');
  });

  it('передаёт правило «не нашёл» в system prompt и возвращает кликабельные источники БЗ', async () => {
    runMcpTool
      .mockResolvedValueOnce({
        space: 'wiki',
        count: 1,
        pages: [{ id: 42, title: 'Регламент отпусков', space: 'wiki', kind: 'page', matchedIn: 'title' }],
      })
      .mockResolvedValueOnce({
        id: 42,
        title: 'Регламент отпусков',
        space: 'wiki',
        kind: 'page',
        blocks: [{ type: 'text', html: '<p>Заявление подаётся за 14 дней.</p>' }],
      });

    chat
      .mockResolvedValueOnce({ text: '', toolCalls: [{ id: 'c1', name: 'wiki_search', arguments: { query: 'отпуск' } }] })
      .mockResolvedValueOnce({ text: '', toolCalls: [{ id: 'c2', name: 'wiki_get', arguments: { pageId: 42 } }] })
      .mockResolvedValueOnce({ text: 'По статье «Регламент отпусков» заявление подаётся за 14 дней.' });

    const res = await runAiAgent('За сколько дней подавать заявление на отпуск?', VIEWER);

    const systemPrompt = String(chat.mock.calls[0]?.[0]?.messages?.[0]?.content ?? '');
    expect(systemPrompt).toContain('не нашёл');
    expect(systemPrompt).toContain('wiki_search');
    expect(runMcpTool).toHaveBeenCalledWith('wiki_search', { query: 'отпуск' }, VIEWER);
    expect(runMcpTool).toHaveBeenCalledWith('wiki_get', { pageId: 42 }, VIEWER);
    expect(res.references).toEqual([
      { id: 42, title: 'Регламент отпусков', objectTypeKey: 'wiki', statusName: 'Компания', kind: 'wiki', space: 'wiki' },
    ]);
  });

  it('не перечитывает и не накручивает просмотры статьи БЗ из истории диалога', async () => {
    chat.mockResolvedValueOnce({ text: 'Не нашёл доступной статьи по этому вопросу.' });

    const res = await runAiAgent('А где это написано?', VIEWER, {
      history: [
        {
          role: 'assistant',
          content: 'По статье «Секрет»...',
          references: [{ id: 77, title: 'Секрет', objectTypeKey: 'wiki', statusName: 'Поддержка', kind: 'wiki', space: 'helpdesk' }],
        },
      ],
    });

    expect(getWikiPage).not.toHaveBeenCalled();
    expect(res.references).toBeUndefined();
  });
});
