import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sendTelegram } from './telegram.js';

// TASK-72 AC#3: без TELEGRAM_BOT_TOKEN отправка пропускается — офлайн-safe,
// НИ ОДНОГО сетевого запроса. Проверяем реальным поведением fetch (не мок):
// если бы sendTelegram всё-таки постучался в сеть без токена, тест бы это
// заметил через флаг below, а не полагался на угадывание внутренней реализации.
//
// Успешную отправку проверяем на РЕАЛЬНОМ локальном HTTP-сервере (тот же
// подход, что smtp.test.ts — настоящий протокол вместо мока), а не на боевом
// api.telegram.org: TELEGRAM_API_BASE переопределяется на url теста.

describe('sendTelegram: без TELEGRAM_BOT_TOKEN — не делает сетевых запросов', () => {
  const savedToken = process.env.TELEGRAM_BOT_TOKEN;
  let fetchCalled = false;
  let savedFetch: typeof fetch;

  beforeAll(() => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    savedFetch = globalThis.fetch;
    globalThis.fetch = (() => {
      fetchCalled = true;
      throw new Error('fetch не должен вызываться без TELEGRAM_BOT_TOKEN');
    }) as typeof fetch;
  });

  afterAll(() => {
    globalThis.fetch = savedFetch;
    if (savedToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = savedToken;
  });

  it('возвращает false и не трогает сеть', async () => {
    const ok = await sendTelegram('12345', 'Привет');
    expect(ok).toBe(false);
    expect(fetchCalled).toBe(false);
  });
});

describe('sendTelegram: с токеном действительно шлёт POST на Bot API', () => {
  let server: Server;
  let received: { url: string; body: unknown } | null = null;
  const savedToken = process.env.TELEGRAM_BOT_TOKEN;
  const savedApiBase = process.env.TELEGRAM_API_BASE;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        received = { url: req.url ?? '', body: JSON.parse(Buffer.concat(chunks).toString() || '{}') };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    process.env.TELEGRAM_BOT_TOKEN = 'TEST_TOKEN';
    process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    if (savedToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN; else process.env.TELEGRAM_BOT_TOKEN = savedToken;
    if (savedApiBase === undefined) delete process.env.TELEGRAM_API_BASE; else process.env.TELEGRAM_API_BASE = savedApiBase;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('отправляет chat_id/text на /bot<token>/sendMessage и возвращает true', async () => {
    const ok = await sendTelegram('98765', 'Готово!');
    expect(ok).toBe(true);
    expect(received?.url).toBe('/botTEST_TOKEN/sendMessage');
    expect(received?.body).toEqual({ chat_id: '98765', text: 'Готово!' });
  });
});
