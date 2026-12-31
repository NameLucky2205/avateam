import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTextToolCalls } from '../src/ai/tool-calls.js';
import { createProviderFromConnection, type ChatMessage } from '../src/ai/provider.js';
import { YAR_ERP_SYSTEM_PROMPT, YAR_ERP_TOOLS } from '../src/ai/model-profiles.js';
import { boundedHistory, boundedYarHistory } from '../src/ai/chat-context.js';
import {
  fitYarContext, yarMaxTokens, yarMessageTokens, truncateYarToolOutput, YarContextError,
  estimateYarTokens, yarContextTokens, yarHistoryTokenLimit, yarToolsTokens,
  YAR_CONTEXT_TOKENS, YAR_ANSWER_TOKENS, YAR_CONTEXT_MARGIN, YAR_HISTORY_TOKENS,
  YAR_HISTORY_TOKENS_SMALL, YAR_TOOL_OUTPUT_CHARS,
} from '../src/ai/yar-adapter.js';

const tools = [{
  name: 'create_record',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      amount: { type: 'number' },
      enabled: { type: 'boolean' },
      title: { type: 'string' },
      data: { type: 'object' },
      assigneeIds: { type: 'array' },
      optional: { type: ['integer', 'null'] },
    },
  },
}];

const xml = [
  '<function=create_record>',
  '<parameter=id>\n42\n</parameter>',
  '<parameter=amount>3.5</parameter>',
  '<parameter=enabled>false</parameter>',
  '<parameter=title>[42]</parameter>',
  '<parameter=data>{"priority":2}</parameter>',
  '<parameter=assigneeIds>[17,18]</parameter>',
  '</function>',
].join('\n');

describe('YAR V.3: JSON и XML qwen3_coder', () => {
  it('JSON внутри tool_call сохраняет типы', () => {
    const raw = '<tool_call>{"name":"create_record","arguments":{"id":42,"title":"QA-TEST"}}</tool_call>';
    expect(parseTextToolCalls(raw, tools).calls).toEqual([
      { name: 'create_record', arguments: { id: 42, title: 'QA-TEST' } },
    ]);
  });

  it.each([xml, '<tool_call>\n' + xml + '\n</tool_call>'])('типизирует XML с обёрткой и без неё: %s', (raw) => {
    expect(parseTextToolCalls('Сейчас проверю.\n' + raw, tools)).toEqual({
      calls: [{
        name: 'create_record',
        arguments: { id: 42, amount: 3.5, enabled: false, title: '[42]', data: { priority: 2 }, assigneeIds: [17, 18] },
      }],
      text: 'Сейчас проверю.',
    });
  });

  it('без схемы все XML-значения остаются строками', () => {
    expect(parseTextToolCalls(xml).calls[0]?.arguments).toEqual({
      id: '42', amount: '3.5', enabled: 'false', title: '[42]', data: '{"priority":2}', assigneeIds: '[17,18]',
    });
  });

  it('при ошибке преобразования оставляет строку', () => {
    const raw = '<function=create_record>'
      + '<parameter=id>42abc</parameter><parameter=amount>1,5</parameter>'
      + '<parameter=enabled>yes</parameter><parameter=data>{bad}</parameter>'
      + '<parameter=assigneeIds>{"a":1}</parameter><parameter=optional>null</parameter>'
      + '<parameter=unknown>7</parameter></function>';
    expect(parseTextToolCalls(raw, tools).calls[0]?.arguments).toEqual({
      id: '42abc', amount: '1,5', enabled: 'yes', data: '{bad}', assigneeIds: '{"a":1}', optional: null, unknown: '7',
    });
  });

  it('сохраняет порядок нескольких вызовов смешанных форматов', () => {
    const raw = '<function=get_record><parameter=id>1</parameter></function>\n'
      + '<tool_call><function=get_record><parameter=id>2</parameter></function></tool_call>\n'
      + '<tool_call>{"name":"get_record","arguments":{"id":3}}</tool_call>\n'
      + '<function=get_record><parameter=id>4</parameter></function>';
    const parsed = parseTextToolCalls(raw, YAR_ERP_TOOLS);
    expect(parsed.calls.map((c) => c.arguments.id)).toEqual([1, 2, 3, 4]);
    expect(parsed.text).toBe('');
  });

  it('разбирает несколько функций в одном блоке и незавершённый вызов', () => {
    const raw = '<tool_call><function=list_users></function><function=my_tasks><parameter=limit>2</parameter></function></tool_call>'
      + '<function=get_record><parameter=id>5';
    expect(parseTextToolCalls(raw, YAR_ERP_TOOLS).calls).toEqual([
      { name: 'list_users', arguments: {} },
      { name: 'my_tasks', arguments: { limit: 2 } },
      { name: 'get_record', arguments: { id: 5 } },
    ]);
  });
});

const wrappedTools = YAR_ERP_TOOLS.map((t) => ({
  type: 'function',
  function: { name: t.name, description: t.description, parameters: t.parameters },
}));

