import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { createRostelecomHandlers, rostelecomSignature, type RostelecomDependencies } from './rostelecom.js';

// Тестовые реквизиты: ни одно значение не относится к рабочему кабинету.
const config = { clientId: 'journal-client', signingKey: 'journal-key', domain: 'example.rt.ru' };
const baseEvent = {
  session_id: 'journal-session', timestamp: '2026-11-20 15:34:53.311',
  type: 'incoming', state: 'new', from_number: 'sip:+79140000001@example.rt.ru',
  request_number: 'sip:101@example.rt.ru', request_pin: '101',
};

function response() {
  return { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() } as unknown as Response;
}
function request(event: unknown): Request {
  const raw = Buffer.from(JSON.stringify(event));
  return { body: event, rostelecomRawBody: raw, get: (name: string) => ({
    'x-client-id': config.clientId, 'x-client-sign': rostelecomSignature(config, raw),
  })[name.toLowerCase()] } as unknown as Request;
}
function setup() {
  const recordEvent = vi.fn().mockResolvedValue(undefined);
  const ingestCall = vi.fn().mockResolvedValue(null);
  const deps = {
    config: () => config, inAccount: async <T>(fn: () => Promise<T>) => fn(),
    lookupContact: vi.fn().mockResolvedValue(null), ingestCall, recordEvent,
  };
  return { handlers: createRostelecomHandlers(deps as RostelecomDependencies), recordEvent, ingestCall };
}

describe('журнал маршрута звонка Ростелекома', () => {
  it('передаёт каждое состояние в технический журнал, включая внутренний перевод', async () => {
    const h = setup();
    for (const event of [
      baseEvent,
      { ...baseEvent, state: 'calling' },
      { ...baseEvent, state: 'connected' },
      { ...baseEvent, state: 'connected', type: 'internal', from_pin: '101', request_pin: '102', request_number: 'sip:102@example.rt.ru' },
      { ...baseEvent, state: 'end' },
    ]) await h.handlers.callEvents(request(event), response());
    expect(h.recordEvent).toHaveBeenCalledTimes(5);
    expect(h.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
      domain: config.domain, sessionId: 'journal-session', type: 'internal', state: 'connected',
      fromPin: '101', requestPin: '102',
    }));
  });

  it('нормализует время без зоны из московского UTC+3', async () => {
    const h = setup();
    await h.handlers.callEvents(request({ ...baseEvent, state: 'end' }), response());
    expect(h.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
      occurredAt: '2026-11-20T12:34:53.311Z', originalTimestamp: '2026-11-20 15:34:53.311',
    }));
  });

  it.each([
    ['2026-11-20T12:34:53.311Z', '2026-11-20T12:34:53.311Z'],
    ['2026-11-20T15:34:53.311+03:00', '2026-11-20T12:34:53.311Z'],
  ])('сохраняет явную временную зону %s', async (timestamp, occurredAt) => {
    const h = setup();
    const res = response();
    await h.handlers.callEvents(request({ ...baseEvent, timestamp, state: 'end' }), res);
    expect(res.status).not.toHaveBeenCalled();
    expect(h.recordEvent).toHaveBeenCalledWith(expect.objectContaining({ occurredAt }));
  });

  it('ошибка технического журнала не подтверждается провайдеру', async () => {
    const h = setup();
    h.recordEvent.mockRejectedValue(new Error('event storage unavailable'));
    const res = response();
    await expect(h.handlers.callEvents(request(baseEvent), res)).rejects.toThrow('event storage unavailable');
    expect(res.json).not.toHaveBeenCalled();
  });

  it('неверная подпись не достигает технического журнала', async () => {
    const h = setup();
    const req = request(baseEvent);
    req.get = (() => 'bad') as unknown as Request['get'];
    const res = response();
    await h.handlers.callEvents(req, res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(h.recordEvent).not.toHaveBeenCalled();
  });
});
