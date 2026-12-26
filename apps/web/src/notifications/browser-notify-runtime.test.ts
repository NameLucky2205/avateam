import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Notification as BellItem } from '../api';

/*
 * Связка «ответ колокольчика → системное уведомление» на подменённых
 * window/document/localStorage: окружение тестов — node, без DOM.
 */

const toastMock = vi.fn();
vi.mock('@/components/ui/sonner', () => ({ toast: (...args: unknown[]) => toastMock(...args) }));
const playBeep = vi.fn();
vi.mock('./beep', () => ({ playBeep: () => playBeep(), primeBeep: () => undefined }));

interface FakeNotification {
  title: string;
  opts: { body?: string; tag?: string };
  onclick: (() => void) | null;
  close: () => void;
}

let shown: FakeNotification[] = [];
let permission: NotificationPermission = 'granted';
let store: Record<string, string> = {};
let visible = false;
let focused = false;

function installGlobals(): void {
  class FakeNotificationCtor {
    static get permission(): NotificationPermission { return permission; }
    static requestPermission = vi.fn(async () => permission);
    onclick: (() => void) | null = null;
    close = vi.fn();
    constructor(public title: string, public opts: { body?: string; tag?: string }) {
      shown.push(this);
    }
  }
  vi.stubGlobal('window', {
    Notification: FakeNotificationCtor,
    isSecureContext: true,
    focus: vi.fn(),
    localStorage: {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => { store[k] = v; },
    },
  });
  vi.stubGlobal('document', {
    get visibilityState() { return visible ? 'visible' : 'hidden'; },
    hasFocus: () => focused,
    // vue/runtime-dom при импорте заводит <template> — достаточно заглушки.
    createElement: () => ({}),
  });
}

function item(id: number, over: Partial<BellItem> = {}): BellItem {
  return {
    id, type: 'assigned', text: `Вам поставили задачу: «Т${id}»`,
    recordId: 500 + id, recordTitle: `Т${id}`, read: false,
    createdAt: '2026-10-16T10:00:00.000Z', ...over,
  };
}

async function freshRuntime() {
  vi.resetModules();
  return import('./browser-notify-runtime');
}

