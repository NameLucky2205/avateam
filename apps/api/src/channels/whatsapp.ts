import type { InboundMessage } from './inbound.js';
import { log } from '../logger.js';

/** Дочерний логгер канала WhatsApp. */
const lg = log('whatsapp');

/**
 * Адаптер WhatsApp Cloud API: разбор входящих webhook-обновлений + отправка ответов.
 *
 * `parseWhatsAppUpdate` — чистая функция: webhook-обновление Cloud API → InboundMessage.
 * `sendWhatsApp` — исходящая отправка через Graph API; offline-safe без токена/phone id.
 */

// --- Константы ----------------------------------------------------------

const SEND_TIMEOUT_MS = 10_000;
const GRAPH_VERSION = 'v21.0';
const GRAPH_BASE = 'https://graph.facebook.com';

// --- Внутренние типы WhatsApp Cloud API (минимально необходимый срез) ---

interface WaParsed {
  from: string;
  name: string;
  text: string;
}

// --- Безопасные узкие проверки (вход — unknown) -------------------------

/** Запись (объект, не null, не массив). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Первый элемент массива записей, либо null. */
function firstRecord(value: unknown): Record<string, unknown> | null {
  if (!Array.isArray(value)) return null;
  const first = value[0];
  return isRecord(first) ? first : null;
}

/** Необязательная непустая строка: либо непустая строка, либо undefined. */
function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Имя из contacts[0].profile.name; защита на каждом уровне доступа. */
function contactName(value: unknown): string | undefined {
  const contact = firstRecord(value);
  if (!contact) return undefined;
  const profile = contact.profile;
  if (!isRecord(profile)) return undefined;
  return nonEmptyString(profile.name);
}

/**
 * Валидация текстового сообщения Cloud API: messages[0] с `from` (отправитель)
 * и непустым `text.body`. Возвращает null для статусов, нетекстовых типов и
 * сообщений с отсутствующими полями.
 */
function asWaMessage(value: unknown): { from: string; text: string } | null {
  const message = firstRecord(value);
  if (!message) return null;

  const from = nonEmptyString(message.from);
  if (!from) return null;

  const text = message.text;
  if (!isRecord(text)) return null;
  const body = nonEmptyString(text.body);
  if (!body) return null;

  return { from, text: body };
}

// --- Публичный API ------------------------------------------------------

/**
 * Преобразовать webhook-обновление WhatsApp Cloud API в InboundMessage.
 *
 * Ожидает форму `entry[0].changes[0].value` с массивами `messages` и
 * (опционально) `contacts`. Возвращает `null` для status-колбэков, нетекстовых
 * сообщений и при отсутствии обязательных полей. Никогда не бросает исключений.
 *
 * `externalId` = `message.from` (телефон/WA id отправителя) — стабильная цель
 * для ответа через {@link sendWhatsApp}.
 */
export function parseWhatsAppUpdate(update: unknown): InboundMessage | null {
  if (!isRecord(update)) return null;

  const entry = firstRecord(update.entry);
  if (!entry) return null;

  const change = firstRecord(entry.changes);
  if (!change) return null;

  const value = change.value;
  if (!isRecord(value)) return null;

  const message = asWaMessage(value.messages);
  if (!message) return null;

  const parsed: WaParsed = {
    from: message.from,
    name: contactName(value.contacts) ?? message.from,
    text: message.text,
  };

  return {
    channel: 'whatsapp',
    externalId: String(parsed.from),
    from: { name: parsed.name, phone: parsed.from },
    subject: undefined,
    text: parsed.text,
  };
}

/**
 * Отправить текстовое сообщение через WhatsApp Cloud API (Graph API).
 *
 * Токен и phone id читаются из `WHATSAPP_TOKEN` / `WHATSAPP_PHONE_ID`. Без
 * любого из них — предупреждение и `false` (offline-safe, без сети). Иначе —
 * POST на `/{phoneId}/messages` с таймаутом {@link SEND_TIMEOUT_MS}. Возвращает
 * `true` на HTTP 200/201; любая ошибка логируется и приводит к `false`. Не бросает.
 */
export async function sendWhatsApp(toPhone: string, text: string): Promise<boolean> {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_ID;
  if (!token || !phoneId) {
    lg.warn('WHATSAPP_TOKEN/PHONE_ID not set — skip send');
    return false;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);

  try {
    const response = await fetch(`${GRAPH_BASE}/${GRAPH_VERSION}/${phoneId}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: toPhone,
        type: 'text',
        text: { body: text },
      }),
      signal: controller.signal,
    });

    if (response.status === 200 || response.status === 201) return true;
    lg.warn(`send failed: HTTP ${response.status}`);
    return false;
  } catch (error: unknown) {
    lg.warn({ err: error }, 'send error');
    return false;
  } finally {
    clearTimeout(timer);
  }
}
