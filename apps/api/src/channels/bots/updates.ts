/**
 * Разбор входящих событий ботов Telegram и MAX в одну форму.
 *
 * Прежний разбор брал только текст: фото, файл или голосовое без подписи
 * пропадали молча, правка сообщения выглядела новым сообщением, а /start
 * превращался в обращение. Здесь событие либо становится сообщением клиента
 * (вложения описаны словами), либо началом диалога, либо отбрасывается.
 *
 * Только личные диалоги: группы и каналы поддержка через бота не ведёт.
 * Чистые функции, вход — unknown, исключений не бросают.
 */

/** whatsapp — через Wazzup: «бот» здесь — интеграция Wazzup по ключу API со всеми её номерами. */
export type BotChannel = 'telegram' | 'max' | 'whatsapp';

export interface BotSender {
  /** Постоянный id пользователя у платформы — по нему клиент узнаётся в следующий раз. */
  userId: string;
  name: string;
  username?: string;
  /** Телефон в формате +7…, если платформа его знает (WhatsApp). */
  phone?: string;
}

export type BotUpdate =
  | {
      kind: 'message';
      /** Уникален для события: повтор доставки с тем же ключом пропускается. */
      key: string;
      /** Куда отвечать: chat.id у Telegram, user_id у MAX. */
      chatId: string;
      sender: BotSender;
      text: string;
      edited: boolean;
      /** С какого номера отвечать (channelId Wazzup): у интеграции их несколько. */
      via?: string;
      /** Файлы клиента: откуда их скачать (их сохраняет воркер, channels/bots/files.ts). */
      files?: ChannelFile[];
    }
  | { kind: 'start'; key: string; chatId: string; sender: BotSender };

type Obj = Record<string, unknown>;

const isObj = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value);
/** Длиннее платформы не пропускают (сообщение 4096, подпись 1024), выше — мусор. */
const MAX_TEXT = 20_000;
const MAX_NAME = 200;
/**
 * Строка без нулевого символа: PostgreSQL отвергает \u0000 в text, запись
 * падает, платформа повторяет доставку — и так до отписки бота.
 */
const str = (value: unknown, limit = MAX_TEXT): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const clean = value.replace(/\u0000/g, '').trim();
  if (!clean) return undefined;
  const cut = clean.slice(0, limit);
  // Не оставлять половинку эмодзи на конце: одиночную половину символа база отвергает.
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
};
/** Подпись вложения по типу из внешнего поля: только свои ключи, без свойств объекта. */
const labelOf = (labels: Record<string, string>, type: unknown): string =>
  (typeof type === 'string' && Object.hasOwn(labels, type) ? labels[type] : undefined) ?? '[Вложение]';
const name = (value: unknown): string | undefined => str(value, MAX_NAME);
const id = (value: unknown): string | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? String(value) : str(value);

function fullName(first: unknown, last: unknown): string | undefined {
  const full = [name(first), name(last)].filter(Boolean).join(' ');
  return full ? full.slice(0, MAX_NAME) : undefined;
}

/** Текст сообщения: пометки вложений, затем подпись или текст. */
function compose(labels: string[], text: string | undefined): string {
  return [...labels, text].filter(Boolean).join(' ');
}

// --- Файлы ---------------------------------------------------------------

/**
 * Файл клиента. Было: вложение превращалось в надпись «[Фото]», сам файл
 * терялся (аудит 12.10.2026). ref — у Telegram номер файла (file_id), у MAX и
 * Wazzup — ссылка https.
 */
export type ChannelFileKind = 'photo' | 'file' | 'video' | 'audio' | 'voice';
export interface ChannelFile { kind: ChannelFileKind; ref: string; name?: string; size?: number; mime?: string }

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

/** Только https: ссылка из вебхука — данные платформы, file:// или http:// не скачиваем. */
function httpsUrl(value: unknown): string | undefined {
  const raw = str(value, 2000);
  if (!raw) return undefined;
  try { return new URL(raw).protocol === 'https:' ? raw : undefined; } catch { return undefined; }
}

function fileOf(kind: ChannelFileKind, ref: string | undefined, extra: Obj = {}): ChannelFile[] {
  if (!ref) return [];
  const fileName = name(extra.file_name ?? extra.filename);
  const size = num(extra.file_size ?? extra.size);
  const mime = str(extra.mime_type, 100);
  return [{ kind, ref, ...(fileName ? { name: fileName } : {}), ...(size != null ? { size } : {}), ...(mime ? { mime } : {}) }];
}

