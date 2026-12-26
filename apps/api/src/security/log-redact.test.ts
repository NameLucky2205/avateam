import { describe, it, expect, afterEach } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { pino } from 'pino';
import pinoHttp from 'pino-http';
import { REDACTED, redactUrl, redactRequestForLog, redactResponseForLog, httpLogSerializers } from './log-redact.js';

// Журнал запросов не должен хранить ничего, что даёт доступ: Bearer-токен сессии,
// MCP-ключ агента, токен GitLab, секрет вебхука. На 11.10.2026 в журнале боевого
// лежали 611 сессионных токенов и 11 бессрочных MCP-ключей. Чистые функции без БД.

const SESSION = 'session-token-7f3a9c';
const MCP_KEY = 'mcp_agent-key-41bd';
const WEBHOOK_SECRET = 'webhook-secret-90e1';

describe('redactUrl', () => {
  it('вырезает секрет, токен и access_token из query, остальное оставляет', () => {
    // Act
    const out = redactUrl(`/api/inbound/tg?secret=${WEBHOOK_SECRET}&chat=5&token=t1&access_token=t2#x`);
    // Assert
    expect(out).toBe(`/api/inbound/tg?secret=${REDACTED}&chat=5&token=${REDACTED}&access_token=${REDACTED}#x`);
  });

  it('не трогает адрес без секретов и параметры с похожим именем', () => {
    expect(redactUrl('/api/records?tokens=3&mysecret=1')).toBe('/api/records?tokens=3&mysecret=1');
  });

  it('вырезает токен проверки вебхука WhatsApp; точка в имени — буквальная', () => {
    expect(redactUrl('/api/inbound/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=vt1&hub.challenge=42'))
      .toBe(`/api/inbound/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${REDACTED}&hub.challenge=42`);
    expect(redactUrl('/x?hubXverify_token=1')).toBe('/x?hubXverify_token=1');
  });
});

describe('redactRequestForLog', () => {
  const logged = () => ({
    id: 1,
    method: 'POST',
    url: `/api/inbound/max?secret=${WEBHOOK_SECRET}`,
    query: { secret: WEBHOOK_SECRET, chat: '5', 'hub.verify_token': 'vt1' },
    headers: {
      authorization: `Bearer ${SESSION}`,
      cookie: 'sid=abc',
      'x-api-key': MCP_KEY,
      'x-gitlab-token': 'gl-token',
      'x-webhook-secret': WEBHOOK_SECRET,
      'proxy-authorization': 'Basic Zm9v',
      'x-telegram-bot-api-secret-token': 'tg-secret',
      'x-max-bot-api-secret': 'max-secret',
      'x-client-id': 'rt-client-id',
      'x-client-sign': 'rt-signed-request',
      'user-agent': 'Mozilla/5.0',
      'x-real-ip': '10.0.0.7',
    },
    remoteAddress: '127.0.0.1',
  });

  it('заменяет каждый заголовок с секретом', () => {
    // Act
    const out = redactRequestForLog(logged());
    // Assert
    for (const name of ['authorization', 'cookie', 'x-api-key', 'x-gitlab-token', 'x-webhook-secret',
      'proxy-authorization', 'x-telegram-bot-api-secret-token', 'x-max-bot-api-secret', 'x-client-id', 'x-client-sign']) {
      expect(out.headers?.[name]).toBe(REDACTED);
    }
  });

  it('оставляет то, по чему разбирают инциденты: метод, адрес, IP, браузер', () => {
    const out = redactRequestForLog(logged());
    expect(out.method).toBe('POST');
    expect(out.url).toBe(`/api/inbound/max?secret=${REDACTED}`);
    expect(out.query).toEqual({ secret: REDACTED, chat: '5', 'hub.verify_token': REDACTED });
    expect(out.headers?.['user-agent']).toBe('Mozilla/5.0');
    expect(out.headers?.['x-real-ip']).toBe('10.0.0.7');
    expect(out.remoteAddress).toBe('127.0.0.1');
  });

  it('не мутирует исходный объект', () => {
    // Arrange
    const original = logged();
    // Act
    redactRequestForLog(original);
    // Assert
    expect(original.headers.authorization).toBe(`Bearer ${SESSION}`);
    expect(original.query.secret).toBe(WEBHOOK_SECRET);
    expect(original.url).toContain(WEBHOOK_SECRET);
  });

  it('переживает запрос без заголовков и query', () => {
    expect(redactRequestForLog({ method: 'GET', url: '/api/health' })).toEqual({ method: 'GET', url: '/api/health' });
  });
});

describe('redactResponseForLog', () => {
  it('скрывает set-cookie и оставляет статус', () => {
    const out = redactResponseForLog({ statusCode: 200, headers: { 'set-cookie': ['sid=1'], 'content-type': 'text/html' } });
    expect(out).toEqual({ statusCode: 200, headers: { 'set-cookie': REDACTED, 'content-type': 'text/html' } });
  });
});

// Сквозная проверка той же связки, что в server.ts: express + pino-http + наши
// сериализаторы. Ловит то, чего не видят юнит-тесты, — например, что pino-http
// пишет query отдельным полем и секрет утекал мимо вырезания из url.
describe('pino-http с httpLogSerializers', () => {
  let server: Server | null = null;
  afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

  it('в строке журнала нет ни одного секрета из запроса и ответа', async () => {
    // Arrange
    let line = '';
    let done: () => void = () => {};
    const written = new Promise<void>((resolve) => { done = resolve; });
    const logger = pino({}, { write: (s: string) => { line = s; done(); } });
    const app = express();
    app.use(pinoHttp({ logger, serializers: httpLogSerializers }));
    app.get('/api/inbound/max', (_req, res) => { res.setHeader('set-cookie', 'sid=server-cookie-55'); res.send('ok'); });
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server!.once('listening', resolve));
    const { port } = server.address() as AddressInfo;

    // Act
    await fetch(`http://127.0.0.1:${port}/api/inbound/max?secret=${WEBHOOK_SECRET}&chat=5`, {
      headers: { authorization: `Bearer ${SESSION}`, 'x-api-key': MCP_KEY, cookie: 'sid=client-cookie-66',
        'x-client-id': 'rt-client-id', 'x-client-sign': 'rt-signed-request' },
    });
    await written;

    // Assert
    for (const secret of [SESSION, MCP_KEY, WEBHOOK_SECRET, 'client-cookie-66', 'server-cookie-55',
      'rt-client-id', 'rt-signed-request']) {
      expect(line).not.toContain(secret);
    }
    const entry = JSON.parse(line) as { req: { url: string; method: string }; res: { statusCode: number } };
    expect(entry.req.method).toBe('GET');
    expect(entry.req.url).toBe(`/api/inbound/max?secret=${REDACTED}&chat=5`);
    expect(entry.res.statusCode).toBe(200);
  });
});
