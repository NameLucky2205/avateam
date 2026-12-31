
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProviderFromConnection, getAiProvider } from '../src/ai/provider.js';
import { profileForKind, YAR_ERP_TOOLS, YAR_ERP_SYSTEM_PROMPT } from '../src/ai/model-profiles.js';
import { formatYarDate, formatYarToolResult, isYarTool } from '../src/ai/yar-tools.js';

const tools = [{ name: 'get_record', description: 'read', parameters: { type: 'object', properties: { id: { type: 'integer' } } } }];

function stubChat(message: Record<string, unknown>, usage?: Record<string, number>) {
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string | URL, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    return new Response(JSON.stringify({ choices: [{ message }], ...(usage ? { usage } : {}) }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }));
  return sent;
}

describe('адаптер YAR_ERP (#785)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('тело запроса к YAR содержит enable_thinking:false и tools', async () => {
    const sent = stubChat({ content: 'ок' });
    const provider = createProviderFromConnection({
      kind: 'openai-compatible', registryKind: 'yar', apiKey: 'k',
      baseUrl: 'https://1.1.1.1/v1', model: 'yar-erp', toolMode: 'native', enableThinking: true,
    });
    const result = await provider.chat({
      messages: [{ role: 'user', content: 'Найди задачу' }],
      tools,
    });
    expect(sent[0]?.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(Array.isArray(sent[0]?.tools)).toBe(true);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('структурные и текстовые вызовы разбираются одинаково', async () => {
    const provider = createProviderFromConnection({
      kind: 'openai-compatible', registryKind: 'yar', apiKey: 'k',
      baseUrl: 'https://1.1.1.1/v1', model: 'yar-erp', toolMode: 'native',
    });
    stubChat({
      content: '',
      tool_calls: [{ id: 'c1', function: { name: 'get_record', arguments: '{"id":7}' } }],
    }, { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 });
    const structural = await provider.chat({ messages: [{ role: 'user', content: 'x' }], tools });

    stubChat({ content: '<tool_call>{"name":"get_record","arguments":{"id":7}}</tool_call>' });
    const textual = await provider.chat({ messages: [{ role: 'user', content: 'x' }], tools });

    expect(structural.toolCalls?.map((c) => ({ name: c.name, arguments: c.arguments }))).toEqual([
      { name: 'get_record', arguments: { id: 7 } },
    ]);
    expect(textual.toolCalls?.map((c) => ({ name: c.name, arguments: c.arguments }))).toEqual(
      structural.toolCalls?.map((c) => ({ name: c.name, arguments: c.arguments })),
    );
    expect(structural.usage).toEqual({ promptTokens: 10, completionTokens: 4, totalTokens: 14 });
  });

  it('профиль YAR отдаёт ровно 19 инструментов и дословную системную инструкцию', () => {
    const profile = profileForKind('yar');
    expect(profile.tools).toHaveLength(19);
    expect(profile.tools?.map((t) => t.name)).toEqual(YAR_ERP_TOOLS.map((t) => t.name));
    expect(new Set(profile.tools?.map((t) => t.name)).size).toBe(19);
    expect(profile.systemPrompt).toBe(YAR_ERP_SYSTEM_PROMPT);
    expect(YAR_ERP_SYSTEM_PROMPT.startsWith('Ты YAR ERP, русскоязычный помощник AVATEAM (TeamERP).')).toBe(true);
    expect(YAR_ERP_SYSTEM_PROMPT.endsWith('Используй часовой пояс Asia/Yakutsk (UTC+9).')).toBe(true);
    expect(profileForKind('pantheon').tools).toBeNull();
    expect(isYarTool('place_on_board')).toBe(false);
    expect(isYarTool('get_deal_funnel')).toBe(true);
  });

  it('даты результата YAR — ISO 8601 с offset до минут, id числами', () => {
    expect(formatYarDate('2026-12-30T03:00:00.000Z')).toBe('2026-12-30T12:00+09:00');
    expect(formatYarDate('2026-12-30')).toBe('2026-12-30');
    expect(formatYarToolResult({ id: '42', dueAt: '2026-12-30T03:00:00Z' })).toEqual({
      id: 42, dueAt: '2026-12-30T12:00+09:00',
    });
  });

  it('пустой ключ боевого провайдера — ошибка настройки, а не мок', async () => {
    const provider = createProviderFromConnection({
      kind: 'openai-compatible', registryKind: 'yar', apiKey: '  ',
      baseUrl: 'https://1.1.1.1/v1', model: 'yar-erp',
    });
    await expect(provider.chat({ messages: [{ role: 'user', content: 'x' }] })).rejects.toThrow(/без ключа/);

    vi.stubEnv('AI_PROVIDER', 'openai-compatible');
    vi.stubEnv('AI_API_KEY', '');
    const envProvider = getAiProvider();
    await expect(envProvider.chat({ messages: [{ role: 'user', content: 'x' }] })).rejects.toThrow(/без ключа/);
  });

  it('model и temperature из вызова доходят до тела запроса (#624)', async () => {
    const sent = stubChat({ content: 'ок' });
    const provider = createProviderFromConnection({
      kind: 'openai-compatible', registryKind: 'openai-compatible', apiKey: 'k',
      baseUrl: 'https://1.1.1.1/v1', model: 'provider-model', temperature: 0.1,
    });
    await provider.chat({ messages: [{ role: 'user', content: 'x' }], model: 'agent-model', temperature: 0.9 });
    expect(sent[0]?.model).toBe('agent-model');
    expect(sent[0]?.temperature).toBe(0.9);
  });
});
