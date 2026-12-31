// Адаптер YAR_ERP и учёт ответов модели: рассуждения, разбор вызовов, контекст 4096 токенов.
import { log } from '../logger.js';
import type { AiProvider, ChatMessage, ChatResult, ChatUsage, CompleteOptions, ProviderConnection } from './provider.js';

const lg = log('ai');

export function isYarConnection(conn?: ProviderConnection): boolean {
  return conn?.registryKind === 'yar';
}

/** YAR_ERP обучена с enable_thinking=false; для неё текстовые <tool_call> — запасной разбор. */
export function parseTextCallsAllowed(conn?: ProviderConnection): boolean {
  return conn?.toolMode !== 'native' || isYarConnection(conn);
}

export function completeOverrides(opts: CompleteOptions, conn?: ProviderConnection) {
  const temperature = opts.temperature ?? conn?.temperature;
  return {
    ...(opts.model ? { model: opts.model } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
  };
}

export function misconfiguredProvider(detail: string, makeError: (detail: string) => Error): AiProvider {
  lg.error({ detail }, 'провайдер ИИ настроен без ключа');
  return {
    async complete(): Promise<string> { throw makeError(detail); },
    async chat(): Promise<ChatResult> { throw makeError(detail); },
  };
}

export function withProviderStats(
  result: ChatResult,
  usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | undefined,
  started: number,
  conn?: ProviderConnection,
): ChatResult {
  const latencyMs = Date.now() - started;
  lg.info({
    latencyMs,
    promptTokens: usage?.prompt_tokens,
    completionTokens: usage?.completion_tokens,
    totalTokens: usage?.total_tokens,
    registryKind: conn?.registryKind,
  }, 'ответ модели');
  if (!usage) return { ...result, latencyMs };
  const normalized: ChatUsage = {};
  if (usage.prompt_tokens !== undefined) normalized.promptTokens = usage.prompt_tokens;
  if (usage.completion_tokens !== undefined) normalized.completionTokens = usage.completion_tokens;
  if (usage.total_tokens !== undefined) normalized.totalTokens = usage.total_tokens;
  return { ...result, latencyMs, usage: normalized };
}

/** Окно контекста YAR по умолчанию: эндпоинт V.3 обслуживает 8192 токена (4096 — лишь длина примеров обучения). */
export const YAR_CONTEXT_TOKENS = 8192;
/** Меньшее окно: история сокращается сильнее. */
export const YAR_SMALL_CONTEXT_TOKENS = 4096;
export const YAR_ANSWER_TOKENS = 512;
export const YAR_CONTEXT_MARGIN = 128;
/** История при окне 8192 и больше. */
export const YAR_HISTORY_TOKENS = 3_000;
/** История при окне 4096 и меньше. */
export const YAR_HISTORY_TOKENS_SMALL = 1_500;
/** Одна прошлая реплика — не больше половины лимита истории. */
export const YAR_HISTORY_MESSAGE_SHARE = 0.5;
/** Результат инструмента YAR, символов. */
export const YAR_TOOL_OUTPUT_CHARS = 4_000;

/**
 * Окно контекста: настройка провайдера params.context_tokens из реестра (#784),
 * иначе значение профиля YAR — 8192.
 */
export function yarContextTokens(conn?: Pick<ProviderConnection, 'contextTokens'>): number {
  const value = conn?.contextTokens;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1024) return value;
  return YAR_CONTEXT_TOKENS;
}

/** Лимит истории: 3000 токенов при 8192, 1500 при 4096, между ними — линейно; вне диапазона — крайние значения. */
export function yarHistoryTokenLimit(contextTokens: number): number {
  if (contextTokens <= YAR_SMALL_CONTEXT_TOKENS) return YAR_HISTORY_TOKENS_SMALL;
  if (contextTokens >= YAR_CONTEXT_TOKENS) return YAR_HISTORY_TOKENS;
  const share = (contextTokens - YAR_SMALL_CONTEXT_TOKENS) / (YAR_CONTEXT_TOKENS - YAR_SMALL_CONTEXT_TOKENS);
  return Math.round(YAR_HISTORY_TOKENS_SMALL + share * (YAR_HISTORY_TOKENS - YAR_HISTORY_TOKENS_SMALL));
}

const CYRILLIC_CHARS_PER_TOKEN = 2.5;
/** Латиница, цифры и JSON: подобрано так, чтобы 19 схем инструментов YAR давали около 1800 токенов (токенизатор Qwen — 1801). */
const OTHER_CHARS_PER_TOKEN = 3.305;

/** Оценка токенов: кириллица около 2,5 символа на токен, остальное — около 3,3. */
export function estimateYarTokens(text: string): number {
  let cyrillic = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x0400 && code <= 0x04ff) cyrillic++;
  }
  return Math.ceil(cyrillic / CYRILLIC_CHARS_PER_TOKEN + (text.length - cyrillic) / OTHER_CHARS_PER_TOKEN);
}

export function yarMessageTokens(m: ChatMessage): number {
  return estimateYarTokens(m.content) + (m.toolCalls ? estimateYarTokens(JSON.stringify(m.toolCalls)) : 0) + 4;
}

export function yarToolsTokens(tools: unknown): number {
  return tools ? estimateYarTokens(JSON.stringify(tools)) : 0;
}

const TOOL_START = '<<<TOOL_DATA>>>';
const TOOL_END = '<<<END_TOOL_DATA>>>';

