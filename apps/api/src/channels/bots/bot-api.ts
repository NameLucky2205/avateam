/**
 * Клиенты Bot API Telegram и MAX с одинаковым интерфейсом: кто бот, подключить
 * и отключить приём, где сейчас его вебхук, ответить пользователю.
 *
 * Токен — аргумент вызова, а не переменная окружения: ботов теперь несколько,
 * у каждого свой. MAX сверен с dev.max.ru (октябрь 2026): домен
 * platform-api2.max.ru, токен только заголовком Authorization (в query больше
 * не принимается), получатель ответа — в query, в теле только текст.
 *
 * Ошибки — BotApiError с фразой для человека; ответ платформы уходит в журнал.
 * MAX ходит своим транспортом с корнем Минцифры (max-tls.ts), остальные — fetch.
 */
import { randomUUID } from 'node:crypto';
import { log } from '../../logger.js';
import { maxTransport, type Transport } from './max-tls.js';
import type { BotChannel } from './updates.js';

const lg = log('bot-api');
const TIMEOUT_MS = 10_000;
const TG_LIMIT = 4096;
const MAX_LIMIT = 4000;

export class BotApiError extends Error {
  /** 422, а не 5xx: последний обработчик показывает человеку только ошибки ниже 500. */
  readonly status = 422;
  constructor(message: string) { super(message); this.name = 'BotApiError'; }
}

export interface BotIdentity { externalId: string; username: string; title: string }

export interface BotClient {
  me(token: string): Promise<BotIdentity>;
  connect(token: string, url: string, secret: string): Promise<void>;
  disconnect(token: string, url: string): Promise<void>;
  /** Адреса, куда платформа сейчас доставляет события бота. */
  webhookUrls(token: string): Promise<string[]>;
  /** via — с какого номера отвечать (Wazzup); Telegram и MAX его не используют. */
  send(token: string, to: string, text: string, via?: string): Promise<void>;
}

/** Разбить длинный ответ на части не длиннее max: по абзацам, затем по символам. */
export function splitText(text: string, max: number): string[] {
  const parts: string[] = [];
  let current = '';
  for (const paragraph of text.split('\n\n')) {
    const joined = current ? `${current}\n\n${paragraph}` : paragraph;
    if (joined.length <= max) { current = joined; continue; }
    if (current) parts.push(current);
    let rest = paragraph;
    while (rest.length > max) {
      // Не разрезать эмодзи и другие символы из двух половинок UTF-16.
      const cut = /[\uD800-\uDBFF]/.test(rest[max - 1] ?? '') ? max - 1 : max;
      parts.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    current = rest;
  }
  if (current || parts.length === 0) parts.push(current);
  return parts;
}

interface Answer { status: number; body: Record<string, unknown> }

/** Код ошибки (строкой), если он есть: у node:https — свой, у fetch — у причины. */
function codeOf(value: unknown): string | undefined {
  return typeof value === 'object' && value && typeof (value as { code?: unknown }).code === 'string'
    ? (value as { code: string }).code : undefined;
}

/** Вид сетевой ошибки без её текста: имя и код (свой или причины). */
function failureKind(error: unknown): { name: string; code?: string } {
  const name = error instanceof Error ? error.name : typeof error;
  const code = codeOf(error) ?? codeOf(error instanceof Error ? (error as { cause?: unknown }).cause : undefined);
  return code ? { name, code } : { name };
}

const viaFetch: Transport = async (url, init, signal) => {
  const response = await fetch(url, { ...init, signal });
  return { status: response.status, text: await response.text() };
};

async function call(platform: string, url: string, init: RequestInit, transport: Transport = viaFetch): Promise<Answer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const { status, text } = await transport(url, init, controller.signal);
    let body: Record<string, unknown> = {};
    try { body = text ? (JSON.parse(text) as Record<string, unknown>) : {}; } catch { body = { raw: text.slice(0, 200) }; }
    return { status, body };
  } catch (error: unknown) {
    // Только вид ошибки, не её текст: у сбоя разбора адреса или заголовка в
    // тексте оказывается сам токен (`/bot<токен>/…`, `Authorization: <токен>`).
    lg.warn({ platform, failure: failureKind(error) }, 'bot api unreachable');
    throw new BotApiError(`${platform} не отвечает. Повторите попытку через минуту.`);
  } finally {
    clearTimeout(timer);
  }
}

