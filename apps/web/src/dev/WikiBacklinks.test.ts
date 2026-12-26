// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { WikiBacklink } from '../api/kb';

const mocks = vi.hoisted(() => ({
  pageBacklinks: vi.fn(),
}));

vi.mock('../api/kb', () => ({
  kbApi: {
    pageBacklinks: mocks.pageBacklinks,
  },
}));

import WikiBacklinks from './WikiBacklinks.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

function mountBacklinks(pageId: number, onOpen: (id: number, space: string) => void, space: 'wiki' | 'helpdesk' = 'wiki'): void {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(WikiBacklinks, { pageId, space, onOpen }),
  });
  app.mount(host);
}

beforeEach(() => {
  mocks.pageBacklinks.mockReset();
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
});

describe('WikiBacklinks.vue (GitLab #306)', () => {
  it('показывает входящие ссылки и открывает выбранную страницу по клику', async () => {
    const items: WikiBacklink[] = [
      {
        pageId: 12,
        title: 'Онбординг разработчика',
        kind: 'page',
        space: 'wiki',
        linkKind: 'wiki_link',
        updatedAt: '2026-12-10T10:00:00.000Z',
      },
      {
        pageId: 44,
        title: 'Скрипт поддержки',
        kind: 'page',
        space: 'helpdesk',
        linkKind: 'wiki_link',
        updatedAt: '2026-12-10T09:00:00.000Z',
      },
    ];
    mocks.pageBacklinks.mockResolvedValue(items);
    const onOpen = vi.fn();

    mountBacklinks(3, onOpen, 'wiki');
    await flush();

    expect(mocks.pageBacklinks).toHaveBeenCalledWith(3);
    const section = host!.querySelector('[data-test="wiki-backlinks"]');
    expect(section).not.toBeNull();
    expect(section!.textContent).toContain('Ссылаются на эту страницу');
    expect(section!.textContent).toContain('Онбординг разработчика');
    expect(section!.textContent).toContain('Поддержка');

    host!.querySelector<HTMLButtonElement>('[data-backlink-id="12"]')!.click();
    expect(onOpen).toHaveBeenCalledWith(12, 'wiki');

    host!.querySelector<HTMLButtonElement>('[data-backlink-id="44"]')!.click();
    expect(onOpen).toHaveBeenCalledWith(44, 'helpdesk');
  });

  it('скрывает блок, если входящих ссылок нет', async () => {
    mocks.pageBacklinks.mockResolvedValue([]);
    mountBacklinks(5, vi.fn());
    await flush();

    expect(host!.querySelector('[data-test="wiki-backlinks"]')).toBeNull();
  });

  it('показывает ошибку и позволяет повторить загрузку', async () => {
    mocks.pageBacklinks.mockRejectedValueOnce(new Error('Сеть недоступна'));
    mocks.pageBacklinks.mockResolvedValueOnce([
      {
        pageId: 20,
        title: 'Статья-источник',
        kind: 'page',
        space: 'wiki',
        linkKind: 'wiki_link',
        updatedAt: '2026-12-10T10:00:00.000Z',
      },
    ]);

    mountBacklinks(7, vi.fn());
    await flush();

    expect(host!.querySelector('[role="alert"]')?.textContent).toContain('Сеть недоступна');
    const retryBtn = [...host!.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Повторить')!;
    retryBtn.click();
    await flush();

    expect(host!.querySelector('[data-backlink-id="20"]')?.textContent).toContain('Статья-источник');
  });
});
