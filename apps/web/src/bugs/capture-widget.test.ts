// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountAvateamBugCapture } from '../../../../packages/bug-capture-widget/src/index.js';

const endpoint = '/api/teamerp/bug-capture';
const send = vi.fn<typeof fetch>();
let unmount: (() => void) | undefined;

beforeEach(() => {
  send.mockReset();
  vi.stubGlobal('fetch', send);
  vi.spyOn(window, 'prompt').mockReturnValue(' Проблема ');
  vi.spyOn(window, 'alert').mockImplementation(() => {});
});
afterEach(() => {
  unmount?.();
  unmount = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Виджет внешнего стенда (#463, #465)', () => {
  it('использует сессию стенда и очищает диагностику до отправки', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    history.replaceState(null, '', '/projects/123?code=private#tab');
    send.mockResolvedValue(new Response(JSON.stringify({ id: 8, taskId: 18 }), { status: 201 }));
    unmount = mountAvateamBugCapture({ endpoint });
    console.warn('test');
    console.warn('password=private');
    const button = document.querySelector('button')!;
    button.click();
    expect(button.disabled).toBe(true);
    button.click();
    await vi.waitFor(() => expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('AVA-18')));
    expect(send).toHaveBeenCalledTimes(1);
    const [url, options] = send.mock.calls[0]!;
    expect(url).toBe(location.origin + endpoint);
    expect(options).toMatchObject({
      method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', referrerPolicy: 'origin',
    });
    expect(options?.headers).toEqual({ 'Content-Type': 'application/json', 'X-Avateam-Bug-Capture': '1' });
    expect(String(options?.body)).not.toContain('private');
    expect(JSON.parse(String(options?.body))).toMatchObject({
      description: 'Проблема',
      diagnostics: {
        url: location.origin + '/projects',
        consoleTail: [{ text: 'test' }, { text: '[скрыто]' }],
      },
    });
    expect(button.disabled).toBe(false);
    unmount();
    unmount = undefined;
    expect(document.querySelector('button')).toBeNull();
    expect(console.warn).toBe(warn);
  });

  it('передаёт в консоль любые аргументы и при отключении сохраняет чужую обёртку', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    send.mockResolvedValue(Response.json({ id: 8 }, { status: 201 }));
    unmount = mountAvateamBugCapture({ endpoint });
    const opaque = { toString: vi.fn(() => { throw new Error('private'); }) };
    const key = Symbol('private');
    console.warn(opaque, key);
    console.error(Object.create(null));
    expect(opaque.toString).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(opaque, key);
    expect(error).toHaveBeenCalledOnce();
    document.querySelector('button')!.click();
    await vi.waitFor(() => expect(window.alert).toHaveBeenCalled());
    expect(String(send.mock.calls[0]![1]?.body)).not.toContain('private');
    const wrapper = console.warn;
    const other = vi.fn((...args: unknown[]) => wrapper(...args));
    try {
      console.warn = other;
      unmount();
      expect(console.warn).toBe(other);
      console.warn('после отключения');
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });

  it('отклоняет старую настройку и внешние адреса до перехвата консоли', () => {
    const original = console.error;
    const old = { endpoint, erpUrl: 'https://erp.example.test', token: 'test' };
    expect(() => mountAvateamBugCapture(old)).toThrow();
    for (const path of ['https://other.example.test', '//other.example.test', '/\\other.example.test',
      '/api/../send', '/api?key=test', '/api#key', 'api/submit', '']) {
      expect(() => mountAvateamBugCapture({ endpoint: path })).toThrow();
    }
    expect(document.querySelector('button')).toBeNull();
    expect(console.error).toBe(original);
  });

  it('не отправляет отменённое, пустое или слишком длинное описание', () => {
    unmount = mountAvateamBugCapture({ endpoint });
    for (const text of [null, '  ', 'я'.repeat(4001)]) {
      vi.mocked(window.prompt).mockReturnValueOnce(text);
      document.querySelector('button')!.click();
    }
    expect(send).not.toHaveBeenCalled();
    expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('4000'));
  });

  it('объясняет отказ в доступе и разрешает повторить попытку', async () => {
    send.mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 8 }), { status: 201 }));
    unmount = mountAvateamBugCapture({ endpoint });
    const button = document.querySelector('button')!;
    button.click();
    await vi.waitFor(() => expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('Нет доступа')));
    expect(button.disabled).toBe(false);
    button.click();
    await vi.waitFor(() => expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('#8')));
  });
});
