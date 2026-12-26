import { requestLocale } from '../client-locale.js';
import { log } from '../logger.js';
import { parseTextToolCalls } from './tool-calls.js';

// Подключаемый ИИ-провайдер для операций платформы (черновики, чат, агенты с инструментами).
// Боевые провайдеры: OpenAI/совместимый (Chat Completions) и Anthropic (Messages).
// При отсутствии ключа или AI_PROVIDER=mock используется детерминированный офлайн-мок.

// ─────────────────────────────────────────────────────────────────────────
// Контракты
// ─────────────────────────────────────────────────────────────────────────

/** Описание инструмента для провайдера (function-calling). parameters — JSON Schema. */
export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** Сообщение диалога. Роль tool несёт результат вызова инструмента (по toolCallId). */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /** Для role='assistant' — инициированные вызовы инструментов. */
  toolCalls?: ToolCall[];
  /** Для role='tool' — к какому вызову относится результат. */
  toolCallId?: string;
}

/** Нормализованный вызов инструмента (единый формат для OpenAI/Anthropic). */
export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** Нормализованный ответ модели: текст и/или вызовы инструментов. */
export interface ChatResult {
  text?: string;
  toolCalls?: ToolCall[];
}

/** Параметры одного шага чата. */
export interface ChatOptions {
  messages: ChatMessage[];
  tools?: ToolDef[];
  maxTokens?: number;
  temperature?: number;
}

/**
 * Контракт провайдера ИИ:
 *  - complete() — простая генерация текста по промпту (legacy, используется RAG/черновиками);
 *  - chat() — диалог с поддержкой инструментов (function-calling) для боевых агентов.
 */
export interface AiProvider {
  complete(opts: { system?: string; prompt: string; maxTokens?: number }): Promise<string>;
  chat(opts: ChatOptions): Promise<ChatResult>;
}

// ─────────────────────────────────────────────────────────────────────────
// Константы
// ─────────────────────────────────────────────────────────────────────────

const DEFAULT_SYSTEM_RU = 'Ты — ассистент рабочей платформы. Отвечай кратко и по делу на русском языке.';
const DEFAULT_SYSTEM_EN = 'You are an assistant for the workspace platform. Answer concisely and to the point in English.';
const FALLBACK_TEXT_RU = '(ИИ недоступен)';
const FALLBACK_TEXT_EN = '(AI unavailable)';

function defaultSystemPrompt(): string {
  return requestLocale() === 'en' ? DEFAULT_SYSTEM_EN : DEFAULT_SYSTEM_RU;
}

function fallbackText(): string {
  return requestLocale() === 'en' ? FALLBACK_TEXT_EN : FALLBACK_TEXT_RU;
}
/**
 * Сколько ждать шлюз. Прежние 20 секунд выбраны под обычную генерацию, а
 * рассуждающая модель тратила 6–16 секунд на один только ход мысли и регулярно
 * в них не укладывалась — человек получал пятисотку. Рассуждения мы теперь
 * выключаем (см. thinkingDisabled), и ответ приходит за доли секунды, но запас
 * оставляем: длинный вопрос по длинной ленте имеет право думать дольше.
 */
const DEFAULT_TIMEOUT_MS = 60_000;
/** Пауза перед повтором после оборванного соединения. */
const RETRY_DELAY_MS = 300;
const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const ANTHROPIC_BASE_URL = 'https://api.anthropic.com/v1';
const ANTHROPIC_VERSION = '2023-06-01';
const OPENAI_DEFAULT_MODEL = 'gpt-4o-mini';
const ANTHROPIC_DEFAULT_MODEL = 'claude-3-5-sonnet-latest';
const DEFAULT_MAX_TOKENS = 512;
/** Дочерний логгер модуля ИИ-провайдера. */
const lg = log('ai');

export type ProviderKind = 'openai' | 'anthropic' | 'openai-compatible' | 'mock';

