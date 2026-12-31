// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

const mocks = vi.hoisted(() => ({
  req: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../http', () => ({ req: mocks.req }));
vi.mock('@/lib/action-help', () => ({ confirmAction: async () => true }));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

import WebhooksConstructor from './WebhooksConstructor.vue';

const AUTO_DISABLED_WEBHOOK = {
  id: 5,
  name: 'Slack Hook',
  url: 'https://hooks.example.com/slack',
  events: ['record.*'],
  active: true,
  failureCount: 20,
  disabledAt: '2026-12-29T12:00:00.000Z',
  lastError: 'HTTP 503',
  createdAt: '2026-12-01T00:00:00.000Z',
};

let app: App | null = null;
let host: HTMLDivElement;

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}

async function mountView(initialWebhooks: unknown[]) {
  mocks.req.mockResolvedValueOnce(initialWebhooks);
  host = document.createElement('div');
  app = createApp({ render: () => h(WebhooksConstructor) });
  app.mount(host);
  await flush();
}

function findButton(text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes(text));
}

afterEach(() => {
  app?.unmount();
  app = null;
  vi.resetAllMocks();
});

describe('WebhooksConstructor (#490): отображение авто-отключения и повторное включение', () => {
  it('показывает статус «авто-отключён», число сбоев, последнюю ошибку и кнопку «Включить снова»', async () => {
    await mountView([AUTO_DISABLED_WEBHOOK]);

    expect(host.textContent).toContain('авто-отключён');
    expect(host.textContent).toContain('HTTP 503');
    expect(host.textContent).toContain('20');
    const reenableBtn = findButton('Включить снова');
    expect(reenableBtn).toBeDefined();

    // Клик по «Включить снова» шлёт PATCH { active: true } и переводит вебхук в «активен».
    mocks.req.mockResolvedValueOnce({
      ...AUTO_DISABLED_WEBHOOK,
      active: true,
      failureCount: 0,
      disabledAt: null,
      lastError: null,
    });
    reenableBtn!.click();
    await flush();

    expect(mocks.req).toHaveBeenCalledWith('/api/webhooks/5', {
      method: 'PATCH',
      body: JSON.stringify({ active: true }),
    });
    expect(host.textContent).toContain('активен');
    expect(host.textContent).not.toContain('авто-отключён');
    expect(findButton('Включить снова')).toBeUndefined();
  });

  it('успешный тест авто-отключённого вебхука сбрасывает авто-отключение в интерфейсе', async () => {
    await mountView([AUTO_DISABLED_WEBHOOK]);
    expect(host.textContent).toContain('авто-отключён');

    mocks.req.mockResolvedValueOnce({ delivered: true });
    findButton('Тест')!.click();
    await flush();

    expect(mocks.req).toHaveBeenCalledWith('/api/webhooks/5/test', { method: 'POST' });
    expect(host.textContent).toContain('активен');
    expect(host.textContent).not.toContain('авто-отключён');
    expect(findButton('Включить снова')).toBeUndefined();
  });
});
