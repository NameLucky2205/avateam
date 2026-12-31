// @vitest-environment happy-dom
// Тесты компонента пост-релизной публикации «Что нового» и актуализации БЗ (GitLab #419).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { ReleasePublicationView } from '../api/dev-publications';
import { setLocale, t } from '@/i18n';
import { chooseOption } from './dev-select.test-helper';
import DevReleasePublicationBox from './DevReleasePublicationBox.vue';

const mocks = vi.hoisted(() => ({
  getReleasePublication: vi.fn(),
  saveReleaseDraft: vi.fn(),
  generateReleasePublication: vi.fn(),
  publishReleasePublication: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    devPublications: {
      getReleasePublication: mocks.getReleasePublication,
      saveReleaseDraft: mocks.saveReleaseDraft,
      generateReleasePublication: mocks.generateReleasePublication,
      publishReleasePublication: mocks.publishReleasePublication,
    },
  },
}));

vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

let host: HTMLDivElement;
let app: App | null = null;

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

function makeView(over: Partial<ReleasePublicationView> = {}): ReleasePublicationView {
  return {
    releaseId: 300,
    boardId: 30,
    releaseName: 'Весенний релиз',
    version: '3.0',
    status: 'draft',
    publication: {
      id: 1,
      releaseId: 300,
      draftTitle: 'Team ERP: Весенний релиз (3.0)',
      draftBody: 'Новое:\n• ERP-501 Поставки заказчикам',
      publishedAt: null,
      publishedBy: null,
      publishedByName: null,
      changelogEntryId: null,
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-15T10:00:00.000Z',
    },
    kbImpacts: [
      {
        wikiPageId: 88,
        title: 'Инструкция по поставкам',
        space: 'helpdesk',
        ownerId: 7,
        ownerName: 'Ирина',
        tasks: [{ id: 501, key: 'ERP-501', title: 'Поставки заказчикам' }],
        updateTask: { id: 901, key: 'ERP-901', title: 'Обновить статью БЗ «Инструкция по поставкам»', statusName: 'В работе', closed: false },
        status: 'pending',
      },
      {
        wikiPageId: 89,
        title: 'Релизный процесс',
        space: 'wiki',
        ownerId: 5,
        ownerName: 'Антон',
        tasks: [{ id: 501, key: 'ERP-501', title: 'Поставки заказчикам' }],
        updateTask: { id: 902, key: 'ERP-902', title: 'Обновить статью БЗ «Релизный процесс»', statusName: 'Готово', closed: true },
        status: 'done',
      },
    ],
    kbStats: { total: 2, done: 1, pending: 1, unscheduled: 0 },
    canManage: true,
    ...over,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(async () => {
  app?.unmount();
  app = null;
  host.remove();
  document.body.innerHTML = '';
  await setLocale('ru', { persistRemote: false });
});

describe('DevReleasePublicationBox (#419)', () => {
  it('отображает черновик, чек-лист статей БЗ, позволяет сохранить и опубликовать (0 native select)', async () => {
    mocks.getReleasePublication.mockResolvedValue(makeView());
    mocks.saveReleaseDraft.mockResolvedValue(makeView());
    mocks.publishReleasePublication.mockResolvedValue(makeView({
      status: 'published',
      publication: {
        id: 1,
        releaseId: 300,
        draftTitle: 'Team ERP: Весенний релиз (3.0)',
        draftBody: 'Новое:\n• ERP-501 Поставки заказчикам',
        publishedAt: '2026-12-15T12:00:00.000Z',
        publishedBy: 5,
        publishedByName: 'Антон',
        changelogEntryId: 77,
        createdAt: '2026-12-15T10:00:00.000Z',
        updatedAt: '2026-12-15T12:00:00.000Z',
      },
    }));

    const opened: number[] = [];
    app = createApp({
      render: () => h(DevReleasePublicationBox, {
        boardId: 30,
        canEdit: true,
        onOpenRecord: (id: number) => opened.push(id),
      }),
    });
    app.mount(host);
    await flush();

    // Ноль нативных <select>
    expect(document.querySelectorAll('select')).toHaveLength(0);

    expect(host.querySelector('[data-test="release-pub-status"]')?.textContent).toContain('Черновик');
    expect(host.querySelector('[data-test="release-pub-kb-badge"]')?.textContent).toContain('БЗ: 1/2');
    expect(host.querySelector('[data-test="release-kb-item-88"]')?.textContent).toContain('Инструкция по поставкам');
    expect(host.querySelector('[data-test="release-kb-item-89"]')?.textContent).toContain('Обновлено');

    // Клик по задаче обновления статьи БЗ
    host.querySelector<HTMLButtonElement>('[data-test="release-kb-task-901"]')!.click();
    expect(opened).toEqual([901]);

    // Сохранение черновика
    host.querySelector<HTMLButtonElement>('[data-test="release-pub-save-btn"]')!.click();
    await flush();
    expect(mocks.saveReleaseDraft).toHaveBeenCalledWith(30, {
      draftTitle: 'Team ERP: Весенний релиз (3.0)',
      draftBody: 'Новое:\n• ERP-501 Поставки заказчикам',
    });

    // Публикация в «Что нового»
    host.querySelector<HTMLButtonElement>('[data-test="release-pub-publish-btn"]')!.click();
    await flush();
    expect(mocks.publishReleasePublication).toHaveBeenCalledWith(30, {
      draftTitle: 'Team ERP: Весенний релиз (3.0)',
      draftBody: 'Новое:\n• ERP-501 Поставки заказчикам',
      section: 'Разработка',
      kind: 'new',
    });
    expect(host.querySelector('[data-test="release-pub-status"]')?.textContent).toContain('Опубликовано');
    expect(host.querySelector('[data-test="release-pub-published-preview"]')?.textContent).toContain('Поставки заказчикам');
  });

  it('позволяет сгенерировать черновик и задачи БЗ, если публикация ещё не сформирована', async () => {
    mocks.getReleasePublication.mockResolvedValue(makeView({
      status: 'none',
      publication: null,
      kbImpacts: [],
      kbStats: { total: 0, done: 0, pending: 0, unscheduled: 0 },
    }));
    mocks.generateReleasePublication.mockResolvedValue(makeView());

    app = createApp({
      render: () => h(DevReleasePublicationBox, { boardId: 30, canEdit: true }),
    });
    app.mount(host);
    await flush();

    expect(host.querySelector('[data-test="release-pub-empty"]')).not.toBeNull();
    host.querySelector<HTMLButtonElement>('[data-test="release-pub-generate-btn"]')!.click();
    await flush();
    expect(mocks.generateReleasePublication).toHaveBeenCalledWith(30);
    expect(host.querySelector('[data-test="release-pub-status"]')?.textContent).toContain('Черновик');
  });

  it('#750: в английской локали отображает переведённые подписи разделов, но отправляет канонический русский section', async () => {
    await setLocale('en', { persistRemote: false });
    mocks.getReleasePublication.mockResolvedValue(makeView());
    mocks.publishReleasePublication.mockResolvedValue(makeView({
      status: 'published',
      publication: {
        ...makeView().publication!,
        publishedAt: '2026-12-15T12:00:00.000Z',
        publishedBy: 5,
        publishedByName: 'Антон',
        changelogEntryId: 78,
      },
    }));

    app = createApp({
      render: () => h(DevReleasePublicationBox, { boardId: 30, canEdit: true }),
    });
    app.mount(host);
    await flush();

    // Подпись в селекте переведена на английский (Development), но значение для API — каноническое «Разработка».
    const sectionTrigger = host.querySelector('[data-test="release-pub-section-select"]');
    expect(sectionTrigger?.textContent).toContain('Development');

    host.querySelector<HTMLButtonElement>('[data-test="release-pub-publish-btn"]')!.click();
    await flush();
    expect(mocks.publishReleasePublication).toHaveBeenCalledWith(30, {
      draftTitle: 'Team ERP: Весенний релиз (3.0)',
      draftBody: 'Новое:\n• ERP-501 Поставки заказчикам',
      section: 'Разработка',
      kind: 'new',
    });

    // Выбор другого переведённого раздела отправляет его каноническое русское название.
    mocks.getReleasePublication.mockResolvedValue(makeView());
    mocks.publishReleasePublication.mockClear();
    app.unmount();
    app = createApp({
      render: () => h(DevReleasePublicationBox, { boardId: 30, canEdit: true }),
    });
    app.mount(host);
    await flush();

    const tasksEnLabel = t('Задачи и проекты');
    expect(tasksEnLabel).not.toBe('Задачи и проекты');
    await chooseOption('release-pub-section-select', tasksEnLabel);
    await flush();

    host.querySelector<HTMLButtonElement>('[data-test="release-pub-publish-btn"]')!.click();
    await flush();
    expect(mocks.publishReleasePublication).toHaveBeenCalledWith(30, {
      draftTitle: 'Team ERP: Весенний релиз (3.0)',
      draftBody: 'Новое:\n• ERP-501 Поставки заказчикам',
      section: 'Задачи и проекты',
      kind: 'new',
    });
  });
});
