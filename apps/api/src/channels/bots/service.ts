/**
 * Действия с ботами: добавить, подключить приём, отключить, удалить, ответить.
 *
 * Главная защита — от перехвата чужого бота. У бота Telegram один адрес
 * доставки: подключив к нам бота, который сейчас работает в Планфиксе, мы молча
 * отрезали бы Планфикс. Поэтому перед подключением смотрим, куда бот доставляет
 * события сейчас, и чужой адрес — это отказ с объяснением, пока администратор
 * явно не подтвердит.
 */
import { randomBytes } from 'node:crypto';
import { log } from '../../logger.js';
import { botApi, BotApiError } from './bot-api.js';
import {
  botToken, createBot, deleteBot, getBot, markConnected, markDisconnected, markError, replaceToken, restoreSecretHash,
  restoreTokenSnapshot, secretHashOf, setSecretHash, tokenSnapshotOf, type BotRouting, type ChannelBot,
} from './store.js';
import type { BotChannel } from './updates.js';

const lg = log('channel-bots');
const fail = (status: number, message: string, extra: Record<string, unknown> = {}): Error =>
  Object.assign(new Error(message), { status, ...extra });

/** Адрес, по которому платформа будет доставлять события этого бота. */
export const webhookUrl = (baseUrl: string, botId: number): string =>
  `${baseUrl.replace(/\/+$/, '')}/api/inbound/bot/${botId}`;

/**
 * Откуда платформа будет слать вебхуки бота. У Telegram — отдельный публичный
 * адрес из TELEGRAM_WEBHOOK_BASE, если он задан: с адресов Telegram соединение
 * до боевого сервера в России не доходит («Connection timed out», 23.11.2026),
 * и вебхуки идут через ретранслятор, который проксирует /api/inbound/ сюда.
 * MAX и Wazzup до сервера достают сами — им адрес приложения.
 */
export function webhookBaseFor(channel: BotChannel, baseUrl: string): string {
  const relay = channel === 'telegram' ? (process.env.TELEGRAM_WEBHOOK_BASE ?? '').trim() : '';
  return relay || baseUrl;
}

async function tokenOf(id: number): Promise<{ channel: BotChannel; token: string }> {
  const found = await botToken(id);
  if (!found) throw fail(404, 'Бот не найден');
  return found;
}

/** Добавить бота: токен проверяется у платформы, имя и ник берутся оттуда же. */
export async function addBot(input: {
  channel: BotChannel; token: string; greeting: string;
} & BotRouting): Promise<ChannelBot> {
  const identity = await botApi[input.channel].me(input.token);
  return createBot({ ...input, identity });
}

/** Хост для сообщения человеку; неразборчивый адрес целиком не показываем — в нём бывает токен. */
const hostOf = (url: string): string => { try { return new URL(url).host; } catch { return '(некорректный адрес)'; } };
/** Адрес без query: у Wazzup в адресе доставки лежит наш секрет, сравнивать надо без него. */
export const withoutQuery = (url: string): string => url.split('?')[0] ?? url;

/**
 * Одно подключение или отключение бота за раз. Два одновременных подключения
 * оставили бы у платформы один секрет, а в базе хеш другого — и приём молча
 * отвечал бы 401. API — один процесс, поэтому достаточно замка в памяти.
 */
const busyBots = new Set<number>();
async function exclusive<T>(id: number, fn: () => Promise<T>): Promise<T> {
  if (busyBots.has(id)) throw fail(409, 'С этим ботом уже выполняется подключение или отключение. Повторите через минуту.');
  busyBots.add(id);
  try { return await fn(); } finally { busyBots.delete(id); }
}

/** Что будет с той системой, если подключить бота здесь. */
const TAKEOVER_EFFECT: Record<BotChannel, string> = {
  // У бота Telegram один адрес доставки — подключение здесь отрезает ту систему.
  telegram: 'Если подключить его здесь, та система перестанет их получать.',
  // У MAX подписок может быть несколько: сообщения пойдут в обе.
  max: 'Если подключить его здесь, сообщения начнут приходить и туда, и сюда — обращения задвоятся.',
  // У ключа Wazzup один адрес вебхука.
  whatsapp: 'Если подключить интеграцию здесь, та система перестанет получать сообщения WhatsApp.',
};

/**
 * Подключить приём. force — администратор подтвердил, что бот уходит из другой
 * системы. Без него чужой адрес доставки — 409 с именем той системы.
 */
export async function connectBot(id: number, baseUrl: string, force: boolean): Promise<ChannelBot> {
  return exclusive(id, () => connectLocked(id, baseUrl, force));
}

