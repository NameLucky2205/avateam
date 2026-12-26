// Диспетчер исходящих сообщений по каналам (омниканал). Офлайн-безопасно.
import { sendTelegram } from './telegram.js';
import { sendWhatsApp } from './whatsapp.js';
import { sendMax } from './max.js';
import { channelKeyOf } from './inbound.js';
import { log } from '../logger.js';

/** Дочерний логгер диспетчера каналов. */
const lg = log('channel');

export async function sendToChannel(
  channel: string | undefined,
  externalId: string | undefined,
  text: string
): Promise<boolean> {
  if (!externalId) {
    lg.warn({ channel }, 'нет адреса получателя для канала');
    return false;
  }
  // Принимаем и ключ, и подпись: в обращениях записана подпись («Telegram»).
  switch (channelKeyOf(channel)) {
    case 'telegram': return sendTelegram(externalId, text);
    case 'whatsapp': return sendWhatsApp(externalId, text);
    case 'max': return sendMax(externalId, text);
    default:
      lg.warn({ channel }, 'отправка не поддержана для канала');
      return false;
  }
}
