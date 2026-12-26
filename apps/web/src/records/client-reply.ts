// Для обращений канал определяется сервером по входящему сообщению и правам.
const MESSENGERS: Record<string, string> = {
  telegram: 'Telegram', max: 'MAX', whatsapp: 'WhatsApp', email: 'E-mail', 'e-mail': 'E-mail',
};

export function replyChannelLabel(channel: string | null | undefined): string | null {
  return channel ? MESSENGERS[channel] ?? null : null;
}

/** Название канала для подписи поля ответа; null — отвечать некуда. */
export function clientReplyChannel(data: Record<string, unknown> | null | undefined): string | null {
  const raw = data?.channelKey ?? data?.channel;
  const key = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  const label = MESSENGERS[key];
  const to = data?.externalId != null ? String(data.externalId).trim() : '';
  return label && to ? label : null;
}