function used(messages: ChatMessage[], toolsValue: unknown, answer: number): number {
  return messages.reduce((n, m) => n + yarMessageTokens(m), 0)
    + yarToolsTokens(toolsValue)
    + yarMaxTokens(answer) + YAR_CONTEXT_MARGIN;
}

function historyTokens(messages: ChatMessage[]): number {
  let lastUser = messages.length - 1;
  while (lastUser >= 0 && messages[lastUser]!.role !== 'user') lastUser--;
  return messages.slice(0, lastUser)
    .filter((m) => m.role !== 'system')
    .reduce((n, m) => n + yarMessageTokens(m), 0);
}

describe('YAR: окно контекста и оценка токенов', () => {
  it('профиль YAR по умолчанию — 8192, настройка провайдера переопределяет окно', () => {
    expect(YAR_CONTEXT_TOKENS).toBe(8192);
    expect(yarContextTokens()).toBe(8192);
    expect(yarContextTokens({})).toBe(8192);
    expect(yarContextTokens({ contextTokens: 4096 })).toBe(4096);
    expect(yarContextTokens({ contextTokens: 0 })).toBe(8192);
    expect(yarHistoryTokenLimit(8192)).toBe(YAR_HISTORY_TOKENS);
    expect(yarHistoryTokenLimit(16384)).toBe(YAR_HISTORY_TOKENS);
    expect(yarHistoryTokenLimit(4096)).toBe(YAR_HISTORY_TOKENS_SMALL);
    expect(yarHistoryTokenLimit(6144)).toBe(2250);
  });

  it('19 схем инструментов оцениваются в пределах ±10% от 1801 токена токенизатора Qwen', () => {
    const estimate = estimateYarTokens(JSON.stringify(wrappedTools));
    expect(estimate).toBeGreaterThanOrEqual(1801 * 0.9);
    expect(estimate).toBeLessThanOrEqual(1801 * 1.1);
    // Кириллица считается плотнее латиницы и JSON.
    expect(estimateYarTokens('я'.repeat(1000))).toBe(400);
    expect(estimateYarTokens('a'.repeat(1000))).toBeLessThan(400);
  });
});