// --- Telegram ------------------------------------------------------------

const tgBase = (): string => process.env.TELEGRAM_API_BASE || 'https://api.telegram.org';

async function tg(token: string, method: string, payload?: unknown): Promise<unknown> {
  const answer = await call('Telegram', `${tgBase()}/bot${token}/${method}`, payload === undefined
    ? { method: 'GET' }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  if (answer.status === 401 || answer.status === 404) {
    throw new BotApiError('Telegram не принял токен бота. Проверьте, что он скопирован из @BotFather целиком.');
  }
  if (answer.body.ok !== true) {
    lg.warn({ method, status: answer.status, description: answer.body.description }, 'telegram api error');
    throw new BotApiError(`Telegram ответил ошибкой: ${String(answer.body.description ?? answer.status)}`);
  }
  return answer.body.result;
}

const telegram: BotClient = {
  async me(token) {
    const bot = (await tg(token, 'getMe')) as Record<string, unknown>;
    return { externalId: String(bot.id), username: String(bot.username ?? ''), title: String(bot.first_name ?? bot.username ?? 'Бот') };
  },
  async connect(token, url, secret) {
    await tg(token, 'setWebhook', { url, secret_token: secret, allowed_updates: ['message', 'edited_message'] });
  },
  async disconnect(token) {
    await tg(token, 'deleteWebhook', { drop_pending_updates: false });
  },
  async webhookUrls(token) {
    const info = (await tg(token, 'getWebhookInfo')) as Record<string, unknown>;
    return typeof info.url === 'string' && info.url ? [info.url] : [];
  },
  async send(token, to, text) {
    for (const part of splitText(text, TG_LIMIT)) await tg(token, 'sendMessage', { chat_id: to, text: part });
  },
};

// --- MAX -----------------------------------------------------------------

const maxBase = (): string => process.env.MAX_BASE_URL || 'https://platform-api2.max.ru';

async function maxCall(token: string, method: string, path: string, payload?: unknown): Promise<Record<string, unknown>> {
  // Свой транспорт: сертификат MAX выдан центром Минцифры, которого нет в наборе Node.
  const answer = await call('MAX', `${maxBase()}${path}`, {
    method,
    headers: { Authorization: token, ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  }, maxTransport);
  if (answer.status === 401) {
    throw new BotApiError('MAX не принял токен бота. Возьмите токен в business.max.ru → «Чат-боты».');
  }
  // 3xx — тоже ошибка: транспорт MAX редиректы не выполняет, а пустой ответ
  // «успеха» записал бы боту пустые id и имя.
  if (answer.status >= 300 || answer.body.success === false) {
    lg.warn({ path, status: answer.status, message: answer.body.message }, 'max api error');
    throw new BotApiError(`MAX ответил ошибкой: ${String(answer.body.message ?? answer.status)}`);
  }
  return answer.body;
}

const max: BotClient = {
  async me(token) {
    const bot = await maxCall(token, 'GET', '/me');
    const title = [bot.first_name, bot.last_name].filter((v) => typeof v === 'string' && v).join(' ');
    return { externalId: String(bot.user_id), username: String(bot.username ?? ''), title: title || String(bot.name ?? 'Бот') };
  },
  async connect(token, url, secret) {
    await maxCall(token, 'POST', '/subscriptions', { url, update_types: ['message_created', 'message_edited', 'bot_started'], secret });
  },
  async disconnect(token, url) {
    await maxCall(token, 'DELETE', `/subscriptions?url=${encodeURIComponent(url)}`);
  },
  async webhookUrls(token) {
    const body = await maxCall(token, 'GET', '/subscriptions');
    const list = Array.isArray(body.subscriptions) ? body.subscriptions : [];
    return list.map((s) => (typeof s === 'object' && s && typeof (s as { url?: unknown }).url === 'string' ? (s as { url: string }).url : ''))
      .filter(Boolean);
  },
  async send(token, to, text) {
    for (const part of splitText(text, MAX_LIMIT)) {
      await maxCall(token, 'POST', `/messages?user_id=${encodeURIComponent(to)}`, { text: part });
    }
  },
};

// --- WhatsApp через Wazzup (сверено с wazzup24.ru/help/api-ru, октябрь 2026) --

const wzBase = (): string => process.env.WAZZUP_API_BASE || 'https://api.wazzup24.com';
const WZ_LIMIT = 10_000;
/** Подписки, которые нам не нужны: контакты и сделки ведёт AVATEAM, а не Wazzup. */
const WZ_OTHER_SUBSCRIPTIONS = { contactsAndDealsCreation: false, channelsUpdates: false, templateStatus: false };

async function wz(token: string, method: string, path: string, payload?: unknown): Promise<unknown> {
  const answer = await call('Wazzup', `${wzBase()}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  if (answer.status === 401 || answer.status === 403) {
    throw new BotApiError('Wazzup не принял ключ API. Возьмите ключ в личном кабинете Wazzup: «Интеграции» → «API».');
  }
  if (answer.status >= 400) {
    lg.warn({ path, status: answer.status, error: answer.body.error }, 'wazzup api error');
    throw new BotApiError(`Wazzup ответил ошибкой: ${String(answer.body.error ?? answer.status)}`);
  }
  return answer.body;
}

interface WazzupChannel { channelId: string; transport: string; plainId: string }

/** Текущий адрес вебхука ключа Wazzup; пусто — не задан. */
async function wazzupWebhook(token: string): Promise<string> {
  const state = (await wz(token, 'GET', '/v3/webhooks')) as { webhooksUri?: unknown };
  return typeof state.webhooksUri === 'string' ? state.webhooksUri.trim() : '';
}

const whatsapp: BotClient = {
  /** «Бот» Wazzup — интеграция по ключу со всеми её номерами WhatsApp (как в Планфиксе). */
  async me(token) {
    const list = await wz(token, 'GET', '/v3/channels');
    const numbers = (Array.isArray(list) ? list : [])
      .filter((c): c is WazzupChannel => typeof c === 'object' && c !== null && (c as WazzupChannel).transport === 'whatsapp'
        && typeof (c as WazzupChannel).channelId === 'string' && (c as WazzupChannel).channelId.trim().length > 0);
    if (!numbers.length) throw new BotApiError('В интеграции Wazzup нет номеров WhatsApp. Подключите номер в личном кабинете Wazzup.');
    const ids = [...new Set(numbers.map((c) => c.channelId.trim()))].sort();
    const phones = numbers.map((c) => String(c.plainId)).sort();
    return { externalId: ids.join(','), username: phones.join(', '), title: `WhatsApp ${phones.join(', ')}` };
  },
  async connect(token, url, secret) {
    // Заголовков Wazzup не шлёт — секрет в адресе (он разрешён и вырезается из журналов).
    await wz(token, 'PATCH', '/v3/webhooks', {
      webhooksUri: `${url}?secret=${encodeURIComponent(secret)}`,
      subscriptions: { messagesAndStatuses: true, ...WZ_OTHER_SUBSCRIPTIONS },
    });
  },
  async disconnect(token, url) {
    // Адрес — тот, что стоит сейчас (с нашим секретом): если Wazzup проверяет
    // адрес и при отключении, проверка пройдёт — секрет мы ещё не стёрли.
    const current = await wazzupWebhook(token);
    const uri = current && current.split('?')[0] === url ? current : url;
    await wz(token, 'PATCH', '/v3/webhooks', { webhooksUri: uri, subscriptions: { messagesAndStatuses: false, ...WZ_OTHER_SUBSCRIPTIONS } });
  },
  async webhookUrls(token) {
    // Адрес считается занятым и при выключенных подписках: наш PATCH всё равно
    // перезапишет его и выключит чужие подписки — значит, это чужая интеграция.
    const current = await wazzupWebhook(token);
    return current ? [current] : [];
  },
  async send(token, to, text, via) {
    if (!via) {
      throw new BotApiError('Сообщение не отправлено: не известно, с какого номера WhatsApp отвечать. Дождитесь нового сообщения клиента.');
    }
    for (const part of splitText(text, WZ_LIMIT)) {
      // crmMessageId — наш id сообщения в Wazzup: по нему видно, какое сообщение
      // отправили мы. От повтора нажатия он не защищает — id новый при каждом вызове.
      await wz(token, 'POST', '/v3/message', { channelId: via, chatType: 'whatsapp', chatId: to, text: part, crmMessageId: randomUUID() });
    }
  },
};

export const botApi: Record<BotChannel, BotClient> = { telegram, max, whatsapp };
