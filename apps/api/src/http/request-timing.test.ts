import express from 'express';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import pino from 'pino';
import pinoHttp from 'pino-http';
import { requestTiming } from './request-timing.js';

let server: Server | undefined;
afterEach(async () => {
  if (!server) return;
  server.closeAllConnections();
  await new Promise<void>(resolve => server!.close(() => resolve()));
  server = undefined;
});
async function fixture() {
  let clock = 100;
  const logs: string[] = [];
  const app = express();
  app.use(requestTiming(() => clock));
  app.use(pinoHttp({ logger: pino({ level: 'info' }, { write: text => logs.push(text) }), genReqId: () => 'server-request-1' }));
  app.get('/json', (_req, res) => { clock = 147.25; res.json({ ok: true }); });
  app.get('/serialize', (_req, res) => { res.json({ toJSON() { clock = 160; return { serialized: true }; } }); });
  app.get('/stream', (_req, res) => { clock = 105; res.writeHead(201, 'Created', { 'Server-Timing': 'db;dur=2', 'Content-Type': 'text/plain', 'X-Request-ID': 'spoof' }); res.end('unchanged'); });
  app.get('/array', (_req, res) => { clock = 110; res.writeHead(202, ['server-timing', 'db;dur=3', 'X-Custom', 'kept']); res.end('array'); });
  app.get('/error', (_req, res) => { clock = 120; res.status(403).json({ error: 'Недостаточно прав' }); });
  server = createServer(app);
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, logs };
}

describe('измерение API до отправки заголовков', () => {
  it('возвращает серверное время и тот же id, что записан в журнале', async () => {
    const { url, logs } = await fixture();
    const response = await fetch(url + '/json', { headers: { 'X-Request-ID': 'client-spoof' } });
    expect(await response.json()).toEqual({ ok: true });
    expect(response.headers.get('server-timing')).toBe('app;dur=47.3');
    expect(response.headers.get('x-request-id')).toBe('server-request-1');
    expect(logs.map(x => JSON.parse(x)).find(x => x.msg === 'request completed')?.req.id).toBe('server-request-1');
  });
  it('учитывает подготовку JSON, а не останавливает часы до сериализации', async () => {
    const { url } = await fixture();
    const response = await fetch(url + '/serialize');
    expect(await response.json()).toEqual({ serialized: true });
    expect(response.headers.get('server-timing')).toBe('app;dur=60.0');
  });
  it('сохраняет статус, тело и существующую метрику при явном writeHead', async () => {
    const { url } = await fixture();
    const response = await fetch(url + '/stream');
    expect(response.status).toBe(201);
    expect(await response.text()).toBe('unchanged');
    expect(response.headers.get('server-timing')).toBe('db;dur=2, app;dur=5.0');
    expect(response.headers.get('x-request-id')).toBe('server-request-1');
  });
  it('поддерживает raw-массив заголовков без потери остальных полей', async () => {
    const { url } = await fixture();
    const response = await fetch(url + '/array');
    expect(response.status).toBe(202);
    expect(await response.text()).toBe('array');
    expect(response.headers.get('server-timing')).toBe('db;dur=3, app;dur=10.0');
    expect(response.headers.get('x-custom')).toBe('kept');
  });
  it('ошибки доступа не превращаются в успешный ответ', async () => {
    const { url } = await fixture();
    const response = await fetch(url + '/error');
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'Недостаточно прав' });
    expect(response.headers.get('server-timing')).toBe('app;dur=20.0');
  });
});