describe('YAR: контекст 8192 и 4096 токенов', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([[8192, 3000], [4096, 1500]])('ограничивает историю YAR по токенам при окне %i, не меняя историю других моделей', (context, limit) => {
    const input = Array.from({ length: 40 }, (_, i) => ({
      role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant',
      content: String(i) + 'я'.repeat(300) + ' latin '.repeat(20),
    }));
    const yar = boundedYarHistory(input, context);
    expect(yar.length).toBeGreaterThan(0);
    const tokens = yar.reduce((n, m) => n + estimateYarTokens(m.content) + 4, 0);
    expect(tokens).toBeLessThanOrEqual(limit);
    expect(tokens).toBeGreaterThan(limit * 0.8);
    // Сохраняются последние реплики.
    expect(yar[yar.length - 1]!.content.startsWith('39')).toBe(true);
    expect(boundedHistory(input).reduce((n, m) => n + m.content.length, 0)).toBeGreaterThan(6000);
  });

  it('обычный диалог с полной историей помещается без сокращения', () => {
    const messages: ChatMessage[] = [
      { role: 'system', content: YAR_ERP_SYSTEM_PROMPT + '\n' + 'д'.repeat(400) },
      ...boundedYarHistory([{ role: 'assistant', content: 'а'.repeat(600) }, { role: 'user', content: 'б'.repeat(400) }]),
      { role: 'user', content: 'в'.repeat(500) },
    ];
    expect(fitYarContext(messages, wrappedTools, 2000)).toEqual(messages);
    expect(used(messages, wrappedTools, 2000)).toBeLessThanOrEqual(8192);
  });

  const cases: Array<[string, ChatMessage[]]> = [
    ['длинная история', [
      { role: 'system', content: YAR_ERP_SYSTEM_PROMPT },
      ...Array.from({ length: 20 }, (): ChatMessage => ({ role: 'assistant', content: 'и'.repeat(2000) })),
      { role: 'user', content: 'Покажи задачу' },
    ]],
    ['длинный вопрос', [
      { role: 'system', content: YAR_ERP_SYSTEM_PROMPT },
      { role: 'user', content: 'в'.repeat(20000) },
    ]],
    ['много результатов', [
      { role: 'system', content: YAR_ERP_SYSTEM_PROMPT },
      { role: 'user', content: 'Найди записи' },
      ...Array.from({ length: 6 }, (_, i): ChatMessage[] => [
        { role: 'assistant', content: '', toolCalls: [{ id: String(i), name: 'search_records', arguments: { query: 'QA-TEST' } }] },
        { role: 'tool', toolCallId: String(i), content: '<<<TOOL_DATA>>>\n' + '"\\n'.repeat(2000) + '\n<<<END_TOOL_DATA>>>' },
      ]).flat(),
    ]],
  ];

  it.each([8192, 4096].flatMap((context) => cases.map(([name, messages]) => [context, name, messages] as const)))(
    'окно %i, %s: вход, инструменты, ответ и запас не больше окна', (context, _name, messages) => {
      const original = structuredClone(messages);
      const fitted = fitYarContext(messages, wrappedTools, 2000, { contextTokens: context });
      expect(yarMaxTokens(2000)).toBe(YAR_ANSWER_TOKENS);
      expect(used(fitted, wrappedTools, 2000)).toBeLessThanOrEqual(context);
      expect(fitted[0]).toEqual(messages[0]);
      expect(fitted.some((m) => m.role === 'user')).toBe(true);
      expect(messages).toEqual(original);
      const ids = new Set(fitted.flatMap((m) => m.toolCalls?.map((c) => c.id) ?? []));
      for (const m of fitted) if (m.role === 'tool') expect(ids.has(m.toolCallId)).toBe(true);
    },
  );

  it.each([[8192, 3000], [4096, 1500]])('окно %i: история не больше %i токенов, старые реплики уходят первыми', (context, limit) => {
    const history: ChatMessage[] = Array.from({ length: 30 }, (_, i) => ({
      role: i % 2 ? 'assistant' : 'user',
      content: `реплика-${i} ` + 'т'.repeat(400),
    }));
    const messages: ChatMessage[] = [
      { role: 'system', content: YAR_ERP_SYSTEM_PROMPT },
      ...history,
      { role: 'user', content: 'А кто исполнитель?' },
    ];
    const fitted = fitYarContext(messages, wrappedTools, 512, { contextTokens: context });
    expect(used(fitted, wrappedTools, 512)).toBeLessThanOrEqual(context);
    expect(historyTokens(fitted)).toBeLessThanOrEqual(limit);
    const kept = fitted.filter((m) => m.role !== 'system' && m.content.startsWith('реплика-'))
      .map((m) => Number(/реплика-(\d+)/.exec(m.content)![1]));
    expect(kept.length).toBeGreaterThan(0);
    expect(kept[kept.length - 1]).toBe(29);
    // Оставшиеся реплики — непрерывный хвост истории.
    expect(kept).toEqual(Array.from({ length: kept.length }, (_, i) => 30 - kept.length + i));
    expect(fitted[fitted.length - 1]!.content).toBe('А кто исполнитель?');
    if (context === 8192) expect(kept.length).toBeGreaterThan(6);
  });

  it('сокращает результат инструмента до допустимой длины, сохраняя JSON и границы данных', () => {
    expect(YAR_TOOL_OUTPUT_CHARS).toBe(4000);
    const plain = truncateYarToolOutput('я'.repeat(6000), YAR_TOOL_OUTPUT_CHARS);
    expect(plain.length).toBeLessThanOrEqual(YAR_TOOL_OUTPUT_CHARS);
    expect(JSON.parse(plain)).toMatchObject({ truncated: true });
    const wrapped = truncateYarToolOutput('<<<TOOL_DATA>>>\n' + 'я'.repeat(6000) + '\n<<<END_TOOL_DATA>>>', 400);
    expect(wrapped.length).toBeLessThanOrEqual(400);
    expect(wrapped.startsWith('<<<TOOL_DATA>>>')).toBe(true);
    expect(wrapped.endsWith('<<<END_TOOL_DATA>>>')).toBe(true);
  });

  it('не отправляет запрос, если одна системная инструкция не помещается', () => {
    expect(() => fitYarContext([{ role: 'system', content: 'с'.repeat(30000) }], wrappedTools, 512)).toThrow(YarContextError);
  });

  it.each([[undefined, 8192], [4096, 4096]] as const)('провайдер разбирает XML без обёртки и отправляет контекст в пределах окна (настройка %s)', async (setting, context) => {
    const sent: Array<{ max_tokens: number; messages: ChatMessage[]; tools: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(JSON.stringify({ choices: [{ message: { content: xml } }] }), { status: 200 });
    }));
    const provider = createProviderFromConnection({
      kind: 'openai-compatible', registryKind: 'yar', apiKey: 'QA-TEST-key',
      baseUrl: 'https://1.1.1.1/v1', model: 'yar-erp',
      ...(setting ? { contextTokens: setting } : {}),
    });
    const result = await provider.chat({
      messages: [{ role: 'system', content: YAR_ERP_SYSTEM_PROMPT }, { role: 'user', content: 'в'.repeat(40000) }],
      tools: tools.map((t) => ({ ...t, description: 'QA-TEST' })),
      maxTokens: 2000,
    });
    expect(result.toolCalls?.[0]?.arguments).toMatchObject({ id: 42, amount: 3.5, enabled: false, assigneeIds: [17, 18] });
    expect(sent[0]?.max_tokens).toBe(512);
    const messages = sent[0]!.messages as ChatMessage[];
    expect(used(messages, sent[0]!.tools, 512)).toBeLessThanOrEqual(context);
    // При большем окне в запрос попадает больше текста вопроса.
    if (context === 8192) expect(messages[1]!.content.length).toBeGreaterThan(12000);
  });
});
