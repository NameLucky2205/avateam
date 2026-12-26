import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import {
  captureRostelecomBody, createRostelecomRouter, rostelecomSignature,
  type RostelecomConfig,
} from './rostelecom.js';

describe('Ростелеком через HTTP и JSON-парсер Express', () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((resolve, reject) => {
    if (!server) return resolve();
    server.close((error) => error ? reject(error) : resolve());
  }));

  it('принимает подписанное исходное тело с пробелами и закрывает неподписанный запрос', async () => {
    const config: RostelecomConfig = { clientId: 'test-client', signingKey: 'test-key', domain: 'example.rt.ru' };
    let enabled = true;
    const lookupContact = vi.fn().mockResolvedValue('Тестовый контакт');
    const recordEvent = vi.fn();
    const app = express();
    const basePath = '/api/inbound/phone/rostelecom';
    app.use(basePath, express.json({ limit: '256kb', verify: captureRostelecomBody }));
    app.use(express.json({ limit: '5mb' }));
    app.use(basePath, createRostelecomRouter({
      config: () => enabled ? config : null,
      inAccount: async (fn) => fn(), lookupContact, recordEvent,
    }));
    // Публичный вебхук должен завершиться до сессионного гейта.
    app.use((_req, res) => { res.status(401).json({ error: 'Нужна сессия' }); });
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      server!.once('listening', resolve);
      server!.once('error', reject);
    });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${basePath}/get_number_info`;
    const body = '{\n "domain": "example.rt.ru", "from_number": "+79141234567", "request_number": "101"\n}';
    const headers = {
      'content-type': 'application/json', 'x-client-id': config.clientId,
      'x-client-sign': rostelecomSignature(config, Buffer.from(body)),
    };
    const signed = await fetch(url, { method: 'POST', body, headers });
    expect(signed.status).toBe(200);
    expect(await signed.json()).toMatchObject({ result: 0, displayName: 'Тестовый контакт' });
    expect(lookupContact).toHaveBeenCalledOnce();
    expect(lookupContact).toHaveBeenCalledWith('79141234567');

    const unsigned = await fetch(url, { method: 'POST', body, headers: { 'content-type': 'application/json' } });
    expect(unsigned.status).toBe(401);
    await unsigned.json();
    enabled = false;
    const disabled = await fetch(url, { method: 'POST', body, headers });
    expect(disabled.status).toBe(503);
    await disabled.json();
    expect(lookupContact).toHaveBeenCalledOnce();
    expect(recordEvent).not.toHaveBeenCalled();
  });
});