/**
 * Шлюз не ответил: таймаут, оборванное соединение, не-2xx.
 *
 * Отдельный класс нужен, чтобы маршрут отличил «ИИ молчит» от настоящей
 * поломки платформы. Пятисотка с текстом «Внутренняя ошибка» одинаково
 * описывает и то, и другое, а человеку в первом случае достаточно повторить
 * вопрос. message написан для человека, detail — для журнала: адрес шлюза и
 * текст его ответа наружу не уезжают.
 */
export class AiUnavailableError extends Error {
  readonly status = 503;
  constructor(
    message: string,
    readonly detail: string,
    /** Природа сбоя: сетевой обрыв стоит повторить, ответ шлюза и таймаут — нет. */
    readonly kind: 'network' | 'timeout' | 'http' = 'network',
  ) {
    super(message);
    this.name = 'AiUnavailableError';
  }
}

const TIMEOUT_MESSAGE_RU = 'ИИ не ответил вовремя. Попробуйте повторить вопрос.';
const TIMEOUT_MESSAGE_EN = 'AI did not respond in time. Please try asking again.';
const UNAVAILABLE_MESSAGE_RU = 'ИИ сейчас недоступен. Попробуйте повторить вопрос через минуту.';
const UNAVAILABLE_MESSAGE_EN = 'AI is currently unavailable. Please try again in a minute.';

function timeoutMessage(): string {
  return requestLocale() === 'en' ? TIMEOUT_MESSAGE_EN : TIMEOUT_MESSAGE_RU;
}

function unavailableMessage(): string {
  return requestLocale() === 'en' ? UNAVAILABLE_MESSAGE_EN : UNAVAILABLE_MESSAGE_RU;
}

/** Время ожидания шлюза: AI_TIMEOUT_MS, иначе DEFAULT_TIMEOUT_MS. */
function requestTimeoutMs(): number {
  const raw = Number((process.env.AI_TIMEOUT_MS ?? '').trim());
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TIMEOUT_MS;
}

/**
 * Просить ли модель не рассуждать вслух.
 *
 * Модели локального шлюза пишут ход мысли в то же поле content, что и ответ:
 * страница английских «Here's a thinking process» вместо двух строк по делу,
 * и секунды ожидания сверху. Параметр chat_template_kwargs понимают vLLM и
 * совместимые; у OpenAI такого поля нет, и лишнее в теле — это 400. Поэтому по
 * умолчанию он едет только на openai-compatible, а AI_DISABLE_THINKING
 * позволяет решить иначе для обоих.
 */
function thinkingDisabled(kind: 'openai' | 'openai-compatible'): boolean {
  const raw = (process.env.AI_DISABLE_THINKING ?? '').trim().toLowerCase();
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return kind === 'openai-compatible';
}

// ─────────────────────────────────────────────────────────────────────────
// Фабрика
// ─────────────────────────────────────────────────────────────────────────

/** Прочитать env-провайдер (по умолчанию — определяется наличием ключа). */
function envProviderKind(): ProviderKind | null {
  const raw = (process.env.AI_PROVIDER ?? '').trim().toLowerCase();
  if (raw === 'openai' || raw === 'anthropic' || raw === 'openai-compatible' || raw === 'mock') {
    return raw;
  }
  return null;
}

/**
 * Выбирает реализацию провайдера в момент вызова (а не на старте процесса),
 * чтобы env можно было менять в тестах.
 *
 * Приоритет: явный override → AI_PROVIDER из env → авто (по наличию ключа).
 * Нет ключа или AI_PROVIDER=mock → детерминированный офлайн-мок.
 */
