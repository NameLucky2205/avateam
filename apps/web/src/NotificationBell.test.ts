// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { currentLocale, ensureLocaleLoaded } from '@/i18n';

const mocks = vi.hoisted(() => ({
  notifications: vi.fn(),
  markNotificationsRead: vi.fn(),
}));

vi.mock('./api', () => ({
  api: {
    notifications: mocks.notifications,
    markNotificationsRead: mocks.markNotificationsRead,
  },
}));

vi.mock('./notifications/browser-notify-runtime', async () => {
  const { ref } = await import('vue');
  return {
    browserNotifyEnabled: ref(false),
    createBrowserNotifier: () => ({ handle: () => false }),
    refreshBrowserPermission: vi.fn(),
  };
});

vi.mock('./NotificationSettings.vue', () => ({
  default: { name: 'NotificationSettings', template: '<div data-test="notif-settings-stub" />' },
}));

vi.mock('@/components/ui/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import NotificationBell from './NotificationBell.vue';

let host: HTMLDivElement;
let app: App;

const flush = async () => {
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
};

async function mountAndOpen() {
  app = createApp(NotificationBell);
  app.mount(host);
  await flush();
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label]')!;
  trigger.click();
  await flush();
}

function findPopoverContent(): HTMLElement {
  const content = document.querySelector<HTMLElement>('[data-reka-popper-content-wrapper] > div, [role="dialog"]');
  expect(content).not.toBeNull();
  return content!;
}

beforeEach(() => {
  vi.clearAllMocks();
  currentLocale.value = 'ru';
  host = document.createElement('div');
  document.body.append(host);
  mocks.notifications.mockResolvedValue({
    unread: 2,
    items: [
      { id: 1, type: 'comment', text: 'Новый комментарий', read: false, recordId: 42, recordTitle: 'Задача #42', createdAt: new Date().toISOString() },
    ],
  });
  mocks.markNotificationsRead.mockResolvedValue({ ok: true });
});

afterEach(() => {
  app.unmount();
  host.remove();
  currentLocale.value = 'ru';
});

describe('#572 NotificationBell responsive popover width and wrapping header (RU & EN)', () => {
  it('uses w-[min(25rem,calc(100vw-1rem))] (not w-80) and flex-wrap header in RU locale', async () => {
    await mountAndOpen();

    const content = findPopoverContent();
    expect(content.className).toContain('w-[min(25rem,calc(100vw-1rem))]');
    expect(content.className).not.toMatch(/(?:^|\s)w-80(?:\s|$)/);

    const markAllBtn = [...content.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Прочитать все'));
    expect(markAllBtn).toBeDefined();
    expect(markAllBtn!.disabled).toBe(false);

    const header = markAllBtn!.parentElement!;
    expect(header.className).toContain('flex-wrap');
    expect(header.querySelector('[role="tablist"]')).not.toBeNull();

    // Clicking «Прочитать все» still marks notifications read cleanly.
    markAllBtn!.click();
    await flush();
    expect(mocks.markNotificationsRead).toHaveBeenCalledTimes(1);

    // Switching to settings tab keeps the wider settings width.
    const settingsTab = [...content.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      .find((b) => b.textContent?.trim() === 'Настройки')!;
    settingsTab.click();
    await flush();
    expect(content.className).toContain('w-[min(28rem,calc(100vw-1rem))]');
  });

  it('uses w-[min(25rem,calc(100vw-1rem))] and flex-wrap header for longer EN label "Mark all as read"', async () => {
    await ensureLocaleLoaded('en');
    currentLocale.value = 'en';
    await mountAndOpen();

    const content = findPopoverContent();
    expect(content.className).toContain('w-[min(25rem,calc(100vw-1rem))]');
    expect(content.className).not.toMatch(/(?:^|\s)w-80(?:\s|$)/);

    const tabs = [...content.querySelectorAll<HTMLButtonElement>('[role="tab"]')].map((b) => b.textContent?.trim());
    expect(tabs).toEqual(['Notifications', 'Settings']);

    const markAllBtn = [...content.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Mark all as read'));
    expect(markAllBtn).toBeDefined();
    expect(markAllBtn!.parentElement!.className).toContain('flex-wrap');
  });
});