// --- Telegram ------------------------------------------------------------

const TG_START = /^\/start(?:@\w+)?(?:\s|$)/;

function tgAttachments(message: Obj): string[] {
  const labels: string[] = [];
  if (Array.isArray(message.photo)) labels.push('[Фото]');
  if (isObj(message.document)) labels.push(str(message.document.file_name) ? `[Файл: ${str(message.document.file_name)}]` : '[Файл]');
  if (isObj(message.voice)) labels.push('[Голосовое сообщение]');
  if (isObj(message.audio)) labels.push('[Аудио]');
  if (isObj(message.video) || isObj(message.video_note)) labels.push('[Видео]');
  if (isObj(message.animation)) labels.push('[Анимация]');
  if (isObj(message.sticker)) labels.push(str(message.sticker.emoji) ? `[Стикер ${str(message.sticker.emoji)}]` : '[Стикер]');
  if (isObj(message.contact)) labels.push(`[Контакт: ${[str(message.contact.first_name), str(message.contact.phone_number)].filter(Boolean).join(', ')}]`);
  if (isObj(message.location)) labels.push('[Геопозиция]');
  return labels;
}

/** Фото — самый крупный вариант; документ, голос, аудио, видео — как есть. */
function tgFiles(message: Obj): ChannelFile[] {
  const photos = Array.isArray(message.photo) ? message.photo.filter(isObj) : [];
  const biggest = [...photos].sort((a, b) => (num(b.file_size) ?? num(b.width) ?? 0) - (num(a.file_size) ?? num(a.width) ?? 0))[0];
  const one = (kind: ChannelFileKind, v: unknown) => (isObj(v) ? fileOf(kind, str(v.file_id), v) : []);
  return [
    ...(biggest ? fileOf('photo', str(biggest.file_id), biggest) : []),
    ...one('file', message.document), ...one('voice', message.voice), ...one('audio', message.audio),
    ...one('video', message.video), ...one('video', message.video_note),
  ];
}

export function parseTelegramBotUpdate(update: unknown): BotUpdate | null {
  if (!isObj(update) || typeof update.update_id !== 'number') return null;
  const edited = !isObj(update.message) && isObj(update.edited_message);
  const message = isObj(update.message) ? update.message : isObj(update.edited_message) ? update.edited_message : null;
  if (!message || !isObj(message.chat) || message.chat.type !== 'private') return null;
  const from = isObj(message.from) ? message.from : {};
  if (from.is_bot === true) return null;
  const chatId = id(message.chat.id);
  if (!chatId) return null;
  const sender: BotSender = {
    userId: id(from.id) ?? chatId,
    name: fullName(from.first_name, from.last_name) ?? name(from.username) ?? 'Пользователь Telegram',
    ...(name(from.username) ? { username: name(from.username) } : {}),
  };
  const key = `u:${update.update_id}`;
  const plain = str(message.text);
  if (!edited && plain && TG_START.test(plain)) return { kind: 'start', key, chatId, sender };
  const text = compose(tgAttachments(message), plain ?? str(message.caption));
  const files = tgFiles(message);
  return text ? { kind: 'message', key, chatId, sender, text, edited, ...(files.length ? { files } : {}) } : null;
}

// --- MAX -----------------------------------------------------------------

const MAX_ATTACHMENT: Record<string, string> = {
  image: '[Фото]', video: '[Видео]', audio: '[Аудио]', sticker: '[Стикер]',
  contact: '[Контакт]', location: '[Геопозиция]', share: '[Ссылка]',
};

function maxAttachments(body: Obj): string[] {
  if (!Array.isArray(body.attachments)) return [];
  return body.attachments.filter(isObj).map((a) => {
    if (a.type === 'file') return str(a.filename) ? `[Файл: ${str(a.filename)}]` : '[Файл]';
    return labelOf(MAX_ATTACHMENT, a.type);
  });
}

function maxSender(user: unknown): BotSender | null {
  if (!isObj(user) || user.is_bot === true) return null;
  const userId = id(user.user_id);
  if (!userId) return null;
  return {
    userId,
    // name помечено устаревшим, но у старых аккаунтов бывает единственным.
    name: fullName(user.first_name, user.last_name) ?? name(user.name) ?? name(user.username) ?? 'Пользователь MAX',
    ...(name(user.username) ? { username: name(user.username) } : {}),
  };
}