export function getAiProvider(override?: { provider?: string | null }): AiProvider {
  const explicit = parseKind(override?.provider);
  const kind = explicit ?? envProviderKind();
  const apiKey = (process.env.AI_API_KEY ?? '').trim();

  if (kind === 'mock') return new MockAiProvider();

  // Боевые провайдеры требуют ключ. Без ключа всегда мок (офлайн-безопасно).
  if (apiKey.length === 0) return new MockAiProvider();

  if (kind === 'anthropic') return new AnthropicProvider(apiKey);
  if (kind === 'openai' || kind === 'openai-compatible') return new OpenAiCompatibleProvider(apiKey, kind);

  /*
   * kind не задан, но ключ есть → Chat Completions (как раньше). Свой
   * AI_BASE_URL означает чужой шлюз, а не OpenAI: там вендорские параметры
   * уместны, у OpenAI — нет.
   */
  const ownBaseUrl = (process.env.AI_BASE_URL ?? '').trim().length > 0;
  return new OpenAiCompatibleProvider(apiKey, ownBaseUrl ? 'openai-compatible' : 'openai');
}

/** Нормализует строковый провайдер агента к ProviderKind (или null). */
function parseKind(value: string | null | undefined): ProviderKind | null {
  const raw = (value ?? '').trim().toLowerCase();
  if (raw === 'openai' || raw === 'anthropic' || raw === 'openai-compatible' || raw === 'mock') {
    return raw;
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────
// Общие утилиты сети
// ─────────────────────────────────────────────────────────────────────────

/**
 * POST JSON к шлюзу. Бросает AiUnavailableError на сбой/не-2xx.
 *
 * Обрыв соединения переживаем сами: на боевом из семи запросов подряд сорвался
 * ровно один, остальные прошли за 1–5 секунд. Просить человека повторить вопрос
 * из-за такой осечки — перекладывать на него работу в одну строку. Повтор
 * ровно один и только для сетевого сбоя: не-2xx повторять бессмысленно (шлюз
 * ответил и ответит так же), а таймаут — вредно (ожидание удвоится).
 */
async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  label: string,
): Promise<unknown> {
  try {
    return await postJsonOnce(url, headers, body, label);
  } catch (err) {
    if (!(err instanceof AiUnavailableError) || err.kind !== 'network') throw err;
    lg.warn({ detail: err.detail }, 'связь со шлюзом оборвалась, повторяем запрос');
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    return postJsonOnce(url, headers, body, label);
  }
}

/** Одна попытка запроса с таймаутом через AbortController. */
async function postJsonOnce(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  label: string,
): Promise<unknown> {
  const timeoutMs = requestTimeoutMs();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new AiUnavailableError(
        unavailableMessage(),
        `${label}: HTTP ${res.status}${detail ? ` — ${detail.slice(0, 300)}` : ''}`,
        'http',
      );
    }
    return await res.json();
  } catch (err) {
    if (err instanceof AiUnavailableError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      throw new AiUnavailableError(
        timeoutMessage(),
        `${label}: превышено время ожидания (${timeoutMs} мс)`,
        'timeout',
      );
    }
    /*
     * «fetch failed» само по себе не говорит ничего: за ним прячется и
     * закрытый порт, и сброшенное соединение, и неизвестный хост. Причину
     * знает cause — без неё в журнале остаётся загадка.
     */
    if (err instanceof Error) {
      const cause = err.cause as { code?: string; message?: string } | undefined;
      const reason = cause?.code ?? cause?.message;
      throw new AiUnavailableError(
        unavailableMessage(),
        `${label}: ${err.message}${reason ? ` (${reason})` : ''}`,
      );
    }
    throw new AiUnavailableError(unavailableMessage(), `${label}: неизвестная ошибка сети`);
  } finally {
    clearTimeout(timer);
  }
}

const REASONING_OPEN_TAG = '<think>';
const REASONING_CLOSE_TAG = '</think>';

/**
 * Убрать рассуждение модели, оставив только адресованный человеку ответ.
 *
 * Рассуждающие модели (на локальном шлюзе — main, instruct, analyst) пишут ход
 * мысли в то же поле content, отделяя его тегом </think>. Открывающего тега
 * может не быть: main начинает рассуждать сразу текстом. Поэтому границей
 * служит последний </think>, а не пара тегов.
 *
 * Оборванная на рассуждении генерация даёт пустую строку, а не обрывок мыслей:
 * выше по стеку это станет честным «(ИИ недоступен)», тогда как черновик
 * мыслей человек прочитает как ответ.
 */
