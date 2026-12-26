// Приём вебхука GitLab (GitLab #162): подпись, журнал, дедуп повторной доставки.
//
// База не нужна: репозитории и журнал подменены, проверяется сам маршрут —
// кого пускаем, что пишем в журнал и когда зовём обработку.
import { createHmac } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import { jsonBody } from '../security/json-body.js';

vi.mock('../primary-account.js', () => ({
  inPrimaryAccount: vi.fn(async (fn: (acc: number) => Promise<unknown>) => fn(1)),
}));
vi.mock('../git/repos.js', () => ({
  candidateRepo: vi.fn(async () => null),
  repoOfVerifiedEvent: vi.fn(async () => ({ id: 7 })),
  webhookSecrets: vi.fn(async () => ({ signing: [] as string[], tokens: [] as string[] })),
}));
vi.mock('../git/events.js', () => ({
  recordDelivery: vi.fn(async () => ({ id: 101, duplicate: false })),
  processEvent: vi.fn(async () => 'applied'),
}));

const repos = await import('../git/repos.js');
const events = await import('../git/events.js');
const { gitlabWebhookHandler, captureRawBody } = await import('../git/webhook.js');

const KEY = Buffer.from('0123456789abcdef0123456789abcdef');
const SIGNING = `whsec_${KEY.toString('base64')}`;
const handler = vi.fn(async () => ({ ok: true }));

const app = express();
app.use('/hook', jsonBody({ limit: 5 * 1024 * 1024, verify: captureRawBody }));
app.post('/hook', (req, res, next) => { gitlabWebhookHandler(handler)(req, res).catch(next); });

let server: Server;
let base = '';
beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const a = server.address();
      base = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
      resolve();
    });
  });
});
afterAll(async () => { await new Promise<void>((r) => { server.close(() => r()); }); });

beforeEach(() => {
  vi.mocked(events.recordDelivery).mockClear();
  vi.mocked(events.processEvent).mockClear();
  vi.mocked(repos.webhookSecrets).mockResolvedValue({ signing: [SIGNING], tokens: [] });
  vi.mocked(events.recordDelivery).mockResolvedValue({ id: 101, duplicate: false });
});

const body = JSON.stringify({ object_kind: 'push', project: { id: 7 }, commits: [] });
function signed(id: string, raw = body, key = KEY): Record<string, string> {
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', key).update(`${id}.${ts}.${raw}`).digest('base64');
  return { 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}`, 'x-gitlab-event': 'Push Hook' };
}
const post = (headers: Record<string, string>, raw: string | Buffer = body) =>
  fetch(`${base}/hook`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof raw === 'string' ? raw : new Uint8Array(raw) });
const tick = () => new Promise((r) => setImmediate(r));

it('compressed GitLab delivery verifies the original decoded bytes, including whitespace', async () => {
  const raw = ` ${body}\n`;
  const response = await post({ ...signed('gzip-valid', raw), 'content-encoding': 'gzip' }, gzipSync(raw));
  expect(response.status).toBe(200);
  expect(events.recordDelivery).toHaveBeenCalledTimes(1);
});

it('compressed GitLab delivery still rejects a signature over different bytes', async () => {
  const response = await post({ ...signed('gzip-bad', body + ' '), 'content-encoding': 'gzip' }, gzipSync(body));
  expect(response.status).toBe(401);
  expect(events.recordDelivery).not.toHaveBeenCalled();
});

it('corrupt compressed tail never reaches the GitLab delivery journal', async () => {
  const corrupt = Buffer.concat([gzipSync(body), Buffer.from([0]), Buffer.alloc(100 * 1024, 0x58)]);
  const response = await post({ ...signed('gzip-tail'), 'content-encoding': 'gzip' }, corrupt);
  expect(response.status).toBe(400);
  expect(events.recordDelivery).not.toHaveBeenCalled();
});

describe('POST /api/inbound/gitlab/webhook', () => {
  it('без единого секрета — 503, а не открытый маршрут', async () => {
    vi.mocked(repos.webhookSecrets).mockResolvedValue({ signing: [], tokens: [] });
    const res = await post(signed('m1'));
    expect(res.status).toBe(503);
    expect(events.recordDelivery).not.toHaveBeenCalled();
  });

  it('неверная подпись — 401, в журнал не пишем', async () => {
    const res = await post(signed('m1', body, Buffer.from('x'.repeat(32))));
    expect(res.status).toBe(401);
    expect(events.recordDelivery).not.toHaveBeenCalled();
  });

  it('подписанное тело подменили — 401', async () => {
    const res = await post(signed('m1'), body.replace('push', 'pwn!'));
    expect(res.status).toBe(401);
  });

  it('верная подпись — 200, событие в журнале с ключом webhook-id, обработка после ответа', async () => {
    const res = await post(signed('msg-42'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, duplicate: false, eventId: 101 });
    expect(events.recordDelivery).toHaveBeenCalledWith(expect.objectContaining({
      deliveryId: 'msg-42', eventName: 'Push Hook', repoId: 7,
    }));
    await tick();
    expect(events.processEvent).toHaveBeenCalledWith(101, handler);
  });

  it('повторная доставка — 200 duplicate, второй обработки нет', async () => {
    vi.mocked(events.recordDelivery).mockResolvedValue({ id: null, duplicate: true });
    const res = await post(signed('msg-42'));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ duplicate: true });
    await tick();
    expect(events.processEvent).not.toHaveBeenCalled();
  });

  it('настроен только простой токен: верный проходит, без него — 401', async () => {
    vi.mocked(repos.webhookSecrets).mockResolvedValue({ signing: [], tokens: ['tok-1'] });
    expect((await post({ 'x-gitlab-token': 'tok-1', 'idempotency-key': 'k1' })).status).toBe(200);
    expect((await post({ 'x-gitlab-token': 'nope' })).status).toBe(401);
    expect((await post({})).status).toBe(401);
  });
});
