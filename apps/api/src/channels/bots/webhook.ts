/**
 * Приём событий ботов: POST /api/inbound/bot/:id.
 *
 * У каждого бота свой адрес и свой секрет. Telegram и MAX присылают секрет
 * заголовком (X-Telegram-Bot-Api-Secret-Token, X-Max-Bot-Api-Secret). Wazzup
 * заголовков не шлёт — его секрет в адресе (?secret=). Поэтому адрес приёма
 * в журналы не пишем: pino вырезает secret из url и query (security/log-redact.ts),
 * а nginx для /api/inbound не ведёт журнал доступа и пишет только крит. ошибки.
 *
 * Коды ответа важны платформе: 200 — принято (или сознательно пропущено),
 * ошибка обработки — 500, и платформа повторит доставку. Отметка о приёме
 * откатывается вместе с обработкой, так что повтор не будет пропущен.
 */
import { runWithAccount } from '../../db.js';
import { log } from '../../logger.js';
import { claimBotEvent, ingestBotMessage, type InboundBot } from '../inbound.js';
import { sendViaBot } from './service.js';
import { botForWebhook, secretMatches, type WebhookBot } from './store.js';
import {
  parseMaxBotUpdate, parseTelegramBotUpdate, parseWazzupWebhook, type BotChannel, type BotUpdate,
} from './updates.js';

const lg = log('bot-webhook');

/** Где платформа присылает секрет: Telegram и MAX — заголовком, Wazzup заголовков не шлёт — в адресе. */
const SECRET_FROM: Record<BotChannel, (r: WebhookRequest) => string | undefined> = {
  telegram: (r) => r.header('x-telegram-bot-api-secret-token'),
  max: (r) => r.header('x-max-bot-api-secret'),
  whatsapp: (r) => r.query('secret'),
};
/** Событие платформы → сообщения клиентов. Wazzup шлёт сообщения пачкой. */
const PARSE: Record<BotChannel, (body: unknown) => BotUpdate[]> = {
  telegram: (body) => [parseTelegramBotUpdate(body)].filter((u): u is BotUpdate => u !== null),
  max: (body) => [parseMaxBotUpdate(body)].filter((u): u is BotUpdate => u !== null),
  whatsapp: parseWazzupWebhook,
};

/** Что обработчику нужно от HTTP-запроса — без зависимости от express. */
export interface WebhookRequest {
  header(name: string): string | undefined;
  query(name: string): string | undefined;
  body: unknown;
}

export interface WebhookAnswer { status: number; body: Record<string, unknown> }
const OK: WebhookAnswer = { status: 200, body: { ok: true } };

async function processUpdate(bot: WebhookBot, update: BotUpdate): Promise<void> {
  const inbound: InboundBot = {
    id: bot.id, eventKey: update.key, senderId: update.sender.userId,
    teamId: bot.teamId, projectId: bot.projectId,
    ...(update.kind === 'message' && update.via ? { via: update.via } : {}),
  };
  if (update.kind === 'start') {
    // Начало диалога — не обращение (в Планфиксе «создавать задачу при запуске
    // бота» выключено у всех ботов). Только приветствие, и только один раз.
    if (!(await claimBotEvent(inbound)) || !bot.greeting.trim()) return;
    try {
      await sendViaBot(bot.id, update.chatId, bot.greeting);
    } catch (error: unknown) {
      // Повтор доставки приветствие не вернёт: событие уже отмечено принятым.
      lg.warn({ err: error, botId: bot.id }, 'greeting not sent');
    }
    return;
  }
  await ingestBotMessage({
    channel: bot.channel,
    externalId: update.chatId,
    from: {
      name: update.sender.name,
      ...(update.sender.username ? { handle: `@${update.sender.username}` } : {}),
      ...(update.sender.phone ? { phone: update.sender.phone } : {}),
    },
    text: update.edited ? `(изменено) ${update.text}` : update.text,
    ...(update.files?.length ? { files: update.files } : {}),
    bot: inbound,
  });
}

/** Один ответ на «нет такого бота» и «неверный секрет»: перебором номеров не узнать, сколько ботов и чьи. */
const DENIED: WebhookAnswer = { status: 401, body: { error: 'Неверный секрет вебхука' } };

export async function handleBotWebhook(botId: number, request: WebhookRequest): Promise<WebhookAnswer> {
  if (!Number.isSafeInteger(botId) || botId <= 0) return DENIED;
  const bot = await botForWebhook(botId);
  // Нет бота или подключения (секрета) — нет и приёма: fail-closed, а не «пускаем всех».
  if (!bot || !secretMatches((SECRET_FROM[bot.channel](request) ?? '').trim(), bot.secretHash)) return DENIED;
  // Выключенный бот: 200, чтобы платформа не повторяла доставку, но в работу не берём.
  // Проверочный запрос Wazzup ({test:true}) тоже сюда: сообщений в нём нет.
  if (!bot.isActive) return OK;
  // По сообщению в транзакции и до конца пачки: упавшее не обрывает остальные.
  // Ошибка хоть одного — 500 в конце: платформа повторит доставку, принятые
  // пропустятся по ключу, а упавшее обработается заново.
  let failed: unknown = null;
  for (const update of PARSE[bot.channel](request.body)) {
    try {
      await runWithAccount(bot.accountId, () => processUpdate(bot, update));
    } catch (error: unknown) {
      lg.error({ err: error, botId: bot.id, eventKey: update.key }, 'событие бота не обработано — ждём повтора доставки');
      failed ??= error;
    }
  }
  if (failed) throw failed;
  return OK;
}
