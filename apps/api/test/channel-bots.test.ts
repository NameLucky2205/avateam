import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { pool } from '../src/db.js';
import { addBot, changeToken, connectBot, disconnectBot } from '../src/channels/bots/service.js';
import { ingestInbound } from '../src/channels/inbound.js';
import { enrichContactFromEmail } from '../src/email/contact-link.js';
import { replyToClient } from '../src/channels/bots/reply.js';
import { handleBotWebhook } from '../src/channels/bots/webhook.js';
import { channelFilesTick } from '../src/channels/bots/files.js';
import { deleteBot, updateBot } from '../src/channels/bots/store.js';
import { testActorId } from './task-fixture.js';

/**
 * Боты мессенджеров на живой базе. Telegram изображает локальный HTTP-сервер:
 * видно, что именно ушло платформе (адрес вебхука, секрет, ответ клиенту).
 */
const SLOW = { timeout: 60000 };
const RUN = Date.now();
const BASE = 'https://erp.test';

interface Seen { path: string; body: Record<string, unknown> }
const seen: Seen[] = [];
const webhookOf = new Map<string, string>(); // токен → текущий адрес доставки у «Telegram»
let server: Server;
const savedBase = process.env.TELEGRAM_API_BASE;
const savedWazzup = process.env.WAZZUP_API_BASE;
/** Поддельный Wazzup: адрес вебхука ключа, включена ли подписка, последний секрет. */
const wazzup = { uri: '', on: false, secret: '' };
const WA_CHANNEL = `wa-${RUN}-a`;

/**
 * Поддельный Wazzup ведёт себя как настоящий: при подключении вебхука сразу шлёт
 * проверочный {test:true} и без ответа 200 подключение не принимает.
 */
async function fakeWazzup(method: string, url: string, body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  if (method === 'GET' && url === '/v3/channels') {
    return { status: 200, body: [{ channelId: WA_CHANNEL, transport: 'whatsapp', plainId: '79990000001', state: 'active' }] };
  }
  if (method === 'GET' && url === '/v3/webhooks') {
    return { status: 200, body: { webhooksUri: wazzup.uri, subscriptions: { messagesAndStatuses: wazzup.on ? 'true' : 'false' } } };
  }
  if (method === 'PATCH' && url === '/v3/webhooks') {
    const uri = String(body.webhooksUri);
    const on = (body.subscriptions as { messagesAndStatuses?: boolean } | undefined)?.messagesAndStatuses === true;
    const [, botId, secret] = /\/api\/inbound\/bot\/(\d+)\?secret=([^&]+)$/.exec(uri) ?? [];
    if (on && botId) {
      const check = await handleBotWebhook(Number(botId), {
        header: () => undefined, query: (n) => (n === 'secret' ? decodeURIComponent(secret ?? '') : undefined), body: { test: true },
      });
      if (check.status !== 200) return { status: 400, body: { error: 'WEBHOOKS_TEST_FAILED' } };
      wazzup.secret = decodeURIComponent(secret ?? '');
    }
    Object.assign(wazzup, { uri, on });
    return { status: 200, body: {} };
  }
  if (method === 'POST' && url === '/v3/message') return { status: 201, body: { messageId: 'x', chatId: body.chatId } };
  return { status: 404, body: { error: 'NOT_FOUND' } };
}
const botIds: number[] = [];
const extraRecords: number[] = []; // проекты, созданные тестом: удаляются после обращений
const extraTickets: number[] = []; // обращения без бота: удаляются до контактов

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    // Сам файл Telegram: /file/bot<токен>/<путь из getFile>.
    // Настоящий JPEG-заголовок (SOI + APP0, 7 байт), чтобы пройти проверку magic bytes (sniffImageMime).
    if ((req.url ?? '').startsWith('/file/bot')) {
      return res.writeHead(200, { 'content-type': 'image/jpeg' }).end(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a]));
    }
    const body = await readBody(req);
    if ((req.url ?? '').startsWith('/v3/')) {
      seen.push({ path: `wz:${req.method} ${req.url}`, body });
      const answer = await fakeWazzup(req.method ?? '', req.url ?? '', body);
      return res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body));
    }
    const [, botPart, method] = /^\/bot([^/]+)\/(\w+)/.exec(req.url ?? '') ?? [];
    const token = botPart ?? '';
    seen.push({ path: `${method}`, body });
    const answer = (result: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result }));
    if (method === 'getMe') return answer({ id: Number(token.split(':')[0]), is_bot: true, first_name: `Бот ${token.split(':')[0]}`, username: `bot_${token.split(':')[0]}` });
    if (method === 'getWebhookInfo') return answer({ url: webhookOf.get(token) ?? '' });
    if (method === 'setWebhook') { webhookOf.set(token, String(body.url)); return answer(true); }
    if (method === 'sendMessage') return answer({ message_id: 1 });
    if (method === 'getFile') return answer({ file_id: body.file_id ?? 'x', file_path: 'photos/qa.jpg' });
    return answer(true);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.WAZZUP_API_BASE = process.env.TELEGRAM_API_BASE;
});

