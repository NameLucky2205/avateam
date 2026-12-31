import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { botApi, BotApiError, splitText } from './bot-api.js';

/**
 * Клиенты Bot API проверяются на настоящем локальном HTTP-сервере: видно, что
 * именно уходит в сеть (путь, заголовок с токеном, тело), а не как устроен код.
 */
interface Seen { method: string; url: string; auth: string; body: unknown }
const seen: Seen[] = [];
let reply: (req: Seen) => { status: number; body: unknown } = () => ({ status: 200, body: { ok: true, result: true } });
let server: Server;
const saved = { tg: process.env.TELEGRAM_API_BASE, max: process.env.MAX_BASE_URL, wz: process.env.WAZZUP_API_BASE };

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : null;
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const entry: Seen = { method: req.method ?? '', url: req.url ?? '', auth: String(req.headers.authorization ?? ''), body: await readBody(req) };
    seen.push(entry);
    const { status, body } = reply(entry);
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.TELEGRAM_API_BASE = base;
  process.env.MAX_BASE_URL = base;
  process.env.WAZZUP_API_BASE = base;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const [key, value] of [['TELEGRAM_API_BASE', saved.tg], ['MAX_BASE_URL', saved.max], ['WAZZUP_API_BASE', saved.wz]] as const) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

beforeEach(() => { seen.length = 0; });

describe('splitText', () => {
  it('режет длинный ответ по абзацам и не теряет ни символа', () => {
    const text = `${'а'.repeat(30)}\n\n${'б'.repeat(30)}\n\n${'в'.repeat(30)}`;
    const parts = splitText(text, 70);
    expect(parts.length).toBe(2);
    expect(parts.join('\n\n')).toBe(text);
    expect(parts.every((p) => p.length <= 70)).toBe(true);
    expect(splitText('х'.repeat(150), 70).map((p) => p.length)).toEqual([70, 70, 10]);
  });

  it('не разрезает эмодзи на границе части', () => {
    const parts = splitText(`${'а'.repeat(69)}😀${'б'.repeat(5)}`, 70);
    expect(parts[0]).toBe('а'.repeat(69));
    expect(parts[1]?.startsWith('😀')).toBe(true);
  });
});

describe('Telegram', () => {
  it('getMe отдаёт id, ник и имя бота', async () => {
    reply = () => ({ status: 200, body: { ok: true, result: { id: 42, is_bot: true, first_name: 'Пример', username: 'demo_support_bot' } } });
    await expect(botApi.telegram.me('T0KEN')).resolves.toEqual({ externalId: '42', username: 'demo_support_bot', title: 'Пример' });
    expect(seen[0]?.url).toBe('/botT0KEN/getMe');
  });

  it('неверный токен — понятная ошибка, а не текст платформы', async () => {
    reply = () => ({ status: 401, body: { ok: false, error_code: 401, description: 'Unauthorized' } });
    const error = await botApi.telegram.me('bad').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BotApiError);
    expect((error as Error).message).toBe('Telegram не принял токен бота. Проверьте, что он скопирован из @BotFather целиком.');
  });

  it('подключение передаёт адрес, секрет и только нужные типы событий', async () => {
    reply = () => ({ status: 200, body: { ok: true, result: true } });
    await botApi.telegram.connect('T0KEN', 'https://erp.example/api/inbound/bot/5', 'sekret_123');
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/botT0KEN/setWebhook' });
    expect(seen[0]?.body).toEqual({ url: 'https://erp.example/api/inbound/bot/5', secret_token: 'sekret_123', allowed_updates: ['message', 'edited_message'] });
  });

  it('текущий адрес вебхука читается, чтобы не перехватить чужого бота', async () => {
    reply = () => ({ status: 200, body: { ok: true, result: { url: 'https://legacy.example.com/webhook/telegram/x', pending_update_count: 0 } } });
    await expect(botApi.telegram.webhookUrls('T0KEN')).resolves.toEqual(['https://legacy.example.com/webhook/telegram/x']);
  });

  it('длинный ответ уходит несколькими сообщениями', async () => {
    reply = () => ({ status: 200, body: { ok: true, result: { message_id: 1 } } });
    await botApi.telegram.send('T0KEN', '501', 'я'.repeat(5000));
    expect(seen.map((s) => (s.body as { text: string }).text.length)).toEqual([4096, 904]);
    expect(seen[0]?.body).toMatchObject({ chat_id: '501' });
  });
});

