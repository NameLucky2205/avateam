// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

vi.hoisted(() => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
});

const mocks = vi.hoisted(() => ({
  searchEverywhere: vi.fn(),
}));

vi.mock('./api', () => ({
  api: {
    searchEverywhere: mocks.searchEverywhere,
  },
}));

vi.mock('reka-ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('reka-ui')>();
  const pass = { template: '<div><slot /></div>' };
  return {
    ...actual,
    DialogRoot: { props: ['open'], emits: ['update:open'], template: '<div v-if="open"><slot /></div>' },
    DialogPortal: pass,
    DialogOverlay: pass,
    DialogContent: { template: '<div v-bind="$attrs"><slot /></div>' },
    DialogTitle: pass,
    DialogDescription: pass,
  };
});

import CommandPalette from './CommandPalette.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  mocks.searchEverywhere.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
});

describe('CommandPalette.vue — группы базы знаний (GitLab #307)', () => {
  it('разделяет статьи вики на «База знаний · Компания» и «База знаний · Поддержка» и передаёт space при клике', async () => {
    mocks.searchEverywhere.mockResolvedValue({
      records: { data: [], meta: { total: 0, page: 1, limit: 30 } },
      wiki: [
        { id: 10, title: 'Регламент VPN', kind: 'page', space: 'wiki', matchedIn: 'title', snippet: 'Настройка доступа' },
        { id: 25, title: 'Сброс VPN клиента', kind: 'page', space: 'helpdesk', matchedIn: 'text', snippet: 'Пошаговая инструкция' },
      ],
      events: [],
    });
    const onOpenWiki = vi.fn();

    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(CommandPalette, {
        open: true,
        types: [],
        'onOpen-wiki': onOpenWiki,
      }),
    });
    app.mount(host);
    await nextTick();

    const input = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    input.value = 'vpn';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(250);
    await nextTick();

    expect(host.querySelector('[data-test="palette-kb-company-heading"]')?.textContent).toContain('База знаний · Компания');
    expect(host.querySelector('[data-test="palette-kb-helpdesk-heading"]')?.textContent).toContain('База знаний · Поддержка');
    expect(host.textContent).toContain('Настройка доступа');
    expect(host.textContent).toContain('Пошаговая инструкция');

    const buttons = [...host.querySelectorAll('button')];
    buttons.find((b) => b.textContent?.includes('Регламент VPN'))!.click();
    expect(onOpenWiki).toHaveBeenCalledWith(10, 'wiki');

    buttons.find((b) => b.textContent?.includes('Сброс VPN клиента'))!.click();
    expect(onOpenWiki).toHaveBeenCalledWith(25, 'helpdesk');
  });

  it('не показывает «База знаний · Поддержка», если в выдаче только статьи компании', async () => {
    mocks.searchEverywhere.mockResolvedValue({
      records: { data: [], meta: { total: 0, page: 1, limit: 30 } },
      wiki: [
        { id: 10, title: 'Регламент', kind: 'page', space: 'wiki', matchedIn: 'title' },
      ],
      events: [],
    });

    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(CommandPalette, { open: true, types: [] }),
    });
    app.mount(host);
    await nextTick();

    const input = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    input.value = 'регламент';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(250);
    await nextTick();

    expect(host.querySelector('[data-test="palette-kb-company-heading"]')).not.toBeNull();
    expect(host.querySelector('[data-test="palette-kb-helpdesk-heading"]')).toBeNull();
  });
});