afterAll(async () => {
  const ids = botIds.map(String);
  // Обращения ссылаются на контакт без каскада — сначала они, потом контакты.
  const contacts = (await pool.query<{ contact_id: number }>(
    `SELECT DISTINCT r.contact_id FROM records r WHERE r.data->>'botId' = ANY($1::text[])`, [ids]
  )).rows.map((r) => r.contact_id);
  if (extraTickets.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [extraTickets]);
  await pool.query(`DELETE FROM records WHERE data->>'botId' = ANY($1::text[])`, [ids]);
  if (contacts.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [contacts]);
  if (extraRecords.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [extraRecords]);
  for (const id of botIds) await deleteBot(id);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (savedBase === undefined) delete process.env.TELEGRAM_API_BASE; else process.env.TELEGRAM_API_BASE = savedBase;
  if (savedWazzup === undefined) delete process.env.WAZZUP_API_BASE; else process.env.WAZZUP_API_BASE = savedWazzup;
});

beforeEach(() => { seen.length = 0; });

/** Событие Telegram в обработчик: секрет — в заголовке платформы. */
const hook = (botId: number, secret: string | undefined, body: unknown) => handleBotWebhook(botId, {
  header: (name: string) => (name === 'x-telegram-bot-api-secret-token' ? secret : undefined),
  query: () => undefined,
  body,
});
const tgMessage = (updateId: number, text: string, userId: number, username?: string) => ({
  update_id: updateId,
  message: {
    message_id: updateId, chat: { id: userId, type: 'private' },
    from: { id: userId, is_bot: false, first_name: 'Клиент', ...(username ? { username } : {}) }, text,
  },
});

async function connectedBot(n: number, greeting = ''): Promise<{ id: number; secret: string }> {
  const bot = await addBot({ channel: 'telegram', token: `${RUN + n}:TOKEN`, teamId: null, projectId: null, assigneeIds: [], greeting });
  botIds.push(bot.id);
  await connectBot(bot.id, BASE, false);
  // Секрет этого бота — из его setWebhook, а не из первого попавшегося в журнале.
  const set = seen.filter((s) => s.path === 'setWebhook' && s.body.url === `${BASE}/api/inbound/bot/${bot.id}`).at(-1);
  return { id: bot.id, secret: String(set?.body.secret_token) };
}

