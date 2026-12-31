import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import {
  createRostelecomHandlers,
  rostelecomSignature,
  verifyRostelecomDelivery,
  type RostelecomConfig,
  type RostelecomDependencies,
} from './rostelecom.js';

// Public example from Ростелеком's API guide, not an account credential (split to prevent gitleaks entropy false-positives).
const config: RostelecomConfig = {
  clientId: ['000003C4', '05E6525C', '64C18425', '8C44EC99'].join(''),
  signingKey: ['00000716', 'ABDA6D4D', 'FF10F82B', 'CBBFC532'].join(''),
  domain: 'example.rt.ru',
};
const example = '{"request_number": "+74951234567","from_sipuri": "test_user@cloudpbx.rt.ru"}';

function harness(body: unknown, overrides: Partial<RostelecomDependencies> = {}) {
  const raw = Buffer.from(JSON.stringify(body));
  const req = {
    body,
    rostelecomRawBody: raw,
    get: (name: string) => ({
      'x-client-id': config.clientId,
      'x-client-sign': rostelecomSignature(config, raw),
    })[name.toLowerCase()],
  } as unknown as Request;
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Response;
  const deps: RostelecomDependencies = {
    config: () => config,
    inAccount: async (fn) => fn(),
    lookupContact: vi.fn().mockResolvedValue('Иван Петров'),
    recordEvent: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  return { req, res, deps, handlers: createRostelecomHandlers(deps) };
}

const endEvent = {
  session_id: 'session-123', timestamp: '2026-11-03 10:20:30.456',
  type: 'incoming', state: 'end',
  from_number: 'sip:+79141234567@192.168.0.1',
  request_number: 'sip:101@192.168.0.1', is_record: 'true',
};

describe('Ростелеком: подпись исходного тела', () => {
  it('совпадает с примером официального руководства', () => {
    expect(rostelecomSignature(config, Buffer.from(example)))
      .toBe('fc95a524342dc68df90f7488e6d821c5a8a3b667d585490b50ebf939f1202c36');
  });

  it('пересериализация и подмена тела не проходят', () => {
    const signature = rostelecomSignature(config, Buffer.from(example));
    expect(verifyRostelecomDelivery(config, config.clientId, signature, Buffer.from(example))).toEqual({ ok: true });
    expect(verifyRostelecomDelivery(config, config.clientId, signature, Buffer.from(JSON.stringify(JSON.parse(example)))))
      .toMatchObject({ ok: false, status: 401 });
    expect(verifyRostelecomDelivery(config, config.clientId, signature, Buffer.from(`${example} `)))
      .toMatchObject({ ok: false, status: 401 });
  });

  it('без конфигурации закрыт, без исходных байтов и с чужим id — отказ', () => {
    expect(verifyRostelecomDelivery(null, undefined, undefined, undefined)).toMatchObject({ ok: false, status: 503 });
    expect(verifyRostelecomDelivery(config, config.clientId, 'a'.repeat(64), undefined)).toMatchObject({ ok: false, status: 401 });
    expect(verifyRostelecomDelivery(config, 'other', rostelecomSignature(config, Buffer.from(example)), Buffer.from(example)))
      .toMatchObject({ ok: false, status: 401 });
    for (const signature of ['', 'a', 'g'.repeat(64), 'a'.repeat(128)]) {
      expect(verifyRostelecomDelivery(config, config.clientId, signature, Buffer.from(example)))
        .toMatchObject({ ok: false, status: 401 });
    }
  });
});

describe('get_number_info', () => {
  it('ищет контакт по пользовательской части SIP, в контексте аккаунта', async () => {
    const inAccount = vi.fn();
    const inAccountFn: RostelecomDependencies['inAccount'] = async (fn) => { inAccount(); return fn(); };
    const h = harness({ domain: config.domain, from_number: endEvent.from_number, request_number: endEvent.request_number }, { inAccount: inAccountFn });
    await h.handlers.getNumberInfo(h.req, h.res);
    expect(inAccount).toHaveBeenCalledOnce();
    expect(h.deps.lookupContact).toHaveBeenCalledWith('79141234567');
    expect(h.res.json).toHaveBeenCalledWith({ result: 0, resultMessage: '', displayName: 'Иван Петров' });
    expect(h.deps.recordEvent).not.toHaveBeenCalled();
  });

  it('чужой домен не получает имя клиента', async () => {
    const h = harness({ domain: 'other.rt.ru', from_number: '+79141234567', request_number: '+74951234567' });
    await h.handlers.getNumberInfo(h.req, h.res);
    expect(h.res.status).toHaveBeenCalledWith(403);
    expect(h.deps.lookupContact).not.toHaveBeenCalled();
  });

  it('не создаёт контакт для неизвестного или нетелефонного SIP-адреса', async () => {
    const h = harness({ domain: config.domain, from_number: 'sip:admin@123456789012.rt.ru', request_number: '101' });
    await h.handlers.getNumberInfo(h.req, h.res);
    expect(h.deps.lookupContact).not.toHaveBeenCalled();
    expect(h.res.json).toHaveBeenCalledWith({ result: 0, resultMessage: '', displayName: '' });
    expect(h.deps.recordEvent).not.toHaveBeenCalled();
  });

  it('отсекает добавочный номер и SIP-параметры при поиске контакта (#731)', async () => {
    for (const from_number of [
      '+7 (495) 000-01-63 доб. 123',
      'sip:+74950000163;ext=123@192.168.0.1',
    ]) {
      const h = harness({ domain: config.domain, from_number, request_number: '101' });
      await h.handlers.getNumberInfo(h.req, h.res);
      expect(h.deps.lookupContact).toHaveBeenCalledWith('74950000163');
      expect(h.res.json).toHaveBeenCalledWith({ result: 0, resultMessage: '', displayName: 'Иван Петров' });
    }
  });
});

describe('call_events', () => {
  it('сохраняет завершённое событие с исходным временем и без выдуманной длительности', async () => {
    const h = harness(endEvent);
    await h.handlers.callEvents(h.req, h.res);
    expect(h.deps.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
      domain: config.domain, sessionId: 'session-123', type: 'incoming', state: 'end',
      occurredAt: '2026-11-03T07:20:30.456Z', originalTimestamp: endEvent.timestamp,
      fromNumber: endEvent.from_number, requestNumber: endEvent.request_number, recordingAvailable: true,
    }));
    expect(h.res.json).toHaveBeenCalledWith({ result: 0, resultMessage: '' });
    const saved = vi.mocked(h.deps.recordEvent).mock.calls[0]![0];
    expect(saved).not.toHaveProperty('duration');
    expect(saved).not.toHaveProperty('recordingUrl');
  });

  it('передаёт номера обеих сторон исходящего звонка без смешивания с доменом SIP', async () => {
    const h = harness({ ...endEvent, type: 'outbound', from_number: 'sip:101@192.168.0.1', request_number: 'sip:+74951234567@192.168.0.1' });
    await h.handlers.callEvents(h.req, h.res);
    expect(h.deps.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'outbound', fromNumber: 'sip:101@192.168.0.1', requestNumber: 'sip:+74951234567@192.168.0.1',
    }));
  });

  it('сохраняет промежуточные и внутренние события для прослеживаемости маршрута', async () => {
    for (const event of [
      { ...endEvent, state: 'connected' }, { ...endEvent, type: 'internal' },
      { ...endEvent, from_number: 'sip:admin@123456789012.rt.ru' },
    ]) {
      const h = harness(event);
      await h.handlers.callEvents(h.req, h.res);
      expect(h.deps.recordEvent).toHaveBeenCalledOnce();
      expect(h.res.json).toHaveBeenCalledWith({ result: 0, resultMessage: '' });
    }
  });

  it('отклоняет неверную схему после подписи и не трогает журнал', async () => {
    const h = harness({ ...endEvent, state: 'something', timestamp: 'yesterday' });
    await h.handlers.callEvents(h.req, h.res);
    expect(h.res.status).toHaveBeenCalledWith(400);
    expect(h.deps.recordEvent).not.toHaveBeenCalled();
  });

  it('проверяет подлинность до работы с клиентами', async () => {
    const h = harness(endEvent);
    h.req.get = (() => 'bad') as unknown as Request['get'];
    await h.handlers.callEvents(h.req, h.res);
    expect(h.res.status).toHaveBeenCalledWith(401);
    expect(h.deps.recordEvent).not.toHaveBeenCalled();
  });

  it('сбой сохранения не подтверждается: АТС сможет повторить доставку', async () => {
    const h = harness(endEvent, { recordEvent: vi.fn().mockRejectedValue(new Error('storage unavailable')) });
    await expect(h.handlers.callEvents(h.req, h.res)).rejects.toThrow('storage unavailable');
    expect(h.res.json).not.toHaveBeenCalled();
  });
});