describe('MAX', () => {
  it('токен уходит заголовком Authorization, а не в адресе', async () => {
    reply = () => ({ status: 200, body: { user_id: 77, first_name: 'Поддержка', username: 'support_max_bot', is_bot: true } });
    await expect(botApi.max.me('MAXTOKEN')).resolves.toEqual({ externalId: '77', username: 'support_max_bot', title: 'Поддержка' });
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/me', auth: 'MAXTOKEN' });
  });

  it('ответ клиенту: получатель в query, в теле только текст', async () => {
    reply = () => ({ status: 200, body: { message: { body: { mid: 'x' } } } });
    await botApi.max.send('MAXTOKEN', '700', 'Здравствуйте');
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/messages?user_id=700', auth: 'MAXTOKEN', body: { text: 'Здравствуйте' } });
  });

  it('подписка с секретом; отказ платформы превращается в ошибку', async () => {
    reply = () => ({ status: 200, body: { success: true } });
    await botApi.max.connect('MAXTOKEN', 'https://erp.example/api/inbound/bot/6', 'sekret_456');
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/subscriptions' });
    expect(seen[0]?.body).toEqual({ url: 'https://erp.example/api/inbound/bot/6', update_types: ['message_created', 'message_edited', 'bot_started'], secret: 'sekret_456' });

    reply = () => ({ status: 200, body: { success: false, message: 'url is not https' } });
    await expect(botApi.max.connect('MAXTOKEN', 'http://bad', 'sekret_456')).rejects.toThrow(BotApiError);
  });

  it('отписка указывает адрес; список подписок читается', async () => {
    reply = () => ({ status: 200, body: { success: true } });
    await botApi.max.disconnect('MAXTOKEN', 'https://erp.example/api/inbound/bot/6');
    expect(seen[0]).toMatchObject({ method: 'DELETE', url: `/subscriptions?url=${encodeURIComponent('https://erp.example/api/inbound/bot/6')}` });

    reply = () => ({ status: 200, body: { subscriptions: [{ url: 'https://other.example/hook', time: 1 }] } });
    await expect(botApi.max.webhookUrls('MAXTOKEN')).resolves.toEqual(['https://other.example/hook']);
  });
});