describe('Боты мессенджеров (живая база)', () => {
  it('подключение отдаёт платформе свой адрес бота и секрет; токен в ответ не попадает', SLOW, async () => {
    const bot = await addBot({ channel: 'telegram', token: `${RUN}:TOKEN`, teamId: null, projectId: null, assigneeIds: [], greeting: '' });
    botIds.push(bot.id);
    expect(bot).toMatchObject({ channel: 'telegram', username: `bot_${RUN}`, connected: false });
    expect(JSON.stringify(bot)).not.toContain('TOKEN');

    const connected = await connectBot(bot.id, BASE, false);
    expect(connected.connected).toBe(true);
    const set = seen.find((s) => s.path === 'setWebhook');
    expect(set?.body.url).toBe(`${BASE}/api/inbound/bot/${bot.id}`);
    expect(String(set?.body.secret_token)).toMatch(/^[A-Za-z0-9_-]{32}$/);

    const stored = (await pool.query('SELECT token_enc, secret_hash FROM channel_bots WHERE id=$1', [bot.id])).rows[0];
    expect(stored.token_enc).toMatch(/^enc:v1:/);
    expect(stored.secret_hash).not.toBe(set?.body.secret_token);
  });

  it('бот, который сейчас работает в другой системе, без подтверждения не перехватывается', SLOW, async () => {
    const token = `${RUN + 50}:TOKEN`;
    webhookOf.set(token, 'https://legacy.example.com/telegram/hook');
    const bot = await addBot({ channel: 'telegram', token, teamId: null, projectId: null, assigneeIds: [], greeting: '' });
    botIds.push(bot.id);

    const refused = await connectBot(bot.id, BASE, false).catch((e: unknown) => e as Error & { status: number; foreign: string[] });
    expect(refused).toMatchObject({ status: 409, foreign: ['legacy.example.com'] });
    expect(seen.some((s) => s.path === 'setWebhook')).toBe(false);

    await expect(connectBot(bot.id, BASE, true)).resolves.toMatchObject({ connected: true });
  });

  it('чужой или пустой секрет и несуществующий бот — одинаковый 401: перебором ботов не пересчитать', SLOW, async () => {
    const { id } = await connectedBot(1);
    expect((await hook(id, 'не тот', tgMessage(1, 'hi', 10))).status).toBe(401);
    expect((await hook(id, undefined, tgMessage(1, 'hi', 10))).status).toBe(401);
    expect(await hook(999_999_999, 'x', tgMessage(1, 'hi', 10)))
      .toEqual(await hook(id, 'не тот', tgMessage(1, 'hi', 10)));
  });

  it('/start — приветствие один раз и никакого обращения', SLOW, async () => {
    const { id, secret } = await connectedBot(2, 'Здравствуйте! Опишите проблему.');
    seen.length = 0;
    const start = tgMessage(100, '/start', 7001);
    expect((await hook(id, secret, start)).status).toBe(200);
    expect((await hook(id, secret, start)).status).toBe(200);

    const greetings = seen.filter((s) => s.path === 'sendMessage');
    expect(greetings).toHaveLength(1);
    expect(greetings[0]?.body).toMatchObject({ chat_id: '7001', text: 'Здравствуйте! Опишите проблему.' });
    const tickets = await pool.query(`SELECT 1 FROM records WHERE data->>'botId' = $1`, [String(id)]);
    expect(tickets.rowCount).toBe(0);
  });

  it('клиент без ника узнаётся по id: два сообщения — один контакт и одно обращение, повтор доставки не дублирует', SLOW, async () => {
    const { id, secret } = await connectedBot(3);
    const userId = 8000 + (RUN % 1000);
    await hook(id, secret, tgMessage(200, 'Не печатает принтер', userId));
    await hook(id, secret, tgMessage(201, 'Модель HP 400', userId));
    await hook(id, secret, tgMessage(201, 'Модель HP 400', userId)); // повтор доставки

    const tickets = (await pool.query(
      `SELECT r.id, r.contact_id, r.data FROM records r WHERE r.data->>'botId' = $1`, [String(id)]
    )).rows;
    expect(tickets).toHaveLength(1);
    expect(tickets[0].data).toMatchObject({ channel: 'Telegram', channelKey: 'telegram', externalId: String(userId), botId: id });
    const actions = (await pool.query(
      `SELECT text FROM record_actions WHERE record_id=$1 AND direction='in' ORDER BY id`, [tickets[0].id]
    )).rows.map((r) => r.text);
    expect(actions).toEqual(['Не печатает принтер', 'Модель HP 400']);
  });

  it('у каждого бота своё обращение, а клиент — тот же контакт', SLOW, async () => {
    const a = await connectedBot(4);
    const b = await connectedBot(5);
    const userId = 9000 + (RUN % 1000);
    await hook(a.id, a.secret, tgMessage(300, 'Вопрос по ЛИС', userId));
    await hook(b.id, b.secret, tgMessage(300, 'Вопрос по ЭП', userId));

    const rows = (await pool.query(
      `SELECT data->>'botId' AS bot, contact_id FROM records WHERE data->>'botId' = ANY($1::text[]) ORDER BY id`,
      [[String(a.id), String(b.id)]]
    )).rows;
    expect(rows.map((r) => Number(r.bot))).toEqual([a.id, b.id]);
    expect(rows[0].contact_id).toBe(rows[1].contact_id);
  });

  it('фото клиента сохраняется во вложения обращения, в ленте — ссылка на него', SLOW, async () => {
    const { id, secret } = await connectedBot(30);
    const photo = { update_id: 3000, message: { message_id: 1, chat: { id: 7300, type: 'private' }, from: { id: 7300, first_name: 'Фото' },
      caption: 'Вот ошибка', photo: [{ file_id: 'small', width: 90 }, { file_id: 'big', width: 1280, file_size: 7 }] } };
    expect((await hook(id, secret, photo)).status).toBe(200);
    const ticket = (await pool.query(`SELECT id FROM records WHERE data->>'botId' = $1`, [String(id)])).rows[0];
    await channelFilesTick();
    const saved = (await pool.query(
      `SELECT filename, mime_type, size_bytes FROM record_attachments WHERE record_id = $1 AND source = 'channel'`, [ticket.id])).rows;
    expect(saved).toEqual([expect.objectContaining({ mime_type: 'image/jpeg', size_bytes: 7 })]);
    expect(saved[0].filename).toMatch(/^фото-\d+-1\.jpg$/);
    const action = (await pool.query(
      `SELECT text, payload FROM record_actions WHERE record_id = $1 AND direction = 'in'`, [ticket.id])).rows[0];
    expect(action.text).toBe('[Фото] Вот ошибка');
    expect(action.payload.files[0]).toMatchObject({ kind: 'photo', attachmentId: expect.any(Number) });
    expect(JSON.stringify(action.payload)).not.toContain('big');
  });

  it('выключенный бот принимает доставку, но обращений не заводит', SLOW, async () => {
    const { id, secret } = await connectedBot(6);
    await updateBot(id, { isActive: false });
    expect((await hook(id, secret, tgMessage(400, 'Алло', 7400))).status).toBe(200);
    expect((await pool.query(`SELECT 1 FROM records WHERE data->>'botId' = $1`, [String(id)])).rowCount).toBe(0);
  });

  /*
   * Исполнителей бот больше не назначает: обращение уходит в очередь линии, а
   * его «исполнители» стали операторами линии (решение владельца 12.10.2026).
   * Очередь и автораспределение проверяет ticket-queue.test.ts — там же, где
   * переключается общая настройка распределения.
   */
  it('новое обращение бота получает его проект и срок SLA; операторы хранятся у бота', SLOW, async () => {
    const actor = await testActorId();
    const project = (await pool.query<{ id: number }>(
      `INSERT INTO records (account_id, object_type_id, title)
       SELECT 1, id, $1 FROM object_types WHERE account_id=1 AND key='project' LIMIT 1 RETURNING id`, [`IT-bot-project-${RUN}`]
    )).rows[0];
    if (project) extraRecords.push(project.id);
    const bot = await addBot({
      channel: 'telegram', token: `${RUN + 8}:TOKEN`, greeting: '', teamId: null,
      projectId: project?.id ?? null, assigneeIds: [actor],
    });
    botIds.push(bot.id);
    expect(bot).toMatchObject({ assigneeIds: [actor], projectId: project?.id ?? null });
    await connectBot(bot.id, BASE, false);
    const secret = String(seen.filter((s) => s.path === 'setWebhook').at(-1)?.body.secret_token);

    await hook(bot.id, secret, tgMessage(600, 'Сломался сканер', 7600));
    const ticket = (await pool.query(
      `SELECT id, project_id, sla_deadline_at FROM records WHERE data->>'botId' = $1`, [String(bot.id)]
    )).rows[0];
    expect(ticket.project_id).toBe(project?.id ?? null);
    expect(ticket.sla_deadline_at).not.toBeNull();
  });

  it('несуществующий исполнитель или проект — отказ до записи', SLOW, async () => {
    const bad = await addBot({ channel: 'telegram', token: `${RUN + 9}:TOKEN`, greeting: '', teamId: null, projectId: null, assigneeIds: [987_654_321] })
      .catch((e: unknown) => e as Error & { status: number });
    expect(bad).toMatchObject({ status: 400, message: 'Оператор линии не найден или заблокирован' });
    const noProject = await addBot({ channel: 'telegram', token: `${RUN + 9}:TOKEN`, greeting: '', teamId: null, projectId: 987_654_321, assigneeIds: [] })
      .catch((e: unknown) => e as Error & { status: number });
    expect(noProject).toMatchObject({ status: 400, message: 'Проект не найден' });
  });

  it('ответ из карточки уходит через того же бота и ложится в ленту исходящим', SLOW, async () => {
    const { id, secret } = await connectedBot(7);
    const userId = 9500 + (RUN % 400);
    await hook(id, secret, tgMessage(500, 'Нужна помощь', userId));
    const ticket = (await pool.query(`SELECT id FROM records WHERE data->>'botId' = $1`, [String(id)])).rows[0];
    seen.length = 0;

    const reply = await replyToClient(ticket.id, 'Подключаемся, ждите звонка', await testActorId());
    expect(reply).toMatchObject({ channel: 'telegram', text: 'Подключаемся, ждите звонка' });
    expect(seen.find((s) => s.path === 'sendMessage')?.body).toMatchObject({ chat_id: String(userId), text: 'Подключаемся, ждите звонка' });
    const out = (await pool.query(
      `SELECT direction, channel, text FROM record_actions WHERE id=$1`, [reply.id]
    )).rows[0];
    expect(out).toEqual({ direction: 'out', channel: 'telegram', text: 'Подключаемся, ждите звонка' });
  });

  it('подделанные поля записи не меняют получателя: ответ идёт в чат, откуда писал клиент', SLOW, async () => {
    const { id, secret } = await connectedBot(10);
    const userId = 6000 + (RUN % 500);
    await hook(id, secret, tgMessage(700, 'Помогите', userId));
    const ticket = (await pool.query(`SELECT id FROM records WHERE data->>'botId' = $1`, [String(id)])).rows[0];
    // Любой с правом правки может переписать data — бот компании не должен пойти по этому адресу.
    await pool.query(`UPDATE records SET data = data || '{"externalId":"424242","channelKey":"max","botId":1}'::jsonb WHERE id=$1`, [ticket.id]);
    seen.length = 0;

    await replyToClient(ticket.id, 'Ответ', await testActorId());
    expect(seen.find((s) => s.path === 'sendMessage')?.body).toMatchObject({ chat_id: String(userId) });
  });

  it('перекупленный ник не открывает чужую переписку: новый владелец — новый контакт', SLOW, async () => {
    const { id, secret } = await connectedBot(11);
    const nick = `nick_${RUN}`;
    await hook(id, secret, tgMessage(800, 'Я прежний владелец', 5100, nick));
    await hook(id, secret, tgMessage(801, 'А я новый с тем же ником', 5200, nick));
    const contacts = (await pool.query(
      `SELECT DISTINCT contact_id FROM records WHERE data->>'botId' = $1`, [String(id)]
    )).rows;
    expect(contacts).toHaveLength(2);
  });

  it('сообщение через бот из окружения не прилипает к обращению бота', SLOW, async () => {
    const { id, secret } = await connectedBot(12);
    const nick = `legacy_${RUN}`;
    await hook(id, secret, tgMessage(900, 'Через нового бота', 5300, nick));
    const botTicket = (await pool.query(`SELECT id FROM records WHERE data->>'botId' = $1`, [String(id)])).rows[0];
    const legacy = await ingestInbound({ channel: 'telegram', externalId: `${RUN}-legacy`, from: { name: 'Клиент', handle: `@${nick}` }, text: 'Через старого бота' });
    extraTickets.push(legacy.recordId);
    expect(legacy.recordId).not.toBe(botTicket.id);
  });

  it('замена токена: тот же бот — сохраняется; токен другого бота — отказ', SLOW, async () => {
    const { id } = await connectedBot(13);
    await expect(changeToken(id, `${RUN + 13}:NEWTOKEN`, BASE)).resolves.toMatchObject({ id, connected: true });
    const refused = await changeToken(id, `${RUN + 14}:OTHERTOKEN`, BASE).catch((e: unknown) => e as Error & { status: number });
    expect(refused).toMatchObject({ status: 409 });
  });

  it('отключение не стирает адрес другой системы, куда бота уже перенесли', SLOW, async () => {
    const { id } = await connectedBot(15);
    webhookOf.set(`${RUN + 15}:TOKEN`, 'https://legacy.example.com/telegram/hook');
    seen.length = 0;
    await expect(disconnectBot(id, BASE)).resolves.toMatchObject({ connected: false });
    expect(seen.some((s) => s.path === 'deleteWebhook')).toBe(false);
  });

  it('WhatsApp через Wazzup: подключение проходит проверку Wazzup, сообщение — обращение, ответ — с того же номера', SLOW, async () => {
    const bot = await addBot({ channel: 'whatsapp', token: 'f'.repeat(32), greeting: '', teamId: null, projectId: null, assigneeIds: [] });
    botIds.push(bot.id);
    expect(bot).toMatchObject({ channel: 'whatsapp', username: '79990000001' });
    // Проверочный запрос Wazzup приходит во время подключения: секрет уже должен быть записан.
    await expect(connectBot(bot.id, BASE, false)).resolves.toMatchObject({ connected: true });

    const chat = `7999${String(RUN).slice(-7)}`;
    const answer = await handleBotWebhook(bot.id, {
      header: () => undefined,
      query: (n) => (n === 'secret' ? wazzup.secret : undefined),
      body: { messages: [{ messageId: `wm-${RUN}`, channelId: WA_CHANNEL, chatType: 'whatsapp', chatId: chat, type: 'text',
        isEcho: false, status: 'inbound', contact: { name: 'Ольга' }, text: 'Не приходит счёт' }] },
    });
    expect(answer.status).toBe(200);
    const ticket = (await pool.query(`SELECT id, data FROM records WHERE data->>'botId' = $1`, [String(bot.id)])).rows[0];
    expect(ticket.data).toMatchObject({ channel: 'WhatsApp', channelKey: 'whatsapp', externalId: chat });

    seen.length = 0;
    await replyToClient(ticket.id, 'Отправили повторно', await testActorId());
    expect(seen.find((s) => s.path === 'wz:POST /v3/message')?.body)
      .toMatchObject({ channelId: WA_CHANNEL, chatType: 'whatsapp', chatId: chat, text: 'Отправили повторно' });
  });

  it('Wazzup без верного секрета в адресе — 401', SLOW, async () => {
    const bot = (await pool.query(`SELECT id FROM channel_bots WHERE channel='whatsapp' AND external_id=$1`, [WA_CHANNEL])).rows[0];
    const denied = await handleBotWebhook(bot.id, { header: () => undefined, query: () => 'чужой', body: { messages: [] } });
    expect(denied.status).toBe(401);
  });

  it('отключение WhatsApp доходит до Wazzup: подписка снята, адрес с нашим секретом прошёл бы проверку', SLOW, async () => {
    const bot = (await pool.query(`SELECT id FROM channel_bots WHERE channel='whatsapp' AND external_id=$1`, [WA_CHANNEL])).rows[0];
    const secretBefore = wazzup.secret;
    seen.length = 0;
    await expect(disconnectBot(bot.id, BASE)).resolves.toMatchObject({ connected: false });
    const patch = seen.find((s) => s.path === 'wz:PATCH /v3/webhooks');
    expect(patch?.body).toMatchObject({
      webhooksUri: `${BASE}/api/inbound/bot/${bot.id}?secret=${encodeURIComponent(secretBefore)}`,
      subscriptions: { messagesAndStatuses: false },
    });
    expect(wazzup.on).toBe(false);
  });

  it('номер из подписи письма не подтверждён: клиент WhatsApp с ним не привязывается к контакту; вписанный сотрудником — привязывается', SLOW, async () => {
    const contactType = (await pool.query(`SELECT id FROM object_types WHERE account_id=1 AND key='contact' LIMIT 1`)).rows[0];
    const fromSignature = (await pool.query<{ id: number }>(
      `INSERT INTO records (account_id, object_type_id, title, data) VALUES (1, $1, $2, '{}'::jsonb) RETURNING id`,
      [contactType.id, `IT-sig-${RUN}`]
    )).rows[0]!.id;
    const byStaff = (await pool.query<{ id: number }>(
      `INSERT INTO records (account_id, object_type_id, title, data) VALUES (1, $1, $2, $3::jsonb) RETURNING id`,
      [contactType.id, `IT-staff-${RUN}`, JSON.stringify({ phone: '+79990000088' })]
    )).rows[0]!.id;
    extraRecords.push(fromSignature, byStaff);
    await enrichContactFromEmail(fromSignature, 'Добрый день!\n\n--\nИван Петров\nтел.: +7 999 000-00-77');
    const marked = (await pool.query(`SELECT data FROM records WHERE id=$1`, [fromSignature])).rows[0].data;
    expect(marked).toMatchObject({ phone: '+79990000077', _phoneFromSignature: '+79990000077' });

    const bot = await addBot({ channel: 'whatsapp', token: 'e'.repeat(32), greeting: '', teamId: null, projectId: null, assigneeIds: [] })
      .catch(() => null);
    // Ключ с тем же набором номеров уже добавлен первым тестом WhatsApp — берём его.
    const waBot = bot ?? (await pool.query(`SELECT id FROM channel_bots WHERE channel='whatsapp' AND external_id=$1`, [WA_CHANNEL])).rows[0];
    if (bot) botIds.push(bot.id);
    await connectBot(waBot.id, BASE, true);
    const message = (chatId: string, id: string) => ({ messages: [{ messageId: id, channelId: WA_CHANNEL, chatType: 'whatsapp', chatId,
      type: 'text', isEcho: false, status: 'inbound', contact: { name: 'Клиент' }, text: 'Здравствуйте' }] });
    const query = (n: string) => (n === 'secret' ? wazzup.secret : undefined);
    await handleBotWebhook(waBot.id, { header: () => undefined, query, body: message('79990000077', `sig-${RUN}`) });
    await handleBotWebhook(waBot.id, { header: () => undefined, query, body: message('79990000088', `staff-${RUN}`) });

    const contactOf = async (chat: string) => (await pool.query(
      `SELECT contact_id FROM records WHERE data->>'botId' = $1 AND data->>'externalId' = $2`, [String(waBot.id), chat]
    )).rows[0]?.contact_id;
    expect(await contactOf('79990000077')).not.toBe(fromSignature);
    expect(await contactOf('79990000088')).toBe(byStaff);
  });

  it('два одновременных подключения одного бота: второе получает отказ, а не рассинхрон секретов', SLOW, async () => {
    const { id } = await connectedBot(16);
    const results = await Promise.allSettled([connectBot(id, BASE, true), connectBot(id, BASE, true)]);
    const statuses = results.map((r) => (r.status === 'fulfilled' ? 200 : (r.reason as { status?: number }).status));
    expect(statuses.sort()).toEqual([200, 409]);
  });
});
