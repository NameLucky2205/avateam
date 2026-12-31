import { requestLocale } from '../client-locale.js';
import { log } from '../logger.js';
import { parseTextToolCalls } from './tool-calls.js';
import { providerHttp } from './provider-http.js';
import { MockAiProvider } from './provider-mock.js';
import { assertProviderUrlAllowed } from './provider-outbound.js';
import {
  completeOverrides, fitYarContext, isYarConnection, yarContextTokens, misconfiguredProvider,
  parseTextCallsAllowed, withProviderStats, yarMaxTokens,
} from './yar-adapter.js';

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
export interface ChatUsage { promptTokens?: number; completionTokens?: number; totalTokens?: number }

export interface ChatResult {
  text?: string;
  toolCalls?: ToolCall[];
  usage?: ChatUsage;
  latencyMs?: number;
}

/** Параметры одного шага чата. */
export interface ChatOptions {
  messages: ChatMessage[];
  tools?: ToolDef[];
  maxTokens?: number;
  temperature?: number;
  /** Модель агента (#624). Пусто — модель провайдера. */
  model?: string;
}

/** Параметры простой генерации текста complete(). */
export interface CompleteOptions {
  system?: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  model?: string;
  /**
   * Когда true — сбой шлюза или пустой ответ пробрасываются как AiUnavailableError
   * вместо подмены на заглушку «(ИИ недоступен)».
   */
  throwOnError?: boolean;
}

/**
 * Контракт провайдера ИИ:
 *  - complete() — простая генерация текста по промпту (legacy, используется RAG/черновиками);
 *  - chat() — диалог с поддержкой инструментов (function-calling) для боевых агентов.
 */