export function stripReasoning(text: string): string {
  const closeAt = text.lastIndexOf(REASONING_CLOSE_TAG);
  if (closeAt >= 0) return text.slice(closeAt + REASONING_CLOSE_TAG.length).trim();
  if (text.includes(REASONING_OPEN_TAG)) return '';
  return text.trim();
}

/** Безопасный разбор JSON-аргументов инструмента (строка → объект). */
function parseToolArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    if (raw.trim().length === 0) return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return {};
}

// ─────────────────────────────────────────────────────────────────────────
// OpenAI / совместимый провайдер
// ─────────────────────────────────────────────────────────────────────────

interface OpenAiToolCall {
  id?: string;
  function?: { name?: string; arguments?: string };
}
interface OpenAiMessage {
  content?: unknown;
  tool_calls?: OpenAiToolCall[];
}
interface OpenAiChoice {
  message?: OpenAiMessage;
}
interface OpenAiResponse {
  choices?: OpenAiChoice[];
}

/**
 * Реальный провайдер на Chat Completions API (OpenAI и совместимые).
 * complete() офлайн-безопасен (фолбэк-текст), chat() — бросает Error на сбой.
 */
class OpenAiCompatibleProvider implements AiProvider {
  constructor(
    private readonly apiKey: string,
    private readonly kind: 'openai' | 'openai-compatible' = 'openai-compatible',
  ) {}

  private baseUrl(): string {
    return (process.env.AI_BASE_URL ?? '').trim() || OPENAI_DEFAULT_BASE_URL;
  }
  private model(): string {
    return (process.env.AI_MODEL ?? '').trim() || OPENAI_DEFAULT_MODEL;
  }

  async complete(opts: { system?: string; prompt?: string; maxTokens?: number }): Promise<string> {
    try {
      const result = await this.chat({
        messages: [
          { role: 'system', content: opts.system || defaultSystemPrompt() },
          { role: 'user', content: opts.prompt ?? '' },
        ],
        maxTokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
      });
      const text = result.text?.trim();
      return text && text.length > 0 ? text : fallbackText();
    } catch (err) {
      lg.error({ err }, 'complete failed');
      return fallbackText();
    }
  }

  async chat(opts: ChatOptions): Promise<ChatResult> {
    const body: Record<string, unknown> = {
      model: this.model(),
      messages: opts.messages.map((m) => this.toApiMessage(m)),
      max_tokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
    };
    if (opts.temperature !== undefined) body.temperature = opts.temperature;
    if (thinkingDisabled(this.kind)) body.chat_template_kwargs = { enable_thinking: false };
    if (opts.tools && opts.tools.length > 0) {
      body.tools = opts.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
    }

    const data = (await postJson(
      `${this.baseUrl()}/chat/completions`,
      { authorization: `Bearer ${this.apiKey}` },
      body,
      'OpenAI chat/completions',
    )) as OpenAiResponse;

    const msg = data.choices?.[0]?.message;
    const raw = typeof msg?.content === 'string' ? stripReasoning(msg.content) : '';
    const toolCalls = (msg?.tool_calls ?? [])
      .map((tc, i): ToolCall => ({
        id: tc.id && tc.id.length > 0 ? tc.id : `call_${i}`,
        name: tc.function?.name ?? '',
        arguments: parseToolArgs(tc.function?.arguments),
      }))
      .filter((tc) => tc.name.length > 0);

    if (toolCalls.length > 0) return buildResult(raw || undefined, toolCalls);

    /*
     * Структурных вызовов нет — возможно, шлюз их просто не умеет.
     *
     * Локальный шлюз всегда отдаёт tool_calls: null и пишет вызов текстом в
     * content (проверено на боевом на main, instruct и analyst). Разбираем сами:
     * иначе ассистент пересказывает человеку своё намерение вместо того, чтобы
     * найти задачу. Обычный ответ разбор не трогает — в нём вызовов нет.
     */
    const parsed = parseTextToolCalls(raw);
    const fromText = parsed.calls.map((c, i): ToolCall => ({
      id: `call_${i}`,
      name: c.name,
      arguments: c.arguments,
    }));
    return buildResult(parsed.text || undefined, fromText);
  }

