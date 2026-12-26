// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';

const mocks = vi.hoisted(() => ({
  enableBrowserNotify: vi.fn(),
  disableBrowserNotify: vi.fn(),
  refreshBrowserPermission: vi.fn(),
}));
vi.mock('./browser-notify-runtime', async () => {
  const { ref: mkRef } = await import('vue');
  return {
    browserNotifyEnabled: mkRef(false),
    browserNotifyPermission: mkRef<'default' | 'granted' | 'denied' | 'unsupported'>('default'),
    enableBrowserNotify: mocks.enableBrowserNotify,
    disableBrowserNotify: mocks.disableBrowserNotify,
    refreshBrowserPermission: mocks.refreshBrowserPermission,
  };
});

import BrowserNotifySection from './BrowserNotifySection.vue';
import MailToggle from '../mail/settings/MailToggle.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => { app?.unmount(); host?.remove(); app = undefined; host = undefined; vi.clearAllMocks(); });

describe('WCAG 2.5.8 switches (>= 24px height)', () => {
  it('BrowserNotifySection использует h-6 w-11 switch и текст >= 12px', async () => {
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(BrowserNotifySection);
    app.mount(host);
    await nextTick();

    const sw = host.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(sw.className).toContain('h-6');
    expect(sw.className).toContain('w-11');
    expect(host.innerHTML).not.toMatch(/text-\[1[01]px\]/);
    sw.click();
    expect(mocks.enableBrowserNotify).toHaveBeenCalledOnce();
  });

  it('MailToggle использует h-6 w-11 switch и эмитит переключение', async () => {
    const val = ref(false);
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      setup: () => () => h(MailToggle, {
        modelValue: val.value,
        label: 'Показывать подпись',
        'onUpdate:modelValue': (v: boolean) => { val.value = v; },
      }),
    });
    app.mount(host);
    await nextTick();

    const sw = host.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(sw.className).toContain('h-6');
    expect(sw.className).toContain('w-11');
    sw.click();
    await nextTick();
    expect(val.value).toBe(true);
    expect(sw.getAttribute('aria-checked')).toBe('true');
  });
});
