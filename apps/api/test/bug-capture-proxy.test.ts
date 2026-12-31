import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBugCaptureProxy } from '../../../packages/bug-capture-widget/src/server.js';

const standOrigin = 'https://stage.example.test';
const erpOrigin = 'https://erp.example.test';
const token = 'bugstand_1_' + 'a'.repeat(48);
const config = {
  standOrigin, erpOrigin, token,
  authorize: async (req: Request) => req.headers.get('Cookie') === 'test-session=valid',
};
const post = createBugCaptureProxy(config);
const send = vi.fn<typeof fetch>();

function request(body = '{"description":"Тест"}', headers: Record<string, string> = {}) {
  return new Request(standOrigin + '/api/teamerp/bug-capture', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Avateam-Bug-Capture': '1',
      Origin: standOrigin,
      Cookie: 'test-session=valid',
      ...headers,
    },
    body,
  });
}

beforeEach(() => {
  send.mockReset();
  vi.stubGlobal('fetch', send);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('Серверный адаптер стенда (#463, #465)', () => {
  it('передаёт в фиксированный ERP только проверенные поля и серверный ключ', async () => {
    send.mockResolvedValue(Response.json({ id: 8, taskId: 18, debug: token }, {
      status: 201, headers: { 'Set-Cookie': 'erp=private' },
    }));
    const response = await post(request(JSON.stringify({
      description: ' Тест ', createIntakeTask: false, videoBase64: 'ignored', dueAt: '2026-01-02',
      erpOrigin: 'https://other.example.test', token: 'ignored',
      diagnostics: {
        url: standOrigin + '/projects/123?code=private#tab', viewport: '1280x720',
        source: 'erp', cookie: 'private', consoleTail: [{ time: 'now', kind: 'console.warn', text: 'password=private' }],
      },
    }), {
      'Sec-Fetch-Site': 'same-origin', Host: 'other.example.test', Authorization: 'Bearer from-user',
      'X-Forwarded-For': '192.0.2.1', 'X-Forwarded-Host': 'other.example.test',
    }));
    expect(send).toHaveBeenCalledTimes(1);
    const [url, options] = send.mock.calls[0]!;
    expect(url).toBe(erpOrigin + '/api/bug-capture/external');
    expect(options).toMatchObject({ method: 'POST', redirect: 'error' });
    expect(options?.headers).toEqual({
      'Content-Type': 'application/json', Authorization: 'Bearer ' + token, Origin: standOrigin,
    });
    expect(JSON.parse(String(options?.body))).toEqual({
      description: 'Тест', createIntakeTask: true,
      diagnostics: {
        url: standOrigin + '/projects', viewport: '1280x720',
        consoleTail: [{ time: 'now', kind: 'console.warn', text: '[скрыто]' }],
      },
    });
    expect(response.status).toBe(201);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.has('Set-Cookie')).toBe(false);
    expect(await response.json()).toEqual({ id: 8, taskId: 18 });
  });

  it('не принимает origin чужой страницы в диагностике', async () => {
    send.mockResolvedValue(Response.json({ id: 8 }, { status: 201 }));
    const result = await post(request(JSON.stringify({
      description: 'Тест', diagnostics: { url: standOrigin + '.other.test/mail' },
    })));
    expect(JSON.parse(String(send.mock.calls[0]![1]?.body)).diagnostics.url).toBe(standOrigin + '/');
    expect(await result.json()).toEqual({ id: 8 });
  });

  it.each([
    ['Origin', undefined, 403],
    ['Origin', 'null', 403],
    ['Origin', 'https://other.example.test', 403],
    ['Cookie', undefined, 403],
    ['X-Avateam-Bug-Capture', undefined, 403],
    ['Sec-Fetch-Site', 'same-site', 403],
    ['Content-Type', 'text/plain', 415],
    ['Content-Length', '262145', 413],
  ] as const)('проверяет %s=%s до чтения тела', async (key, value, status) => {
    const req = request();
    if (value === undefined) req.headers.delete(key);
    else req.headers.set(key, value);
    expect((await post(req)).status).toBe(status);
    expect(req.bodyUsed).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('не открывает CORS и отказывает при сбое проверки доступа', async () => {
    const options = await post(new Request(standOrigin, { method: 'OPTIONS' }));
    expect(options.status).toBe(405);
    expect(options.headers.has('Access-Control-Allow-Origin')).toBe(false);
    const unavailable = createBugCaptureProxy({ ...config, authorize: () => { throw new Error('test'); } });
    expect((await unavailable(request())).status).toBe(503);
    expect(send).not.toHaveBeenCalled();
  });

  it('отклоняет запросы без корректного описания и ограничивает размер без Content-Length', async () => {
    for (const body of ['{', 'null', '{}', '{"description":"  "}', JSON.stringify({ description: 'я'.repeat(4001) })]) {
      expect((await post(request(body))).status).toBe(400);
    }
    const oversized = request(JSON.stringify({ description: 'Тест', data: 'я'.repeat(131072) }));
    expect(oversized.headers.has('Content-Length')).toBe(false);
    expect((await post(oversized)).status).toBe(413);
    expect(send).not.toHaveBeenCalled();
  });

  it('скрывает ошибки и служебные поля ERP, различает превышение лимита', async () => {
    send.mockResolvedValueOnce(new Response(token, { status: 429 }))
      .mockResolvedValueOnce(new Response(token, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ id: token }, { status: 201 }))
      .mockRejectedValueOnce(new Error(token));
    for (const status of [429, 502, 502, 502]) {
      const result = await post(request());
      expect(result.status).toBe(status);
      expect(await result.text()).toBe('');
    }
  });

  it('не использует персональный токен расширения для стенда', () => {
    const personal = 'bugcap_1_' + 'a'.repeat(48);
    expect(() => createBugCaptureProxy({ ...config, token: personal })).toThrow(/серверный ключ/);
    expect(send).not.toHaveBeenCalled();
  });

  it('не запускается с небезопасной конфигурацией', () => {
    for (const origin of ['http://stage.example.test', 'https://*.example.test', standOrigin + '/path', 'https://user@stage.example.test']) {
      expect(() => createBugCaptureProxy({ ...config, standOrigin: origin })).toThrow();
      expect(() => createBugCaptureProxy({ ...config, erpOrigin: origin })).toThrow();
    }
    expect(() => createBugCaptureProxy({ ...config, token: undefined })).toThrow();
    expect(() => createBugCaptureProxy({ ...config, authorize: undefined as never })).toThrow();
  });
});