describe('Wazzup (WhatsApp)', () => {
  const channels = [
    { channelId: 'ch-b', transport: 'whatsapp', plainId: '79990000002', state: 'active' },
    { channelId: 'ch-a', transport: 'whatsapp', plainId: '79990000003', state: 'active' },
    { channelId: 'ch-tg', transport: 'tgapi', plainId: 'acme', state: 'active' },
  ];

  it('ключ определяет набор номеров WhatsApp: он и есть «бот»', async () => {
    reply = () => ({ status: 200, body: channels as unknown as Record<string, unknown> });
    await expect(botApi.whatsapp.me('a'.repeat(32))).resolves.toEqual({
      externalId: 'ch-a,ch-b', username: '79990000002, 79990000003', title: 'WhatsApp 79990000002, 79990000003',
    });
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/v3/channels', auth: `Bearer ${'a'.repeat(32)}` });
  });

  it('без номеров WhatsApp ключ не годится', async () => {
    reply = () => ({ status: 200, body: [channels[2]] as unknown as Record<string, unknown> });
    await expect(botApi.whatsapp.me('k'.repeat(32))).rejects.toThrow('В интеграции Wazzup нет номеров WhatsApp');
  });

  it('пустые и пробельные channelId отфильтровываются и не попадают в externalId', async () => {
    reply = () => ({
      status: 200,
      body: [
        { channelId: '', transport: 'whatsapp', plainId: '79990000001' },
        { channelId: '   ', transport: 'whatsapp', plainId: '79990000002' },
        { channelId: ' ch-valid ', transport: 'whatsapp', plainId: '79990000003' },
      ] as unknown as Record<string, unknown>,
    });
    await expect(botApi.whatsapp.me('k'.repeat(32))).resolves.toEqual({
      externalId: 'ch-valid',
      username: '79990000003',
      title: 'WhatsApp 79990000003',
    });

    reply = () => ({
      status: 200,
      body: [{ channelId: '  ', transport: 'whatsapp', plainId: '79990000001' }] as unknown as Record<string, unknown>,
    });
    await expect(botApi.whatsapp.me('k'.repeat(32))).rejects.toThrow('В интеграции Wazzup нет номеров WhatsApp');
  });

  it('подключение: секрет — в адресе (заголовков Wazzup не шлёт), подписка только на сообщения', async () => {
    reply = () => ({ status: 200, body: {} });
    await botApi.whatsapp.connect('KEY', 'https://erp.example/api/inbound/bot/9', 'sekret_789');
    expect(seen[0]).toMatchObject({ method: 'PATCH', url: '/v3/webhooks', auth: 'Bearer KEY' });
    expect(seen[0]?.body).toEqual({
      webhooksUri: 'https://erp.example/api/inbound/bot/9?secret=sekret_789',
      subscriptions: { messagesAndStatuses: true, contactsAndDealsCreation: false, channelsUpdates: false, templateStatus: false },
    });
  });

  it('чужой адрес виден и при выключенных подписках: перезапись выключила бы ту интеграцию', async () => {
    reply = () => ({ status: 200, body: { webhooksUri: 'https://legacy.example.com/wazzup/hook', subscriptions: { messagesAndStatuses: 'true' } } });
    await expect(botApi.whatsapp.webhookUrls('KEY')).resolves.toEqual(['https://legacy.example.com/wazzup/hook']);
    reply = () => ({ status: 200, body: { webhooksUri: 'https://x.example/h', subscriptions: { messagesAndStatuses: 'false' } } });
    await expect(botApi.whatsapp.webhookUrls('KEY')).resolves.toEqual(['https://x.example/h']);
    reply = () => ({ status: 200, body: { webhooksUri: '', subscriptions: {} } });
    await expect(botApi.whatsapp.webhookUrls('KEY')).resolves.toEqual([]);
  });

  it('отключение снимает подписку, оставляя наш адрес с секретом — проверка Wazzup пройдёт', async () => {
    const ours = 'https://erp.example/api/inbound/bot/9';
    reply = (r) => (r.method === 'GET'
      ? { status: 200, body: { webhooksUri: `${ours}?secret=abc_123`, subscriptions: { messagesAndStatuses: 'true' } } }
      : { status: 200, body: {} });
    await botApi.whatsapp.disconnect('KEY', ours);
    const patch = seen.find((s) => s.method === 'PATCH');
    expect(patch?.body).toMatchObject({ webhooksUri: `${ours}?secret=abc_123`, subscriptions: { messagesAndStatuses: false } });
  });

  it('ответ уходит с того номера, на который писал клиент; номер — только цифры; защита от дублей', async () => {
    reply = () => ({ status: 201, body: { messageId: 'x', chatId: '79991234567' } });
    await botApi.whatsapp.send('KEY', '79991234567', 'Здравствуйте', 'ch-a');
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/v3/message', auth: 'Bearer KEY' });
    expect(seen[0]?.body).toMatchObject({ channelId: 'ch-a', chatType: 'whatsapp', chatId: '79991234567', text: 'Здравствуйте' });
    expect(String((seen[0]?.body as { crmMessageId: string }).crmMessageId)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('без номера отправки ответа нет: угадывать номер нельзя', async () => {
    await expect(botApi.whatsapp.send('KEY', '79991234567', 'текст')).rejects.toThrow('не известно, с какого номера');
  });

  it('отказ Wazzup — понятная ошибка с кодом', async () => {
    reply = () => ({ status: 400, body: { error: 'BAD_CONTACT', description: 'number not in whatsapp' } });
    await expect(botApi.whatsapp.send('KEY', '79991234567', 'текст', 'ch-a')).rejects.toThrow('Wazzup ответил ошибкой: BAD_CONTACT');
    reply = () => ({ status: 401, body: {} });
    await expect(botApi.whatsapp.me('KEY')).rejects.toThrow('Wazzup не принял ключ API');
  });
});