/** Сократить результат инструмента, сохранив JSON и метки недоверенных данных. */
export function truncateYarToolOutput(content: string, maxChars: number): string {
  if (content.length <= maxChars) return content;
  const wrapped = content.startsWith(TOOL_START) && content.endsWith(TOOL_END);
  const inner = wrapped ? content.slice(TOOL_START.length, -TOOL_END.length).trim() : content;
  if (wrapped && inner.startsWith('{"truncated":true')) {
    try {
      const prev = JSON.parse(inner) as { preview?: unknown };
      if (typeof prev.preview === 'string') {
        const result = makeToolPreview(prev.preview, maxChars - TOOL_START.length - TOOL_END.length - 2);
        return TOOL_START + '\n' + result + '\n' + TOOL_END;
      }
    } catch { /* сокращаем исходный текст */ }
  }
  if (wrapped) {
    return TOOL_START + '\n' + makeToolPreview(inner, maxChars - TOOL_START.length - TOOL_END.length - 2) + '\n' + TOOL_END;
  }
  try {
    const prev = JSON.parse(inner) as { truncated?: unknown; preview?: unknown } | null;
    if (prev && prev.truncated === true && typeof prev.preview === 'string') return makeToolPreview(prev.preview, maxChars);
  } catch { /* обычный текст */ }
  return makeToolPreview(inner, maxChars);
}

function makeToolPreview(content: string, maxChars: number): string {
  const build = (n: number): string => JSON.stringify({ truncated: true, preview: content.slice(0, n) });
  if (maxChars < build(0).length) return '';
  let lo = 0;
  let hi = Math.min(content.length, maxChars);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (build(mid).length <= maxChars) lo = mid;
    else hi = mid - 1;
  }
  return build(lo);
}

export class YarContextError extends Error {
  readonly status = 400;
  constructor(contextTokens = YAR_CONTEXT_TOKENS) {
    super(`Запрос не помещается в контекст YAR (${contextTokens} токенов). Сократите запрос или набор инструментов.`);
    this.name = 'YarContextError';
  }
}

export interface YarFitOptions {
  /** Окно контекста; по умолчанию 8192. */
  contextTokens?: number;
}

/**
 * Ужать контекст YAR: инструменты + система + история + текущий ход + ответ + запас ≤ окно.
 * История (реплики до последнего вопроса пользователя) — не больше лимита истории окна.
 * Порядок: результаты инструментов до потолка, старые реплики истории, старые результаты
 * инструментов, старые раунды вызовов, затем сокращение содержимого.
 */
export function fitYarContext(
  messages: ChatMessage[],
  tools: unknown,
  maxTokens: number,
  options: YarFitOptions = {},
): ChatMessage[] {
  const contextTokens = options.contextTokens ?? YAR_CONTEXT_TOKENS;
  const budget = contextTokens - yarMaxTokens(maxTokens) - yarToolsTokens(tools) - YAR_CONTEXT_MARGIN;
  const out = messages.map((m) => ({ ...m }));
  const total = (): number => out.reduce((sum, m) => sum + yarMessageTokens(m), 0);

  for (const m of out) {
    if (m.role === 'tool') m.content = truncateYarToolOutput(m.content, YAR_TOOL_OUTPUT_CHARS);
  }

  // Предыдущие реплики до последнего вопроса пользователя — история.
  const lastUserIndex = (): number => {
    for (let i = out.length - 1; i >= 0; i--) {
      if (out[i]!.role === 'user') return i;
    }
    return out.length;
  };
  const historyTokens = (): number => {
    const end = lastUserIndex();
    let sum = 0;
    for (let i = 0; i < end; i++) if (out[i]!.role !== 'system') sum += yarMessageTokens(out[i]!);
    return sum;
  };
  const fits = (): boolean => total() <= budget && historyTokens() <= yarHistoryTokenLimit(contextTokens);

  // Старые реплики истории уходят первыми.
  for (let i = 0; i < lastUserIndex();) {
    if (fits()) return out;
    if (out[i]!.role !== 'system') {
      out.splice(i, 1);
    } else i++;
  }
  if (fits()) return out;

  // Затем старые результаты инструментов текущего хода.
  for (const limit of [2_400, 1_200, 600, 300, 150]) {
    for (const m of out) {
      if (fits()) return out;
      if (m.role === 'tool') m.content = truncateYarToolOutput(m.content, limit);
    }
  }

  // Удаляем старые раунды вызовов целиком, не оставляя ответы без вызова.
  const assistantRounds = (): number[] => out
    .map((m, i) => m.role === 'assistant' ? i : -1)
    .filter((i) => i >= 0);
  while (!fits() && assistantRounds().length > 1) {
    const first = assistantRounds()[0]!;
    out.splice(first, 1);
    while (first < out.length && out[first]!.role === 'tool') out.splice(first, 1);
  }

  // Сокращаем содержимое; пересчёт в символы — по самой плотной оценке (2,5 символа на токен).
  for (const role of ['assistant', 'user', 'tool'] as const) {
    for (const m of out) {
      if (fits()) return out;
      if (m.role !== role || !m.content) continue;
      const excess = Math.max(total() - budget, historyTokens() - yarHistoryTokenLimit(contextTokens));
      const target = Math.max(0, m.content.length - Math.ceil(excess * CYRILLIC_CHARS_PER_TOKEN) - 1);
      if (role === 'tool') m.content = truncateYarToolOutput(m.content, target);
      else m.content = m.content.slice(0, target);
    }
  }

  if (total() > budget) {
    for (let i = out.length - 1; i >= 0 && total() > budget; i--) {
      if (out[i]!.role === 'assistant' || out[i]!.role === 'tool') out.splice(i, 1);
    }
  }
  if (total() > budget) throw new YarContextError(contextTokens);
  return out;
}

export function yarMaxTokens(requested: number): number {
  return Number.isFinite(requested) ? Math.max(1, Math.min(Math.floor(requested), YAR_ANSWER_TOKENS)) : YAR_ANSWER_TOKENS;
}
