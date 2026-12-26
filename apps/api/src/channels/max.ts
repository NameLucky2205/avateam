import type { InboundMessage } from './inbound.js';
import { botApi } from './bots/bot-api.js';
import { parseMaxBotUpdate } from './bots/updates.js';
import { log } from '../logger.js';

/** Дочерний логгер канала MAX. */
const lg = log('max');

/**
 * Бот MAX из переменной окружения MAX_BOT_TOKEN (адрес /api/inbound/max/webhook).
 *
 * Основной путь теперь — боты из «Настройки → Каналы» (channels/bots): их
 * может быть несколько, у каждого свой адрес и секрет. Этот адаптер оставлен
 * для совместимости и работает поверх того же разбора и клиента: прежний
 * угадывал форму событий и ходил на устаревший домен с токеном в адресе,
 * которые MAX больше не принимает.
 */

/** Событие MAX → InboundMessage; null — не сообщение клиента (служебное, группа, бот). */
export function parseMaxUpdate(update: unknown): InboundMessage | null {
  const parsed = parseMaxBotUpdate(update);
  if (!parsed || parsed.kind !== 'message') return null;
  return {
    channel: 'max',
    externalId: parsed.chatId,
    from: { name: parsed.sender.name, ...(parsed.sender.username ? { handle: `@${parsed.sender.username}` } : {}) },
    subject: undefined,
    text: parsed.edited ? `(изменено) ${parsed.text}` : parsed.text,
  };
}

/** Ответ через бот из MAX_BOT_TOKEN. Без токена — false без сети. Не бросает. */
export async function sendMax(userId: string | number, text: string): Promise<boolean> {
  const token = process.env.MAX_BOT_TOKEN;
  if (!token) {
    lg.warn('MAX_BOT_TOKEN not set — skip send');
    return false;
  }
  try {
    await botApi.max.send(token, String(userId), text);
    return true;
  } catch (error: unknown) {
    lg.warn({ err: error }, 'sendMessage error');
    return false;
  }
}