beforeEach(() => {
  shown = [];
  permission = 'granted';
  store = { 'avateam:browser-notify': '1' };
  visible = false;
  focused = false;
  toastMock.mockReset();
  playBeep.mockReset();
  installGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createBrowserNotifier', () => {
  it('открывает каждое событие только для браузера, даже если пришло больше трёх сразу', async () => {
    const rt = await freshRuntime();
    const openRecord = vi.fn();
    const n = rt.createBrowserNotifier({ openRecord });
    n.handle([], []);
    const events = [5, 4, 3, 2, 1].map(id => item(id));
    expect(n.handle([], events)).toBe(true);
    expect(shown.map(message => message.title)).toEqual(['Т1', 'Т2', 'Т3', 'Т4', 'Т5']);
    shown[4]!.onclick?.();
    expect(openRecord).toHaveBeenCalledWith(505, [5]);
    expect(n.handle([], events)).toBe(false);
    expect(shown).toHaveLength(5);
  });

  it('в смешанной пачке сворачивает только доступные в колокольчике события', async () => {
    const rt = await freshRuntime();
    const n = rt.createBrowserNotifier({ openRecord: vi.fn() });
    n.handle([], []);
    const shared = [5, 4, 3, 2, 1].map(id => item(id));
    n.handle(shared, [item(6), ...shared]);
    expect(shown.map(message => message.title)).toEqual(['Т1', 'Т2', 'Т3', 'Т6', 'Ещё уведомлений: 2']);
  });

  it('в фоне использует только отдельную выборку браузера, включая ранее неподдержанные события', async () => {
    const rt = await freshRuntime();
    const n = rt.createBrowserNotifier({ openRecord: vi.fn() });
    n.handle([item(8)], [item(10)]);
    expect(n.handle([item(11)], [])).toBe(false);
    expect(n.handle([item(11)], [item(12, { type: 'reminder' })])).toBe(true);
    expect(shown.map(message => message.title)).toEqual(['Т12']);
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('при открытом приложении не дублирует тост, а событие только для браузера не добавляет в тосты', async () => {
    visible = true; focused = true;
    const rt = await freshRuntime();
    const n = rt.createBrowserNotifier({ openRecord: vi.fn() });
    n.handle([], []);
    n.handle([item(2)], [item(2), item(3)]);
    expect(shown.map(message => message.title)).toEqual(['Т3']);
    expect(toastMock).toHaveBeenCalledOnce();
  });

  it('первый ответ только задаёт границу, следующий показывает новое и звучит', async () => {
    const rt = await freshRuntime();
    const openRecord = vi.fn();
    const n = rt.createBrowserNotifier({ openRecord });

    expect(n.handle([item(10), item(9)])).toBe(false);
    expect(shown).toHaveLength(0);

    expect(n.handle([item(11), item(10), item(9)])).toBe(true);
    expect(shown.map((s) => s.title)).toEqual(['Т11']);
    expect(shown[0]!.opts.tag).toBe('avateam-notification-11');
    expect(playBeep).toHaveBeenCalledTimes(1);
  });

  it('одно и то же не показывает дважды — ни в этой вкладке, ни в соседней', async () => {
    const rt = await freshRuntime();
    const a = rt.createBrowserNotifier({ openRecord: vi.fn() });
    const b = rt.createBrowserNotifier({ openRecord: vi.fn() });
    a.handle([item(10)]);
    b.handle([item(10)]);

    a.handle([item(11), item(10)]);
    a.handle([item(11), item(10)]);
    b.handle([item(11), item(10)]); // «соседняя вкладка»: узнаёт о показе из localStorage
    expect(shown).toHaveLength(1);
    expect(JSON.parse(store['avateam:browser-notify-shown']!)).toEqual([11]);
  });

  it('клик по уведомлению открывает запись и закрывает уведомление', async () => {
    const rt = await freshRuntime();
    const openRecord = vi.fn();
    const n = rt.createBrowserNotifier({ openRecord });
    n.handle([]);
    n.handle([item(3)]);
    shown[0]!.onclick!();
    expect(openRecord).toHaveBeenCalledWith(503, [3]);
    expect(shown[0]!.close).toHaveBeenCalled();
  });

  it('вкладка в фокусе — тост внутри страницы вместо системного окна', async () => {
    visible = true;
    focused = true;
    const rt = await freshRuntime();
    const n = rt.createBrowserNotifier({ openRecord: vi.fn() });
    n.handle([]);
    expect(n.handle([item(1)])).toBe(true);
    expect(shown).toHaveLength(0);
    expect(toastMock).toHaveBeenCalledTimes(1);
    expect(toastMock.mock.calls[0]![0]).toBe('Т1');
  });

  it('в открытом приложении показывает комментарии без разрешения на системные уведомления', async () => {
    visible = true; focused = true; permission = 'denied'; store = {};
    const rt = await freshRuntime();
    const openRecord = vi.fn();
    const n = rt.createBrowserNotifier({ openRecord });
    n.handle([item(10)]);
    expect(n.handle([item(11, { type: 'comment', text: 'Новый комментарий' }), item(10)])).toBe(true);
    expect(toastMock).toHaveBeenCalledTimes(1);
    expect(shown).toHaveLength(0);
    toastMock.mock.calls[0]![1].action.onClick();
    expect(openRecord).toHaveBeenCalledWith(511, [11]);
    n.handle([item(11, { type: 'comment' }), item(10)]);
    expect(toastMock).toHaveBeenCalledTimes(1);
  });

  it('после возврата в приложение показывает накопленное, если системные выключены', async () => {
    store = {};
    const rt = await freshRuntime();
    const n = rt.createBrowserNotifier({ openRecord: vi.fn() });
    n.handle([item(10)]);
    expect(n.handle([item(11, { type: 'status' }), item(10)])).toBe(false);
    visible = true; focused = true;
    expect(n.handle([item(11, { type: 'status' }), item(10)])).toBe(true);
    expect(toastMock).toHaveBeenCalledTimes(1);
  });

  it('в фоне с разрешением показывает комментарий и закрытие системным уведомлением', async () => {
    const rt = await freshRuntime();
    const n = rt.createBrowserNotifier({ openRecord: vi.fn() });
    n.handle([]);
    n.handle([item(1, { type: 'comment' }), item(2, { type: 'status', text: 'Вашу задачу закрыли' })]);
    expect(shown).toHaveLength(2);
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('тумблер выключен — в фоне молчит, после включения показывает накопленное', async () => {
    store = {};
    const rt = await freshRuntime();
    const n = rt.createBrowserNotifier({ openRecord: vi.fn() });
    n.handle([item(1)]);
    expect(n.handle([item(2), item(1)])).toBe(false);

    await rt.enableBrowserNotify();
    expect(n.handle([item(2), item(1)])).toBe(true); // накопленное после включения
    expect(n.handle([item(3), item(2), item(1)])).toBe(true);
    expect(shown.map((s) => s.title)).toEqual(['Т2', 'Т3']);
  });

  it('разрешение отозвали в браузере — не показывает и не звучит', async () => {
    const rt = await freshRuntime();
    const n = rt.createBrowserNotifier({ openRecord: vi.fn() });
    n.handle([]);
    permission = 'denied';
    expect(n.handle([item(1)])).toBe(false);
    expect(shown).toHaveLength(0);
    expect(toastMock).not.toHaveBeenCalled();
    expect(playBeep).not.toHaveBeenCalled();
  });
});

describe('enableBrowserNotify', () => {
  it('запрашивает разрешение и включает при согласии', async () => {
    store = {};
    permission = 'default';
    const rt = await freshRuntime();
    const N = (globalThis.window as unknown as { Notification: { requestPermission: ReturnType<typeof vi.fn> } }).Notification;
    N.requestPermission.mockImplementationOnce(async () => 'granted');
    expect(await rt.enableBrowserNotify()).toBe('granted');
    expect(rt.browserNotifyEnabled.value).toBe(true);
    expect(store['avateam:browser-notify']).toBe('1');
  });

  it('при отказе остаётся выключенным', async () => {
    store = {};
    permission = 'denied';
    const rt = await freshRuntime();
    expect(await rt.enableBrowserNotify()).toBe('denied');
    expect(rt.browserNotifyEnabled.value).toBe(false);
    expect(rt.browserNotifyPermission.value).toBe('denied');
    expect(store['avateam:browser-notify']).toBe('0');
  });

  it('без поддержки в браузере — unsupported', async () => {
    vi.stubGlobal('window', { isSecureContext: true, localStorage: window.localStorage });
    const rt = await freshRuntime();
    expect(await rt.enableBrowserNotify()).toBe('unsupported');
    expect(rt.browserNotifyEnabled.value).toBe(false);
  });

  it('выключение сохраняется', async () => {
    const rt = await freshRuntime();
    rt.disableBrowserNotify();
    expect(rt.browserNotifyEnabled.value).toBe(false);
    expect(store['avateam:browser-notify']).toBe('0');
  });
});
