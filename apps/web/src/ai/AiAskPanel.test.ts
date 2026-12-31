// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';

const { aiChats } = vi.hoisted(() => ({ aiChats: vi.fn() }));
vi.mock('../api', () => ({ api: { aiChats, aiChat: vi.fn(), aiChatHistory: vi.fn(), aiAct: vi.fn(), deleteAiChat: vi.fn() } }));

import AiAskPanel from './AiAskPanel.vue';

let app: App | null = null;
let host: HTMLDivElement | null = null;

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
    await nextTick();
  }
}

beforeEach(() => {
  aiChats.mockReset().mockResolvedValue([]);
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = null;
  host = null;
  document.querySelectorAll('[role="alertdialog"]').forEach((el) => el.remove());
});

describe('AiAskPanel Escape handling', () => {
  it('закрывается по клавише Escape когда открыт', async () => {
    const open = ref(true);
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      setup: () => () => h(AiAskPanel, {
        open: open.value,
        'onUpdate:open': (v: boolean) => { open.value = v; },
      }),
    });
    app.mount(host);
    await flush();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flush();

    expect(open.value).toBe(false);
  });

  it('не закрывается по Escape, если поверх открыт alertdialog подтверждения', async () => {
    const open = ref(true);
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      setup: () => () => h(AiAskPanel, {
        open: open.value,
        'onUpdate:open': (v: boolean) => { open.value = v; },
      }),
    });
    app.mount(host);
    await flush();

    const alertEl = document.createElement('div');
    alertEl.setAttribute('role', 'alertdialog');
    document.body.append(alertEl);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flush();

    expect(open.value).toBe(true);
  });
});