describe('асинхронное уточнение завершённого звонка', () => {
  it('подтверждает сохранённое событие до завершения API и запускает уточнение в контексте аккаунта', async () => {
    const order: string[] = [];
    const refreshSession = vi.fn(() => { order.push('refresh'); return new Promise<void>(() => {}); });
    const inAccountFn: RostelecomDependencies['inAccount'] = async (fn) => { order.push('account'); return fn(); };
    const h = harness(endEvent, { inAccount: inAccountFn, refreshSession });
    vi.mocked(h.res.json).mockImplementation(() => { order.push('ack'); return h.res; });
    await h.handlers.callEvents(h.req, h.res);
    expect(refreshSession).toHaveBeenCalledWith(config.domain,'session-123');
    expect(order).toEqual(['account','ack','account','refresh']);
  });
  it('не запускает уточнение до end и после неуспешного сохранения', async () => {
    const refreshSession = vi.fn().mockResolvedValue(undefined);
    const h = harness({ ...endEvent, state: 'connected' }, { refreshSession });
    await h.handlers.callEvents(h.req,h.res); expect(refreshSession).not.toHaveBeenCalled();
    const failed = harness(endEvent,{ refreshSession, recordEvent: vi.fn().mockRejectedValue(new Error('storage unavailable')) });
    await expect(failed.handlers.callEvents(failed.req,failed.res)).rejects.toThrow('storage unavailable');
    expect(refreshSession).not.toHaveBeenCalled();
  });
});