export interface AiProvider {
  complete(opts: CompleteOptions): Promise<string>;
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

/** Распознать служебную строку-заглушку недоступности ИИ. */
export function isAiUnavailableText(text: string | null | undefined): boolean {
  if (typeof text !== 'string') return false;
  const trimmed = text.trim();
  return trimmed === FALLBACK_TEXT_RU || trimmed === FALLBACK_TEXT_EN;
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
const EMPTY_REPLY_MESSAGE_RU = 'ИИ вернул пустой ответ. Попробуйте повторить запрос.';
const EMPTY_REPLY_MESSAGE_EN = 'AI returned an empty reply. Please try again.';

function timeoutMessage(): string {
  return requestLocale() === 'en' ? TIMEOUT_MESSAGE_EN : TIMEOUT_MESSAGE_RU;
}

function unavailableMessage(): string {
  return requestLocale() === 'en' ? UNAVAILABLE_MESSAGE_EN : UNAVAILABLE_MESSAGE_RU;
}

export function emptyReplyMessage(): string {
  return requestLocale() === 'en' ? EMPTY_REPLY_MESSAGE_EN : EMPTY_REPLY_MESSAGE_RU;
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

  // Явно выбранный боевой провайдер без ключа — ошибка настройки, а не тихий мок.
  // Мок без ключа остаётся только когда провайдер не задан вовсе (офлайн-режим).
  if (apiKey.length === 0) {
    if (kind === 'openai' || kind === 'anthropic' || kind === 'openai-compatible') {
      return misconfiguredProvider('Провайдер ИИ задан без ключа. Укажите AI_API_KEY или ключ в реестре.', configError);
    }
    return new MockAiProvider();
  }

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
/**
 * Подключение из реестра провайдеров (#784). Если задано, адрес, модель, ключ и
 * параметры берутся отсюда, а не из AI_* окружения, и запрос идёт через
 * safeOutboundFetch с проверкой адреса.
 */
export interface ProviderConnection {
  kind: 'openai' | 'anthropic' | 'openai-compatible';
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutMs?: number;
  /** true — разрешить модели рассуждать; false — выключить; undefined — как в окружении. */
  enableThinking?: boolean;
  temperature?: number;
  maxTokens?: number;
  toolMode?: 'native' | 'text';
  /** Разрешить частный адрес: стартовая запись из окружения сервера. */
  trustedPrivate?: boolean;
  /** Вид записи реестра. yar включает профиль YAR_ERP. */
  registryKind?: 'yar' | 'pantheon' | 'openai-compatible' | 'openai' | 'anthropic';
  /** Окно контекста модели, токенов (params.context_tokens реестра). */
  contextTokens?: number;
}

interface Transport {
  timeoutMs?: number;
  safe?: boolean;
  trustedPrivate?: boolean;
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  label: string,
  transport: Transport = {},
): Promise<unknown> {
  try {
    return await postJsonOnce(url, headers, body, label, transport);
  } catch (err) {
    if (!(err instanceof AiUnavailableError) || err.kind !== 'network') throw err;
    lg.warn({ detail: err.detail }, 'связь со шлюзом оборвалась, повторяем запрос');
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    return postJsonOnce(url, headers, body, label, transport);
  }
}

/** Одна попытка запроса с таймаутом через AbortController. */
async function postJsonOnce(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  label: string,
  transport: Transport = {},
): Promise<unknown> {
  const timeoutMs = transport.timeoutMs ?? requestTimeoutMs();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res: { ok: boolean; status: number; text(): Promise<string>; json(): Promise<unknown> };
    if (transport.safe) {
      // Адрес из реестра вводит администратор: частные адреса запрещены, кроме
      // allowlist и стартовой записи из окружения. Проверка — до соединения,
      // а для публичных хостов safeOutboundFetch дополнительно проверяет закреплённый IP.
      let allowPrivate = false;
      try {
        ({ allowPrivate } = await assertProviderUrlAllowed(url, { trustedPrivate: transport.trustedPrivate === true }));
      } catch (err) {
        throw new AiUnavailableError(
          unavailableMessage(),
          label + ': ' + (err instanceof Error ? err.message : 'адрес провайдера запрещён'),
          'http',
        );
      }
      res = await providerHttp(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: controller.signal,
        allowPrivate,
      });
    } else {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    }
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
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

/**
 * Реальный провайдер на Chat Completions API (OpenAI и совместимые).
 * complete() офлайн-безопасен (фолбэк-текст), chat() — бросает Error на сбой.
 */
class OpenAiCompatibleProvider implements AiProvider {
  constructor(
    private readonly apiKey: string,
    private readonly kind: 'openai' | 'openai-compatible' = 'openai-compatible',
    private readonly conn?: ProviderConnection,
  ) {}

  private baseUrl(): string {
    if (this.conn) return this.conn.baseUrl.replace(/\/+$/, '') || OPENAI_DEFAULT_BASE_URL;
    return (process.env.AI_BASE_URL ?? '').trim() || OPENAI_DEFAULT_BASE_URL;
  }
  private model(override?: string | null): string {
    const explicit = (override ?? '').trim();
    if (explicit.length > 0) return explicit;
    if (this.conn) return this.conn.model || OPENAI_DEFAULT_MODEL;
    return (process.env.AI_MODEL ?? '').trim() || OPENAI_DEFAULT_MODEL;
  }
  private transport(): Transport {
    if (!this.conn) return {};
    return { safe: true, trustedPrivate: this.conn.trustedPrivate === true, ...(this.conn.timeoutMs ? { timeoutMs: this.conn.timeoutMs } : {}) };
  }
  private thinkingOff(): boolean {
    if (isYarConnection(this.conn)) return true;
    if (this.conn?.enableThinking !== undefined) return !this.conn.enableThinking;
    return thinkingDisabled(this.kind);
  }

  async complete(opts: CompleteOptions): Promise<string> {
    try {
      const result = await this.chat({
        messages: [
          { role: 'system', content: opts.system || defaultSystemPrompt() },
          { role: 'user', content: opts.prompt ?? '' },
        ],
        maxTokens: this.conn?.maxTokens ?? opts.maxTokens ?? DEFAULT_MAX_TOKENS,
        ...completeOverrides(opts, this.conn),
      });
      const text = result.text?.trim();
      if (text && text.length > 0) return text;
      if (opts.throwOnError) {
        throw new AiUnavailableError(emptyReplyMessage(), 'OpenAI complete: empty response', 'http');
      }
      return fallbackText();
    } catch (err) {
      lg.error({ err }, 'complete failed');
      if (opts.throwOnError) {
        if (err instanceof AiUnavailableError) throw err;
        throw new AiUnavailableError(
          unavailableMessage(),
          err instanceof Error ? err.message : 'OpenAI complete failed',
          'http',
        );
      }
      return fallbackText();
    }
  }

  async chat(opts: ChatOptions): Promise<ChatResult> {
    const started = Date.now();
    const toolsAllowed = Boolean(opts.tools && opts.tools.length > 0);
    const body: Record<string, unknown> = {
      model: this.model(opts.model),
      messages: opts.messages.map((m) => this.toApiMessage(m)),
      max_tokens: this.conn?.maxTokens ?? opts.maxTokens ?? DEFAULT_MAX_TOKENS,
    };
    const temperature = opts.temperature ?? this.conn?.temperature;
    if (temperature !== undefined) body.temperature = temperature;
    if (this.thinkingOff()) body.chat_template_kwargs = { enable_thinking: false };
    if (toolsAllowed) {
      body.tools = opts.tools!.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
    }
    if (isYarConnection(this.conn)) {
      body.max_tokens = yarMaxTokens(body.max_tokens as number);
      body.messages = fitYarContext(opts.messages, body.tools, body.max_tokens as number, {
        contextTokens: yarContextTokens(this.conn),
      }).map((m) => this.toApiMessage(m));
    }

    const data = (await postJson(
      `${this.baseUrl()}/chat/completions`,
      { authorization: `Bearer ${this.apiKey}` },
      body,
      'OpenAI chat/completions',
      this.transport(),
    )) as OpenAiResponse;

    const msg = data.choices?.[0]?.message;
    const raw = typeof msg?.content === 'string' ? stripReasoning(msg.content) : '';
    if (!toolsAllowed) {
      // Без переданных инструментов не разбираем ни структурные tool_calls, ни текстовые <tool_call>.
      return withProviderStats(buildResult(raw || undefined, []), data.usage, started, this.conn);
    }

    const toolCalls = (msg?.tool_calls ?? [])
      .map((tc, i): ToolCall => ({
        id: tc.id && tc.id.length > 0 ? tc.id : `call_${i}`,
        name: tc.function?.name ?? '',
        arguments: parseToolArgs(tc.function?.arguments),
      }))
      .filter((tc) => tc.name.length > 0);

    if (toolCalls.length > 0) return withProviderStats(buildResult(raw || undefined, toolCalls), data.usage, started, this.conn);
    // tool_mode=native: модель отдаёт структурные tool_calls, текстовый разбор не нужен.
    if (!parseTextCallsAllowed(this.conn)) {
      return withProviderStats(buildResult(raw || undefined, []), data.usage, started, this.conn);
    }

    /*
     * Структурных вызовов нет — возможно, шлюз их просто не умеет.
     *
     * Локальный шлюз всегда отдаёт tool_calls: null и пишет вызов текстом в
     * content (проверено на боевом на main, instruct и analyst). Разбираем сами:
     * иначе ассистент пересказывает человеку своё намерение вместо того, чтобы
     * найти задачу. Обычный ответ разбор не трогает — в нём вызовов нет.
     */
    const parsed = parseTextToolCalls(raw, opts.tools);
    const fromText = parsed.calls.map((c, i): ToolCall => ({
      id: `call_${i}`,
      name: c.name,
      arguments: c.arguments,
    }));
    return withProviderStats(buildResult(parsed.text || undefined, fromText), data.usage, started, this.conn);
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
  constructor(
    private readonly apiKey: string,
    private readonly conn?: ProviderConnection,
  ) {}

  private model(override?: string | null): string {
    const explicit = (override ?? '').trim();
    if (explicit.length > 0) return explicit;
    if (this.conn) return this.conn.model || ANTHROPIC_DEFAULT_MODEL;
    return (process.env.AI_MODEL ?? '').trim() || ANTHROPIC_DEFAULT_MODEL;
  }
  private baseUrl(): string {
    if (this.conn?.baseUrl) return this.conn.baseUrl.replace(/\/+$/, '');
    return ANTHROPIC_BASE_URL;
  }
  private transport(): Transport {
    if (!this.conn) return {};
    return { safe: true, trustedPrivate: this.conn.trustedPrivate === true, ...(this.conn.timeoutMs ? { timeoutMs: this.conn.timeoutMs } : {}) };
  }

  async complete(opts: CompleteOptions): Promise<string> {
    try {
      const result = await this.chat({
        messages: [
          { role: 'system', content: opts.system || defaultSystemPrompt() },
          { role: 'user', content: opts.prompt ?? '' },
        ],
        maxTokens: this.conn?.maxTokens ?? opts.maxTokens ?? DEFAULT_MAX_TOKENS,
        ...completeOverrides(opts, this.conn),
      });
      const text = result.text?.trim();
      if (text && text.length > 0) return text;
      if (opts.throwOnError) {
        throw new AiUnavailableError(emptyReplyMessage(), 'Anthropic complete: empty response', 'http');
      }
      return fallbackText();
    } catch (err) {
      lg.error({ err }, 'complete failed');
      if (opts.throwOnError) {
        if (err instanceof AiUnavailableError) throw err;
        throw new AiUnavailableError(
          unavailableMessage(),
          err instanceof Error ? err.message : 'Anthropic complete failed',
          'http',
        );
      }
      return fallbackText();
    }
  }

  async chat(opts: ChatOptions): Promise<ChatResult> {
    const toolsAllowed = Boolean(opts.tools && opts.tools.length > 0);
    const system = opts.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const messages = opts.messages
      .filter((m) => m.role !== 'system')
      .map((m) => this.toApiMessage(m));

    const body: Record<string, unknown> = {
      model: this.model(opts.model),
      max_tokens: this.conn?.maxTokens ?? opts.maxTokens ?? DEFAULT_MAX_TOKENS,
      messages,
    };
    if (system.length > 0) body.system = system;
    const temperature = opts.temperature ?? this.conn?.temperature;
    if (temperature !== undefined) body.temperature = temperature;
    if (toolsAllowed) {
      body.tools = opts.tools!.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      }));
    }

    const data = (await postJson(
      `${this.baseUrl()}/messages`,
      { 'x-api-key': this.apiKey, 'anthropic-version': ANTHROPIC_VERSION },
      body,
      'Anthropic messages',
      this.transport(),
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
      } else if (toolsAllowed && block.type === 'tool_use') {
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

export { providerHttp };

const configError = (detail: string): Error => new AiUnavailableError(detail, detail, 'http');

/** Провайдер из записи реестра. Ключ сюда приходит уже расшифрованным и в журнал не пишется. */
export function createProviderFromConnection(conn: ProviderConnection): AiProvider {
  if (!conn.apiKey.trim()) {
    return misconfiguredProvider('Провайдер ИИ настроен без ключа. Укажите ключ в «Настройки → ИИ».', configError);
  }
  if (conn.kind === 'anthropic') return new AnthropicProvider(conn.apiKey, conn);
  return new OpenAiCompatibleProvider(conn.apiKey, conn.kind, conn);
}
