// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
  searchWiki: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    devDocsReminder: {
      get: mocks.get,
      save: mocks.save,
    },
  },
}));
vi.mock('../api/kb', () => ({
  kbApi: {
    searchWiki: mocks.searchWiki,
  },
}));
vi.mock('@/components/ui/sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

import DevTaskDocsReminderBox from './DevTaskDocsReminderBox.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

async function mountBox(props: { recordId: number; isClosed?: boolean }): Promise<HTMLDivElement> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ setup: () => () => h(DevTaskDocsReminderBox, { ...props, mayEdit: true }) });
  app.mount(host);
  await flush();
  return host;
}

describe('DevTaskDocsReminderBox (#434)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    app?.unmount();
    app = undefined;
    host?.remove();
    host = undefined;
  });

  it('показывает отмеченные страницы вики и мягкий баннер при закрытой задаче', async () => {
    mocks.get.mockResolvedValue({
      recordId: 101,
      needsDocsUpdate: true,
      pendingCount: 1,
      canEdit: true,
      docsToUpdate: [
        {
          id: 1,
          wikiPageId: 40,
          title: 'Руководство по API',
          updated: false,
          updatedBy: null,
          updatedByName: null,
          updatedAt: null,
          wikiVisible: true,
        },
      ],
    });

    const el = await mountBox({ recordId: 101, isClosed: true });
    expect(el.querySelector('[data-test="docs-pending-count"]')?.textContent).toContain('Осталось: 1');
    expect(el.querySelector('[data-test="docs-reminder-pending-banner"]')?.textContent)
      .toContain('Задача закрыта');
    expect(el.querySelector('[data-test="docs-reminder-item-1"] a')?.textContent)
      .toContain('Руководство по API');
  });

  it('добавляет пункт документации и сохраняет через PATCH', async () => {
    mocks.get.mockResolvedValue({
      recordId: 101,
      needsDocsUpdate: true,
      pendingCount: 1,
      canEdit: true,
      docsToUpdate: [
        {
          id: 1,
          wikiPageId: 40,
          title: 'Руководство по API',
          updated: false,
          updatedBy: null,
          updatedByName: null,
          updatedAt: null,
          wikiVisible: true,
        },
      ],
    });
    mocks.save.mockResolvedValue({
      recordId: 101,
      needsDocsUpdate: true,
      pendingCount: 2,
      canEdit: true,
      docsToUpdate: [
        {
          id: 1,
          wikiPageId: 40,
          title: 'Руководство по API',
          updated: false,
          updatedBy: null,
          updatedByName: null,
          updatedAt: null,
          wikiVisible: true,
        },
        {
          id: 2,
          wikiPageId: null,
          title: 'README выкладки',
          updated: false,
          updatedBy: null,
          updatedByName: null,
          updatedAt: null,
          wikiVisible: true,
        },
      ],
    });

    const el = await mountBox({ recordId: 101, isClosed: false });
    const input = el.querySelector<HTMLInputElement>('[data-test="docs-reminder-input"]')!;
    input.value = 'README выкладки';
    input.dispatchEvent(new Event('input'));
    await flush();

    el.querySelector<HTMLButtonElement>('[data-test="docs-reminder-add-btn"]')?.click();
    await flush();

    expect(mocks.save).toHaveBeenCalledWith(101, [
      { wikiPageId: 40, title: 'Руководство по API', updated: false },
      { wikiPageId: null, title: 'README выкладки', updated: false },
    ]);
    expect(el.querySelector('[data-test="docs-pending-count"]')?.textContent).toContain('Осталось: 2');
  });
});