const MAX_FILE_KIND: Record<string, ChannelFileKind> = { image: 'photo', file: 'file', video: 'video', audio: 'audio' };

function maxFiles(body: Obj): ChannelFile[] {
  if (!Array.isArray(body.attachments)) return [];
  return body.attachments.filter(isObj).flatMap((a) => {
    const kind = typeof a.type === 'string' && Object.hasOwn(MAX_FILE_KIND, a.type) ? MAX_FILE_KIND[a.type] : undefined;
    return kind && isObj(a.payload) ? fileOf(kind, httpsUrl(a.payload.url), a) : [];
  });
}

export function parseMaxBotUpdate(update: unknown): BotUpdate | null {
  if (!isObj(update)) return null;
  const type = update.update_type;
  const at = id(update.timestamp) ?? '0';

  if (type === 'bot_started') {
    const sender = maxSender(update.user);
    return sender ? { kind: 'start', key: `s:${sender.userId}:${at}`, chatId: sender.userId, sender } : null;
  }
  if (type !== 'message_created' && type !== 'message_edited') return null;

  const message = update.message;
  if (!isObj(message) || !isObj(message.recipient) || message.recipient.chat_type !== 'dialog' || !isObj(message.body)) return null;
  const sender = maxSender(message.sender);
  const mid = str(message.body.mid);
  if (!sender || !mid) return null;
  const text = compose(maxAttachments(message.body), str(message.body.text));
  if (!text) return null;
  const edited = type === 'message_edited';
  const files = maxFiles(message.body);
  return { kind: 'message', key: edited ? `e:${mid}:${at}` : `m:${mid}`, chatId: sender.userId, sender, text, edited,
    ...(files.length ? { files } : {}) };
}

// --- WhatsApp через Wazzup -----------------------------------------------

const WAZZUP_ATTACHMENT: Record<string, string> = {
  image: '[Фото]', video: '[Видео]', audio: '[Аудио]', document: '[Файл]',
  vcard: '[Контакт]', geo: '[Геопозиция]', location: '[Геопозиция]', sticker: '[Стикер]',
};
const DIGITS = /^\d{5,20}$/;
const WAZZUP_FILE_KIND: Record<string, ChannelFileKind> = { image: 'photo', video: 'video', audio: 'audio', document: 'file' };

function wazzupMessage(m: Obj): BotUpdate | null {
  // Только входящие: эхо — наши же исходящие (в том числе ответы из другой
  // системы), а статус «sent»/«delivered» без признака эха — тоже наш ответ.
  // Пропусти мы их — автоответ сценария отвечал бы сам себе по кругу.
  if (m.isEcho === true || m.isEcho === 'true' || m.isDeleted === true || m.chatType !== 'whatsapp') return null;
  if (m.status !== undefined && m.status !== 'inbound') return null;
  const chatId = str(m.chatId, 32);
  const messageId = str(m.messageId, 100);
  if (!chatId || !DIGITS.test(chatId) || !messageId) return null;
  const label = m.type && m.type !== 'text' ? labelOf(WAZZUP_ATTACHMENT, m.type) : undefined;
  const uri = label ? str(m.contentUri, 2000) : undefined;
  const body = compose(label ? [label] : [], str(m.text));
  const text = [body, uri].filter(Boolean).join('\n');
  if (!text) return null;
  const phone = `+${chatId}`;
  const edited = m.isEdited === true;
  const fileKind = typeof m.type === 'string' && Object.hasOwn(WAZZUP_FILE_KIND, m.type) ? WAZZUP_FILE_KIND[m.type] : undefined;
  const files = fileKind ? fileOf(fileKind, httpsUrl(m.contentUri)) : [];
  return {
    kind: 'message',
    key: edited ? `we:${messageId}:${str(m.dateTime, 40) ?? ''}` : `w:${messageId}`,
    chatId,
    ...(str(m.channelId, 100) ? { via: str(m.channelId, 100) } : {}),
    edited,
    text,
    sender: { userId: chatId, name: name(isObj(m.contact) ? m.contact.name : undefined) ?? phone, phone },
    ...(files.length ? { files } : {}),
  };
}

/** Вебхук Wazzup: пачка сообщений (и статусов) → сообщения клиентов WhatsApp. */
export function parseWazzupWebhook(body: unknown): BotUpdate[] {
  if (!isObj(body) || !Array.isArray(body.messages)) return [];
  return body.messages.filter(isObj).map(wazzupMessage).filter((u): u is BotUpdate => u !== null);
}
