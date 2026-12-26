// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

const mocks = vi.hoisted(() => ({
  listProject: vi.fn(),
  getFile: vi.fn(),
  createMount: vi.fn(),
  syncMount: vi.fn(),
  deleteMount: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    devRepoDocs: {
      listProject: mocks.listProject,
      getFile: mocks.getFile,
      createMount: mocks.createMount,
      syncMount: mocks.syncMount,
      deleteMount: mocks.deleteMount,
    },
  },
}));
vi.mock('@/components/ui/sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));
vi.mock('@/components/ui/dialog', () => {
  const pass = { template: '<div><slot /></div>' };
  return {
    Dialog: { props: ['open'], emits: ['update:open'], template: '<div v-if="open"><slot /></div>' },
    DialogContent: pass,
    DialogDescription: pass,
    DialogFooter: pass,
    DialogHeader: pass,
    DialogTitle: pass,
  };
});

import DevRepoDocsBrowser from './DevRepoDocsBrowser.vue';
import { renderRepoMarkdown } from './repo-docs-markdown';

let app: App | undefined;
let host: HTMLDivElement | undefined;

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

async function mountBrowser(projectId = 62459): Promise<HTMLDivElement> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ setup: () => () => h(DevRepoDocsBrowser, { projectId, projectName: 'TeamERP' }) });
  app.mount(host);
  await flush();
  return host;
}

describe('DevRepoDocsBrowser (#435)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    app?.unmount();
    app = undefined;
    host?.remove();
    host = undefined;
  });

  it('renderRepoMarkdown очищает XSS-скрипты и javascript:-ссылки', () => {
    const html = renderRepoMarkdown('# Заголовок\n\n## Раздел\n<script>alert(1)</script>\n[плохая](javascript:alert(2))\n[GitLab](https://git.example.com/a/b)');
    expect(html).toContain('Заголовок');
    expect(html).toContain('<h2');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('https://git.example.com/a/b');
  });

  it('показывает дерево только для чтения, бейдж источника, ссылку GitLab и кнопку «Синхронизировать» для админа', async () => {
    mocks.listProject.mockResolvedValue({
      projectId: 62459,
      canManage: true,
      mounts: [
        {
          id: 10,
          projectId: 62459,
          repoUrl: 'https://git.example.com/avateam/avateam',
          branch: 'main',
          docsPath: 'docs',
          lastSyncedSha: 'abcdef1234567890',
          lastSyncedAt: '2026-12-15T10:00:00.000Z',
          createdBy: 1,
          createdAt: '2026-12-15T09:00:00.000Z',
          fileCount: 1,
          files: [
            {
              id: 5,
              mountId: 10,
              filePath: 'docs/arch.md',
              title: 'Архитектура',
              blobUrl: 'https://git.example.com/avateam/avateam/-/blob/main/docs/arch.md',
              commitSha: 'abcdef1234567890',
              updatedAt: '2026-12-15T10:00:00.000Z',
            },
          ],
          tree: [
            {
              kind: 'file',
              name: 'arch.md',
              path: 'docs/arch.md',
              fileId: 5,
              title: 'Архитектура',
              blobUrl: 'https://git.example.com/avateam/avateam/-/blob/main/docs/arch.md',
            },
          ],
        },
      ],
    });
    mocks.getFile.mockResolvedValue({
      id: 5,
      mountId: 10,
      projectId: 62459,
      filePath: 'docs/arch.md',
      title: 'Архитектура',
      contentMd: '# Архитектура\nМодульная структура ERP.',
      blobUrl: 'https://git.example.com/avateam/avateam/-/blob/main/docs/arch.md',
      commitSha: 'abcdef1234567890',
      updatedAt: '2026-12-15T10:00:00.000Z',
      repoUrl: 'https://git.example.com/avateam/avateam',
      branch: 'main',
      docsPath: 'docs',
      readOnly: true,
    });
    mocks.syncMount.mockResolvedValue({
      mountId: 10,
      syncedCount: 1,
      removedCount: 0,
      lastSyncedSha: 'abcdef1234567890',
      lastSyncedAt: '2026-12-15T10:05:00.000Z',
    });

    const el = await mountBrowser(62459);
    expect(el.querySelector('[data-test="repo-docs-readonly-badge"]')?.textContent)
      .toContain('Только чтение · Источник: репозиторий');
    expect(el.querySelector('[data-test="repo-docs-source-link"]')?.getAttribute('href'))
      .toBe('https://git.example.com/avateam/avateam/-/blob/main/docs/arch.md');
    expect(el.querySelector('[data-test="repo-docs-markdown"]')?.textContent)
      .toContain('Модульная структура ERP.');

    el.querySelector<HTMLButtonElement>('[data-test="repo-docs-sync-btn"]')?.click();
    await flush();
    expect(mocks.syncMount).toHaveBeenCalledWith(10);
  });

  it('скрывает кнопки управления и синхронизации для обычного читателя (canManage: false)', async () => {
    mocks.listProject.mockResolvedValue({
      projectId: 62459,
      canManage: false,
      mounts: [],
    });

    const el = await mountBrowser(62459);
    expect(el.querySelector('[data-test="repo-docs-sync-btn"]')).toBeNull();
    expect(el.querySelector('[data-test="repo-docs-mount-btn"]')).toBeNull();
    expect(el.querySelector('[data-test="repo-docs-empty"]')).not.toBeNull();
  });
});
