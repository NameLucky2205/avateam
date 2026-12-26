import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { deliverWebhook } from '../src/webhooks/delivery.js';
import { pool } from '../src/db.js';
import type { WebhookWithSecret } from '../src/webhooks/model.js';

/**
 * Доставка вебхуков против ЛОКАЛЬНОГО http-сервера (как smtp.test — реальный
 * протокол, без внешней сети). Проверяем:
 *   (1) HMAC-подпись X-AvaTeam-Signature = sha256(secret, `${ts}.${body}`);
 *   (2) классификацию исходов: 2xx — успех, 4xx — фатал (без ретрая), 5xx — ретраи.
 * deliverWebhook — синхронный путь ручного теста (/webhooks/:id/test), НЕ трогает БД.
 */
interface Captured {
  sig?: string;
  ts?: string;
  event?: string;
  body: string;
}

let server: http.Server;
let url = '';
let status = 200; // управляемый ответ сервера для конкретного кейса
let requests: Captured[] = [];

const SECRET = 'webhook-shared-secret';
const webhook = (): WebhookWithSecret => ({ id: 1, url, secret: SECRET, events: ['*'] });

beforeAll(async () => {
  process.env.AVATEAM_TEST_ALLOW_PRIVATE_HTTP = '1';
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      requests.push({
        sig: req.headers['x-avateam-signature'] as string | undefined,
        ts: req.headers['x-avateam-timestamp'] as string | undefined,
        event: req.headers['x-avateam-event'] as string | undefined,
        body,
      });
      res.statusCode = status;
      if (status === 302) res.setHeader('Location', '/other');
      res.end('ok');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  url = `http://127.0.0.1:${addr.port}/hook`;
});

afterAll(async () => {
  delete process.env.AVATEAM_TEST_ALLOW_PRIVATE_HTTP;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});

describe('webhooks delivery: HMAC-подпись и классификация исходов', () => {
  it('успех 200: подпись = sha256(secret, `${ts}.${body}`), результат true', async () => {
    status = 200;
    requests = [];

    const ok = await deliverWebhook(webhook(), 'record.created', { foo: 'bar' });

    expect(ok).toBe(true);
    expect(requests.length).toBe(1);
    const r = requests[0]!;
    expect(r.event).toBe('record.created');

    // Пересчитываем подпись по полученным заголовку timestamp и сырому телу.
    const expected = 'sha256=' + createHmac('sha256', SECRET).update(`${r.ts}.${r.body}`).digest('hex');
    expect(r.sig).toBe(expected);

    // Тело — {event, timestamp, data}; timestamp в теле совпадает с заголовком.
    const parsed = JSON.parse(r.body);
    expect(parsed).toMatchObject({ event: 'record.created', data: { foo: 'bar' } });
    expect(String(parsed.timestamp)).toBe(r.ts);
  });

  it('неверный секрет у получателя → пересчитанная подпись НЕ совпадает (детект подделки)', async () => {
    status = 200;
    requests = [];

    await deliverWebhook(webhook(), 'x.evt', { a: 1 });

    const r = requests[0]!;
    const wrong = 'sha256=' + createHmac('sha256', 'other-secret').update(`${r.ts}.${r.body}`).digest('hex');
    expect(r.sig).not.toBe(wrong);
  });

  it('фатал 4xx → результат false, без ретрая (ровно 1 запрос)', async () => {
    status = 400;
    requests = [];

    const ok = await deliverWebhook(webhook(), 'x.evt', {});

    expect(ok).toBe(false);
    expect(requests.length).toBe(1); // 4xx не ретраится
  });

  it('не следует 302-перенаправлению', async () => {
    status = 302;
    requests = [];
    expect(await deliverWebhook(webhook(), 'x.evt', {})).toBe(false);
    expect(requests).toHaveLength(1);
  });

  it('временный сбой 5xx → результат false, с ретраями (3 попытки)', async () => {
    status = 500;
    requests = [];

    const ok = await deliverWebhook(webhook(), 'x.evt', {});

    expect(ok).toBe(false);
    expect(requests.length).toBe(3); // 1 первичная + 2 ретрая (TEST_MAX_ATTEMPTS=3)
  }, 10_000);
});