  /** Преобразовать единое сообщение в формат Chat Completions. */
  private toApiMessage(m: ChatMessage): Record<string, unknown> {
    if (m.role === 'tool') {
      return { role: 'tool', tool_call_id: m.toolCallId ?? '', content: m.content };
    }
    if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
      return {
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
        })),
      };
    }
    return { role: m.role, content: m.content };
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Anthropic провайдер
// ─────────────────────────────────────────────────────────────────────────

interface AnthropicTextBlock { type: 'text'; text?: string }
interface AnthropicToolUseBlock { type: 'tool_use'; id?: string; name?: string; input?: unknown }
type AnthropicContentBlock = AnthropicTextBlock | AnthropicToolUseBlock | { type: string };
interface AnthropicResponse { content?: AnthropicContentBlock[] }

/**
 * Реальный провайдер на Anthropic Messages API. system передаётся отдельным полем;
 * результаты инструментов кодируются блоками tool_result. chat() бросает Error на сбой.
 */
class AnthropicProvider implements AiProvider {
  constructor(private readonly apiKey: string) {}

  private model(): string {
    return (process.env.AI_MODEL ?? '').trim() || ANTHROPIC_DEFAULT_MODEL;
  }

  async complete(opts: { system?: string; prompt?: string; maxTokens?: number }): Promise<string> {
    try {
      const result = await this.chat({
        messages: [
          { role: 'system', content: opts.system || defaultSystemPrompt() },
          { role: 'user', content: opts.prompt ?? '' },
        ],
        maxTokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
      });
      const text = result.text?.trim();
      return text && text.length > 0 ? text : fallbackText();
    } catch (err) {
      lg.error({ err }, 'complete failed');
      return fallbackText();
    }
  }

  async chat(opts: ChatOptions): Promise<ChatResult> {
    const system = opts.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const messages = opts.messages
      .filter((m) => m.role !== 'system')
      .map((m) => this.toApiMessage(m));

    const body: Record<string, unknown> = {
      model: this.model(),
      max_tokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
      messages,
    };
    if (system.length > 0) body.system = system;
    if (opts.temperature !== undefined) body.temperature = opts.temperature;
    if (opts.tools && opts.tools.length > 0) {
      body.tools = opts.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      }));
    }

    const data = (await postJson(
      `${ANTHROPIC_BASE_URL}/messages`,
      { 'x-api-key': this.apiKey, 'anthropic-version': ANTHROPIC_VERSION },
      body,
      'Anthropic messages',
    )) as AnthropicResponse;

    const blocks = data.content ?? [];
    const textParts: string[] = [];
    const toolCalls: ToolCall[] = [];
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];
      if (!block) continue;
      if (block.type === 'text') {
        const t = (block as AnthropicTextBlock).text;
        if (typeof t === 'string') textParts.push(t);
      } else if (block.type === 'tool_use') {
        const tu = block as AnthropicToolUseBlock;
        toolCalls.push({
          id: tu.id && tu.id.length > 0 ? tu.id : `call_${i}`,
          name: tu.name ?? '',
          arguments: parseToolArgs(tu.input),
        });
      }
    }
    const text = textParts.join('').trim();
    return buildResult(text.length > 0 ? text : undefined, toolCalls.filter((tc) => tc.name.length > 0));
  }

  /** Преобразовать единое сообщение в формат Messages API (content-блоки). */
  private toApiMessage(m: ChatMessage): Record<string, unknown> {
    if (m.role === 'tool') {
      return {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: m.toolCallId ?? '', content: m.content }],
      };
    }
    if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
      const content: Array<Record<string, unknown>> = [];
      if (m.content) content.push({ type: 'text', text: m.content });
      for (const tc of m.toolCalls) {
        content.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments });
      }
      return { role: 'assistant', content };
    }
    return { role: m.role, content: m.content };
  }
}

