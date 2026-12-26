import type { InboundMessage } from './inbound.js';
import { log } from '../logger.js';

/** Дочерний логгер канала Telegram. */
const lg = log('telegram');

/**
 * Адаптер Telegram Bot API: разбор входящих обновлений + отправка ответов.
 *
 * `parseTelegramUpdate` — чистая функция: webhook-обновление Telegram → InboundMessage.
 * `sendTelegram` — исходящая отправка через Bot API; offline-safe без токена.
 */

// --- Константы ----------------------------------------------------------

const DEFAULT_NAME = 'Telegram user';
const SEND_TIMEOUT_MS = 10_000;
const DEFAULT_API_BASE = 'https://api.telegram.org';

// --- Внутренние типы Telegram (минимально необходимый срез) -------------

interface TgFrom {
  first_name?: string;
  last_name?: string;
  username?: string;
}

interface TgMessage {
  chat: { id: number | string };
  from?: TgFrom;
  text: string;
}

// --- Безопасные узкие проверки (вход — unknown) -------------------------

/** Запись (объект, не null, не массив). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Необязательная строка: либо строка, либо отсутствует. */
function optString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Валидация сообщения Telegram: chat.id (number|string) + непустой text. */
function asTgMessage(value: unknown): TgMessage | null {
  if (!isRecord(value)) return null;

  const chat = value.chat;
  if (!isRecord(chat)) return null;
  const chatId = chat.id;
  if (typeof chatId !== 'number' && typeof chatId !== 'string') return null;

  const text = value.text;
  if (typeof text !== 'string' || text.length === 0) return null;

  const rawFrom = value.from;
  const from: TgFrom | undefined = isRecord(rawFrom)
    ? {
        first_name: optString(rawFrom.first_name),
        last_name: optString(rawFrom.last_name),
        username: optString(rawFrom.username),
      }
    : undefined;

  return { chat: { id: chatId }, from, text };
}

/** Отображаемое имя: «Имя Фамилия» → username → дефолт. */
function displayName(from: TgFrom | undefined): string {
  const full = [from?.first_name, from?.last_name].filter(Boolean).join(' ');
  if (full.length > 0) return full;
  if (from?.username) return from.username;
  return DEFAULT_NAME;
}

// --- Публичный API ------------------------------------------------------

/**
 * Преобразовать обновление Telegram Bot API в InboundMessage.
 *
 * Принимает стандартное `{ message: {...} }`; при отсутствии — fallback на
 * `edited_message`. Возвращает `null` для сервисных апдейтов, колбэков и
 * сообщений без текста. Никогда не бросает исключений.
 *
 * `externalId` = chat.id — стабилен в рамках диалога, поэтому пригоден как
 * адрес для ответа через {@link sendTelegram}.
 */
export function parseTelegramUpdate(update: unknown): InboundMessage | null {
  if (!isRecord(update)) return null;

  const message = asTgMessage(update.message) ?? asTgMessage(update.edited_message);
  if (!message) return null;

  const username = message.from?.username;

  return {
    channel: 'telegram',
    externalId: String(message.chat.id),
    from: {
      name: displayName(message.from),
      handle: username ? `@${username}` : undefined,
    },
    subject: undefined,
    text: message.text,
  };
}

/**
 * Отправить текстовое сообщение через Telegram Bot API.
 *
 * Токен читается из `TELEGRAM_BOT_TOKEN`. Без токена — предупреждение и
 * `false` (offline-safe, без сети). При наличии токена — POST на
 * `sendMessage` с таймаутом {@link SEND_TIMEOUT_MS}. Возвращает `true` только
 * на HTTP 200; любая ошибка логируется и приводит к `false`. Не бросает.
 */
export async function sendTelegram(chatId: string | number, text: string): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    lg.warn('TELEGRAM_BOT_TOKEN not set — skip send');
    return false;
  }

  // Читается на каждый вызов (не модульная константа) — переопределяется в
  // тестах реальным локальным HTTP-сервером вместо мока; пригодится и для
  // self-hosted Telegram Bot API Server, в проде не задаётся.
  const apiBase = process.env.TELEGRAM_API_BASE || DEFAULT_API_BASE;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);

  try {
    const response = await fetch(`${apiBase}/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
      signal: controller.signal,
    });

    if (response.status === 200) return true;
    lg.warn(`sendMessage failed: HTTP ${response.status}`);
    return false;
  } catch (error: unknown) {
    lg.warn({ err: error }, 'sendMessage error');
    return false;
  } finally {
    clearTimeout(timer);
  }
}