async function connectLocked(id: number, baseUrl: string, force: boolean): Promise<ChannelBot> {
  const { channel, token } = await tokenOf(id);
  const ours = webhookUrl(webhookBaseFor(channel, baseUrl), id);
  if (!/^https:\/\//.test(ours)) throw fail(400, 'Адрес сервера должен начинаться с https://: платформы не шлют события по http');
  const previous = await secretHashOf(id);
  let mine: string | null = null;
  try {
    const foreign = (await botApi[channel].webhookUrls(token)).filter((url) => withoutQuery(url) !== ours);
    if (foreign.length && !force) {
      const hosts = [...new Set(foreign.map(hostOf))];
      throw fail(409, `Бот сейчас получает сообщения в другой системе (${hosts.join(', ')}). ${TAKEOVER_EFFECT[channel]} `
        + 'Для перехода лучше завести нового бота.', { foreign: hosts });
    }
    const secret = randomBytes(24).toString('base64url');
    // Секрет — ДО вызова платформы: Wazzup при подключении сразу шлёт проверочный
    // запрос и без ответа 200 подключение не принимает.
    mine = await setSecretHash(id, secret);
    await botApi[channel].connect(token, ours, secret);
    await markConnected(id);
  } catch (error: unknown) {
    // Не подключились — прежний секрет обратно, но только если с тех пор его
    // никто не поменял (например, не отключил бота): старое не воскрешаем.
    if (mine) {
      await restoreSecretHash(id, previous, mine)
        .catch((restoreError: unknown) => lg.error({ err: restoreError, botId: id }, 'не удалось вернуть прежний секрет бота'));
    }
    if (error instanceof BotApiError) await markError(id, error.message);
    throw error;
  }
  return (await getBot(id))!;
}

export async function disconnectBot(id: number, baseUrl: string): Promise<ChannelBot> {
  return exclusive(id, () => disconnectLocked(id, baseUrl));
}

async function disconnectLocked(id: number, baseUrl: string): Promise<ChannelBot> {
  const { channel, token } = await tokenOf(id);
  const ours = webhookUrl(webhookBaseFor(channel, baseUrl), id);
  try {
    // Бот могли уже перенести в другую систему: у Telegram отключение стирает
    // адрес доставки целиком, поэтому чужой адрес не трогаем — только свой.
    // Сравнение без query: у Wazzup в адресе лежит наш секрет.
    const current = await botApi[channel].webhookUrls(token);
    if (current.length === 0 || current.some((url) => withoutQuery(url) === ours)) await botApi[channel].disconnect(token, ours);
    else lg.warn({ botId: id, hosts: [...new Set(current.map(hostOf))] }, 'бот уже доставляет в другую систему — её адрес не трогаем');
  } catch (error: unknown) {
    if (error instanceof BotApiError) await markError(id, error.message);
    throw error;
  }
  await markDisconnected(id);
  return (await getBot(id))!;
}

/** Удалить бота. Подключённого сначала отключаем у платформы, чтобы она не слала события в пустоту. */
export async function removeBot(id: number, baseUrl: string): Promise<void> {
  const bot = await getBot(id);
  if (!bot) throw fail(404, 'Бот не найден');
  if (bot.connected) {
    try { await disconnectBot(id, baseUrl); } catch (error: unknown) {
      // Не смогли отписать (токен отозван, платформа лежит) — бота всё равно
      // убираем: без строки в таблице наш адрес ответит 404 и платформа отстанет.
      lg.warn({ err: error, botId: id }, 'bot disconnect before delete failed');
    }
  }
  await deleteBot(id);
}

/**
 * Заменить токен того же бота (после /revoke в BotFather или перевыпуска в MAX/Wazzup).
 * Бот остаётся той же строкой: старые обращения отвечают через него, как раньше.
 * Подключённый бот переподключается новым токеном; при сбое переподключения
 * прежний токен и идентичность возвращаются в БД.
 */
export async function changeToken(id: number, token: string, baseUrl: string): Promise<ChannelBot> {
  return exclusive(id, () => changeTokenLocked(id, token, baseUrl));
}

async function changeTokenLocked(id: number, token: string, baseUrl: string): Promise<ChannelBot> {
  const { channel } = await tokenOf(id);
  const current = await getBot(id);
  if (!current) throw fail(404, 'Бот не найден');
  const ours = webhookUrl(webhookBaseFor(channel, baseUrl), id);
  if (current.connected && !/^https:\/\//.test(ours)) {
    throw fail(400, 'Адрес сервера должен начинаться с https://: платформы не шлют события по http');
  }
  const identity = await botApi[channel].me(token);
  let allowExternalIdUpdate = false;
  if (channel === 'whatsapp') {
    // Всегда проверяем текущий вебхук ключа Wazzup независимо от пересечения channelId:
    // ключ мог быть уже привязан к другой системе, и connect(..., true) перехватил бы её вебхук.
    const foreign = (await botApi.whatsapp.webhookUrls(token)).filter((url) => withoutQuery(url) !== ours);
    if (foreign.length) {
      throw fail(409, 'Это токен другого бота. Чтобы подключить другого бота, добавьте его отдельно.');
    }
    allowExternalIdUpdate = true;
  }
  const previousSnapshot = await tokenSnapshotOf(id);
  if (!previousSnapshot) throw fail(404, 'Бот не найден');
  if (!(await replaceToken(id, token, identity, { allowExternalIdUpdate }))) {
    throw fail(409, 'Это токен другого бота. Чтобы подключить другого бота, добавьте его отдельно.');
  }
  const bot = (await getBot(id))!;
  if (!bot.connected) return bot;
  try {
    return await connectLocked(id, baseUrl, true);
  } catch (error: unknown) {
    await restoreTokenSnapshot(id, previousSnapshot)
      .catch((restoreError: unknown) => lg.error({ err: restoreError, botId: id }, 'не удалось вернуть прежний токен бота'));
    throw error;
  }
}

/** Отправить текст пользователю через конкретного бота; via — номер отправки (Wazzup). */
export async function sendViaBot(id: number, to: string, text: string, via?: string): Promise<void> {
  const { channel, token } = await tokenOf(id);
  await botApi[channel].send(token, to, text, via);
}