/** Собрать ChatResult, опуская пустые поля. */
function buildResult(text: string | undefined, toolCalls: ToolCall[]): ChatResult {
  const result: ChatResult = {};
  if (text && text.length > 0) result.text = text;
  if (toolCalls.length > 0) result.toolCalls = toolCalls;
  return result;
}

// ─────────────────────────────────────────────────────────────────────────
// Мок-провайдер (офлайн, детерминированный — поведение сохранено)
// ─────────────────────────────────────────────────────────────────────────

/**
 * Мок-провайдер: работает офлайн и детерминированно, без сетевых вызовов.
 * Формирует осмысленный русский черновик из промпта — полезно для демо и тестов.
 */
class MockAiProvider implements AiProvider {
  async complete(opts: { system?: string; prompt?: string; maxTokens?: number }): Promise<string> {
    const raw = (opts.prompt ?? '').trim();
    /*
     * Системный промпт мок обязан показать, а не проглотить.
     *
     * Тест-площадка нужна, чтобы проверить настройку до того, как за ответы
     * начнут платить. Мок отвечал одинаково при любом системном промпте — и
     * проверить, доехал ли он до провайдера, было нечем: человек правил
     * инструкцию, видел тот же ответ и решал, что промпт не применяется.
     */
    const system = (opts.system ?? '').trim();
    const clippedSystem = system.length > 120 ? `${system.slice(0, 120).trimEnd()}…` : system;

    if (requestLocale() === 'en') {
      const systemLine = system ? `System prompt received: "${clippedSystem}"\n\n` : '';
      if (raw.length === 0) {
        return `${systemLine}Hello! Please share more details about your request and I will prepare a reply.`;
      }
      const excerpt = raw.length > 160 ? `${raw.slice(0, 160).trimEnd()}…` : raw;
      const isQuestion = /[?？]\s*$/.test(raw) || /\b(how|why|when|where|what|who|which|can|could|should|is|are|do|does)\b/i.test(raw);
      const body = isQuestion
        ? `Regarding your question "${excerpt}": I suggest clarifying the details and preparing a thorough answer. (mock draft)`
        : `Received: "${excerpt}". I have noted the core request and suggest proceeding with the next steps. (mock draft)`;
      return `${systemLine}${body}\n\nBest regards, Support Team.`;
    }

    const systemLine = system ? `Системная инструкция принята: «${clippedSystem}»\n\n` : '';

    if (raw.length === 0) {
      return `${systemLine}Здравствуйте! Уточните, пожалуйста, детали запроса — и я подготовлю ответ.`;
    }

    // Берём короткую выдержку из промпта, чтобы черновик «цитировал» исходный текст.
    const excerpt = raw.length > 160 ? `${raw.slice(0, 160).trimEnd()}…` : raw;
    const isQuestion = /[?？]\s*$/.test(raw) || /\b(как|почему|когда|где|что|кто|сколько)\b/i.test(raw);

    const body = isQuestion
      ? `По вашему вопросу «${excerpt}»: предварительно предлагаю уточнить детали и подготовить развёрнутый ответ. (черновик-заглушка)`
      : `Принято в работу: «${excerpt}». Зафиксировал суть обращения и предлагаю двигаться дальше. (черновик-заглушка)`;

    return `${systemLine}${body}\n\nС уважением, команда поддержки.`;
  }

  /**
   * Мок не вызывает реальные инструменты: берёт последний пользовательский запрос
   * и формирует текстовый черновик через complete(). Совместимо с циклом агента.
   */
  async chat(opts: ChatOptions): Promise<ChatResult> {
    const lastUser = [...opts.messages].reverse().find((m) => m.role === 'user');
    const system = opts.messages.find((m) => m.role === 'system')?.content;
    const text = await this.complete({
      ...(system ? { system } : {}),
      prompt: lastUser?.content ?? '',
      ...(opts.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {}),
    });
    return { text };
  }
}
