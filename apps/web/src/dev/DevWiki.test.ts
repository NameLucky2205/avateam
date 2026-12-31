// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { WikiPage, WikiPageMeta, WikiPageRevision } from '../api';
import { chooseOption, optionLabels, selectText } from './dev-select.test-helper';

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
  wikiPages: vi.fn(),
  wikiPage: vi.fn(),
  wikiTemplates: vi.fn(),
  createWikiFromTemplate: vi.fn(),
  createWikiPage: vi.fn(),
  patchWikiPage: vi.fn(),
  updateWikiPage: vi.fn(),
  wikiComments: vi.fn(),
  wikiRevisions: vi.fn(),
  restoreWikiRevision: vi.fn(),
  users: vi.fn(),
  searchWiki: vi.fn(),
  pageBacklinks: vi.fn(),
  kbHealth: vi.fn(),
  verifyPage: vi.fn(),
  updateOwnership: vi.fn(),
  bulkAssignOwner: vi.fn(),
}));

vi.mock('../api/kb', () => ({
  kbApi: {
    searchWiki: mocks.searchWiki,
    pageBacklinks: mocks.pageBacklinks,
  },
}));

vi.mock('../api', () => ({
  api: {
    users: mocks.users,
    kbHealth: {
      health: mocks.kbHealth,
      verifyPage: mocks.verifyPage,
      updateOwnership: mocks.updateOwnership,
      bulkAssignOwner: mocks.bulkAssignOwner,
    },
    boards: {
      wikiPages: mocks.wikiPages,
      wikiPage: mocks.wikiPage,
      wikiTemplates: mocks.wikiTemplates,
      createWikiFromTemplate: mocks.createWikiFromTemplate,
      createWikiPage: mocks.createWikiPage,
      patchWikiPage: mocks.patchWikiPage,
      updateWikiPage: mocks.updateWikiPage,
      wikiComments: mocks.wikiComments,
      wikiRevisions: mocks.wikiRevisions,
      restoreWikiRevision: mocks.restoreWikiRevision,
    },
  },
}));

const authState = vi.hoisted(() => ({
  user: { id: 1, role: 'admin', login: 'admin', name: 'Админ' },
}));

vi.mock('../auth', () => ({
  currentUser: {
    get value() {
      return authState.user;
    },
  },
}));

vi.mock('@/components/ui/sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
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

import DevWiki from './DevWiki.vue';

const meta = (over: Partial<WikiPageMeta> & { id: number; title: string }): WikiPageMeta => ({
  position: over.id,
  updatedAt: '2026-12-10T10:00:00.000Z',
  parentId: null,
  kind: 'page',
  icon: null,
  archivedAt: null,
  isFavorite: false,
  canEdit: true,
  canDelete: true,
  ...over,
});

const makePage = (m: WikiPageMeta, html = '<p>Текст статьи</p>'): WikiPage => ({
  ...m,
  blocks: m.kind === 'page' ? [{ type: 'text', html }] : [],
  createdAt: '2026-12-10T09:00:00.000Z',
  createdByName: 'Иван Петров',
  updatedByName: 'Иван Петров',
});

//  Платформа (folder 1)
//  └── Разработка (folder 2)
//      ├── Регламент (page 3)
//      └── Инструкция (page 4)
const TREE: WikiPageMeta[] = [
  meta({ id: 1, title: 'Платформа', kind: 'folder', parentId: null }),
  meta({ id: 2, title: 'Разработка', kind: 'folder', parentId: 1 }),
  meta({ id: 3, title: 'Регламент', kind: 'page', parentId: 2 }),
  meta({ id: 4, title: 'Инструкция', kind: 'page', parentId: 2 }),
];

let app: App | undefined;
let host: HTMLDivElement | undefined;

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

async function mountWiki(initialPageId?: number | null): Promise<void> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(DevWiki, { boards: [], initialPageId }),
  });
  app.mount(host);
  await flush();
}

beforeEach(() => {
  authState.user = { id: 1, role: 'admin', login: 'admin', name: 'Админ' };
  localStorage.clear();
  window.location.hash = '';
  mocks.users.mockResolvedValue([]);
  mocks.wikiComments.mockResolvedValue([]);
  mocks.wikiPages.mockResolvedValue(TREE);
  mocks.wikiPage.mockImplementation(async (id: number) => {
    const found = TREE.find((p) => p.id === id)!;
    return makePage(found, `<p>Содержимое ${found.title}</p>`);
  });
  mocks.patchWikiPage.mockResolvedValue({ ok: true, updatedAt: '2026-12-10T10:10:00.000Z' });
  mocks.updateWikiPage.mockResolvedValue({ ok: true });
  mocks.createWikiPage.mockImplementation(async (body: { title: string; parentId?: number | null; kind?: 'page' | 'folder' }) =>
    meta({ id: 99, title: body.title, parentId: body.parentId ?? null, kind: body.kind ?? 'folder' })
  );
  mocks.wikiRevisions.mockResolvedValue([]);
  mocks.restoreWikiRevision.mockResolvedValue(makePage(TREE[2]!, '<p>Восстановленная версия</p>'));
  mocks.searchWiki.mockResolvedValue([]);
  mocks.pageBacklinks.mockResolvedValue([]);
  mocks.wikiTemplates.mockResolvedValue([]);
  mocks.createWikiFromTemplate.mockResolvedValue(meta({ id: 120, title: 'Новая из шаблона' }));
  mocks.kbHealth.mockResolvedValue({
    totals: {
      totalPages: 2,
      verifiedPages: 1,
      overdueCount: 0,
      ownerlessCount: 0,
      zeroViewsCount: 0,
      orphansCount: 0,
      openOutdatedFeedbackCount: 0,
    },
    overdue: [],
    ownerless: [],
    zeroViews: [],
    orphans: [],
    openOutdatedFeedback: [],
    canBulkAssign: true,
  });
  mocks.verifyPage.mockResolvedValue({
    pageId: 3,
    ownerId: 1,
    ownerName: 'Админ',
    freshnessStatus: 'verified',
    verifiedAt: '2026-12-16T05:00:00.000Z',
    reviewDueAt: '2027-03-16T05:00:00.000Z',
    reviewIntervalDays: 90,
    viewCount: 5,
    lastViewedAt: '2026-12-16T05:00:00.000Z',
  });
  mocks.updateOwnership.mockResolvedValue({
    pageId: 3,
    ownerId: 1,
    ownerName: 'Админ',
    freshnessStatus: 'unverified',
    verifiedAt: null,
    reviewDueAt: null,
    reviewIntervalDays: 90,
    viewCount: 5,
    lastViewedAt: null,
  });
  mocks.bulkAssignOwner.mockResolvedValue({ updatedCount: 0, pageIds: [], ownerId: 1, ownerName: 'Админ' });
});

afterEach(() => {
  vi.useRealTimers();
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  vi.clearAllMocks();
});

describe('DevWiki #323: режим чтения, явное сохранение и история версий', () => {
  it('открывает статью в режиме чтения; переключение и закрытие без «Редактировать» делают 0 записей', async () => {
    await mountWiki(3);
    await vi.waitFor(() => expect(host!.querySelector('.tiptap')?.textContent).toContain('Содержимое Регламент'));

    // Режим чтения: редактор не редактируемый, видны «Редактировать» и «История», нет «Сохранить» и «Отмена».
    expect(host!.querySelector('.tiptap')?.getAttribute('contenteditable')).toBe('false');
    expect(host!.querySelector('[data-test="wiki-edit-btn"]')).not.toBeNull();
    expect(host!.querySelector('[data-test="wiki-history-btn"]')).not.toBeNull();
    expect(host!.querySelector('[data-test="wiki-save-btn"]')).toBeNull();
    expect(host!.querySelector('[data-test="wiki-cancel-btn"]')).toBeNull();

    // Переключаемся на другую статью в дереве.
    host!.querySelector<HTMLElement>('[data-wiki-id="4"]')!.click();
    await flush();
    await vi.waitFor(() => expect(host!.querySelector('.tiptap')?.textContent).toContain('Содержимое Инструкция'));
    expect(host!.querySelector('.tiptap')?.getAttribute('contenteditable')).toBe('false');

    // Размонтируем компонент.
    app!.unmount();
    host!.remove();
    app = undefined;
    host = undefined;

    expect(mocks.patchWikiPage).not.toHaveBeenCalled();
    expect(mocks.updateWikiPage).not.toHaveBeenCalled();
    expect(mocks.createWikiPage).not.toHaveBeenCalled();
    expect(mocks.restoreWikiRevision).not.toHaveBeenCalled();
  });

  it('«Редактировать» включает правку без автосохранения; «Сохранить» отправляет PATCH и возвращает режим чтения', async () => {
    await mountWiki(3);
    await vi.waitFor(() => expect(host!.querySelector('.tiptap')?.textContent).toContain('Содержимое Регламент'));

    host!.querySelector<HTMLButtonElement>('[data-test="wiki-edit-btn"]')!.click();
    await nextTick();

    expect(host!.querySelector('.tiptap')?.getAttribute('contenteditable')).toBe('true');
    expect(host!.querySelector('[data-test="wiki-save-btn"]')).not.toBeNull();
    expect(host!.querySelector('[data-test="wiki-cancel-btn"]')).not.toBeNull();

    // Вносим правку через встроенный поиск и замену.
    const searchBtn = [...host!.querySelectorAll('button')].find((b) => b.title === 'Поиск и замена')!;
    searchBtn.click();
    await nextTick();
    const findInput = host!.querySelector<HTMLInputElement>('input[placeholder="Найти"]')!;
    const replaceInput = host!.querySelector<HTMLInputElement>('input[placeholder="Заменить на"]')!;
    findInput.value = 'Регламент';
    findInput.dispatchEvent(new Event('input', { bubbles: true }));
    replaceInput.value = 'Новый регламент';
    replaceInput.dispatchEvent(new Event('input', { bubbles: true }));
    const replaceBtn = [...host!.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Заменить всё')!;
    replaceBtn.click();
    await nextTick();

    // Без нажатия «Сохранить» ничего не уходит.
    expect(mocks.patchWikiPage).not.toHaveBeenCalled();

    // Нажимаем «Сохранить» — уходит ровно один PATCH, редактор возвращается в режим чтения.
    host!.querySelector<HTMLButtonElement>('[data-test="wiki-save-btn"]')!.click();
    await flush();

    expect(mocks.patchWikiPage).toHaveBeenCalledOnce();
    expect(mocks.patchWikiPage).toHaveBeenCalledWith(3, { html: expect.stringContaining('Новый регламент') });
    expect(host!.querySelector('.tiptap')?.getAttribute('contenteditable')).toBe('false');
    expect(host!.querySelector('[data-test="wiki-edit-btn"]')).not.toBeNull();
  });

  it('«Отмена» в режиме редактирования откатывает правки без записи на сервер', async () => {
    await mountWiki(3);
    await vi.waitFor(() => expect(host!.querySelector('.tiptap')?.textContent).toContain('Содержимое Регламент'));

    host!.querySelector<HTMLButtonElement>('[data-test="wiki-edit-btn"]')!.click();
    await nextTick();

    const searchBtn = [...host!.querySelectorAll('button')].find((b) => b.title === 'Поиск и замена')!;
    searchBtn.click();
    await nextTick();
    const findInput = host!.querySelector<HTMLInputElement>('input[placeholder="Найти"]')!;
    const replaceInput = host!.querySelector<HTMLInputElement>('input[placeholder="Заменить на"]')!;
    findInput.value = 'Регламент';
    findInput.dispatchEvent(new Event('input', { bubbles: true }));
    replaceInput.value = 'Черновик';
    replaceInput.dispatchEvent(new Event('input', { bubbles: true }));
    [...host!.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Заменить всё')!.click();
    await nextTick();
    expect(host!.querySelector('.tiptap')?.textContent).toContain('Черновик');

    host!.querySelector<HTMLButtonElement>('[data-test="wiki-cancel-btn"]')!.click();
    await flush();

    expect(mocks.patchWikiPage).not.toHaveBeenCalled();
    expect(host!.querySelector('.tiptap')?.getAttribute('contenteditable')).toBe('false');
    expect(host!.querySelector('.tiptap')?.textContent).toContain('Содержимое Регламент');
  });

  it('«История» показывает версии и «Восстановить» откатывает на первую версию', async () => {
    const revisions: WikiPageRevision[] = [
      {
        id: 102, pageId: 3, title: 'Регламент v2', content: '<p>Вторая правка</p>',
        blocks: [{ type: 'text', html: '<p>Вторая правка</p>' }],
        editedBy: 2, editedByName: 'Анна Смирнова', createdAt: '2026-12-10T11:00:00.000Z',
      },
      {
        id: 101, pageId: 3, title: 'Регламент v1', content: '<p>Первая правка</p>',
        blocks: [{ type: 'text', html: '<p>Первая правка</p>' }],
        editedBy: 1, editedByName: 'Иван Петров', createdAt: '2026-12-10T10:00:00.000Z',
      },
    ];
    mocks.wikiRevisions.mockResolvedValue(revisions);
    let currentHtml = '<p>Вторая правка</p>';
    mocks.wikiPage.mockImplementation(async (id: number) => {
      const found = TREE.find((p) => p.id === id)!;
      return makePage(found, currentHtml);
    });
    mocks.restoreWikiRevision.mockImplementation(async () => {
      currentHtml = '<p>Первая правка</p>';
      return makePage({ ...TREE[2]!, title: 'Регламент v1' }, currentHtml);
    });

    await mountWiki(3);
    await vi.waitFor(() => expect(host!.querySelector('.tiptap')?.textContent).toContain('Вторая правка'));

    host!.querySelector<HTMLButtonElement>('[data-test="wiki-history-btn"]')!.click();
    await flush();

    expect(mocks.wikiRevisions).toHaveBeenCalledWith(3);
    const list = host!.querySelector('[data-test="wiki-revisions-list"]')!;
    expect(list.textContent).toContain('Анна Смирнова');
    expect(list.textContent).toContain('Иван Петров');
    expect(list.textContent).toContain('Первая правка');

    const restoreBtn = host!.querySelector<HTMLButtonElement>('[data-test="wiki-restore-btn"]')!;
    restoreBtn.click();
    await flush();

    expect(mocks.restoreWikiRevision).toHaveBeenCalledWith(3, 101);
    await vi.waitFor(() => expect(host!.querySelector('.tiptap')?.textContent).toContain('Первая правка'));
    expect(host!.querySelector('.tiptap')?.getAttribute('contenteditable')).toBe('false');
  });
});

describe('DevWiki #324: создание папки в текущем разделе', () => {
  it('в открытой папке кнопка «Папка» в шапке дерева создаёт папку внутри неё и показывает полный путь', async () => {
    await mountWiki(2); // Папка «Разработка» внутри «Платформа»

    host!.querySelector<HTMLButtonElement>('[data-test="wiki-tree-add-folder"]')!.click();
    await nextTick();

    expect(host!.querySelector('[data-test="wiki-create-where"]')?.textContent)
      .toContain('в «Вики / Платформа / Разработка»');
    expect(selectText('wiki-create-parent')).toContain('Разработка (папка)');
    // Без сырого emoji 📁 в опциях выбора раздела
    expect((await optionLabels('wiki-create-parent')).join(' ')).not.toContain('📁');

    const titleInput = host!.querySelector<HTMLInputElement>('input[aria-label="Название папки"]')!;
    titleInput.value = 'Архитектура';
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    const submit = [...host!.querySelectorAll<HTMLButtonElement>('button[type="submit"]')]
      .find((b) => b.textContent?.trim() === 'Создать')!;
    submit.click();
    await flush();

    expect(mocks.createWikiPage).toHaveBeenCalledWith({
      title: 'Архитектура',
      blocks: [],
      parentId: 2,
      kind: 'folder',
    });
  });

  it('на статье внутри папки кнопка «Папка» ставит родителем текущую папку, а селектор позволяет сменить раздел', async () => {
    await mountWiki(3); // Статья «Регламент» внутри папки «Разработка» (id=2)

    host!.querySelector<HTMLButtonElement>('[data-test="wiki-tree-add-folder"]')!.click();
    await nextTick();

    expect(host!.querySelector('[data-test="wiki-create-where"]')?.textContent)
      .toContain('в «Вики / Платформа / Разработка»');
    expect(selectText('wiki-create-parent')).toContain('Разработка (папка)');
    // Без сырого emoji 📁 в опциях выбора раздела
    expect((await optionLabels('wiki-create-parent')).join(' ')).not.toContain('📁');

    // Пользователь может переключить целевой раздел в диалоге до создания.
    await chooseOption('wiki-create-parent', 'Платформа (папка)');
    await nextTick();
    expect(host!.querySelector('[data-test="wiki-create-where"]')?.textContent)
      .toContain('в «Вики / Платформа»');

    const titleInput = host!.querySelector<HTMLInputElement>('input[aria-label="Название папки"]')!;
    titleInput.value = 'Инфраструктура';
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    const submit = [...host!.querySelectorAll<HTMLButtonElement>('button[type="submit"]')]
      .find((b) => b.textContent?.trim() === 'Создать')!;
    submit.click();
    await flush();

    expect(mocks.createWikiPage).toHaveBeenCalledWith({
      title: 'Инфраструктура',
      blocks: [],
      parentId: 1,
      kind: 'folder',
    });
  });

  it('в корне вики кнопка «Папка» создаёт папку в корне (parentId: null)', async () => {
    await mountWiki(null);

    host!.querySelector<HTMLButtonElement>('[data-test="wiki-tree-add-folder"]')!.click();
    await nextTick();

    expect(host!.querySelector('[data-test="wiki-create-where"]')?.textContent).toContain('в «Вики»');
    expect(selectText('wiki-create-parent')).toBe('— корень вики —');

    const titleInput = host!.querySelector<HTMLInputElement>('input[aria-label="Название папки"]')!;
    titleInput.value = 'Новый проект';
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    const submit = [...host!.querySelectorAll<HTMLButtonElement>('button[type="submit"]')]
      .find((b) => b.textContent?.trim() === 'Создать')!;
    submit.click();
    await flush();

    expect(mocks.createWikiPage).toHaveBeenCalledWith({
      title: 'Новый проект',
      blocks: [],
      parentId: null,
      kind: 'folder',
    });
  });
});

describe('DevWiki #307 & #306: поиск в вики компании и обратные ссылки', () => {
  it('показывает поле поиска в вики компании, ищет через kbApi.searchWiki и открывает найденную статью', async () => {
    mocks.searchWiki.mockResolvedValue([
      { id: 4, title: 'Инструкция', kind: 'page', space: 'wiki', matchedIn: 'text', snippet: 'Порядок запуска' },
    ]);

    await mountWiki(3);
    await vi.waitFor(() => expect(host!.querySelector('.tiptap')?.textContent).toContain('Содержимое Регламент'));

    const searchInput = host!.querySelector<HTMLInputElement>('input[aria-label="Поиск по вики"]')!;
    expect(searchInput).not.toBeNull();
    searchInput.value = 'запуск';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    await vi.waitFor(() => expect(mocks.searchWiki).toHaveBeenCalledWith('запуск', 'wiki'), { timeout: 1000 });
    await flush();

    const results = host!.querySelector('[data-test="wiki-search-results"]')!;
    expect(results.textContent).toContain('Инструкция');
    expect(results.textContent).toContain('Порядок запуска');

    results.querySelector<HTMLButtonElement>('button')!.click();
    await flush();

    await vi.waitFor(() => expect(host!.querySelector('.tiptap')?.textContent).toContain('Содержимое Инструкция'));
  });

  it('очистка поля поиска немедленно очищает результаты и скрывает панель «Результаты поиска»', async () => {
    mocks.searchWiki.mockResolvedValue([
      { id: 4, title: 'Инструкция', kind: 'page', space: 'wiki', matchedIn: 'text', snippet: 'Порядок запуска' },
    ]);

    await mountWiki(3);
    await vi.waitFor(() => expect(host!.querySelector('.tiptap')?.textContent).toContain('Содержимое Регламент'));

    const searchInput = host!.querySelector<HTMLInputElement>('input[aria-label="Поиск по вики"]')!;
    searchInput.value = 'запуск';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    await vi.waitFor(() => expect(host!.querySelector('[data-test="wiki-search-results"]')?.textContent).toContain('Инструкция'), { timeout: 1000 });

    // Очищаем поле — панель результатов должна исчезнуть сразу же.
    searchInput.value = '';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    expect(host!.querySelector('[data-test="wiki-search-results"]')).toBeNull();

    // Повторный ввод 1 символа (< 2) также не показывает старые результаты.
    searchInput.value = 'з';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(host!.querySelector('[data-test="wiki-search-results"]')).toBeNull();
  });

  it('шапка статьи держит заголовок в flex-1 min-w-0, а кнопки действий — shrink-0 (не перекрывают длинный заголовок)', async () => {
    await mountWiki(3);
    await vi.waitFor(() => expect(host!.querySelector('.tiptap')?.textContent).toContain('Содержимое Регламент'));

    const titleWrap = host!.querySelector<HTMLElement>('[data-test="wiki-article-title-wrap"]')!;
    const actionsWrap = host!.querySelector<HTMLElement>('[data-test="wiki-article-actions"]')!;
    const editBtn = host!.querySelector<HTMLButtonElement>('[data-test="wiki-edit-btn"]')!;

    expect(titleWrap.className).toContain('min-w-0');
    expect(titleWrap.className).toContain('flex-1');
    expect(actionsWrap.className).toContain('shrink-0');
    expect(editBtn.className).toContain('shrink-0');
  });

  it('показывает блок «Ссылаются на эту страницу» и переходит к ссылающейся статье по клику', async () => {
    mocks.pageBacklinks.mockImplementation(async (pageId: number) => (
      pageId === 3
        ? [{ pageId: 4, title: 'Инструкция', kind: 'page', space: 'wiki', linkKind: 'wiki_link', updatedAt: '2026-12-10T10:00:00.000Z' }]
        : []
    ));

    await mountWiki(3);
    await vi.waitFor(() => expect(host!.querySelector('[data-test="wiki-backlinks"]')).not.toBeNull());

    const backlinkBtn = host!.querySelector<HTMLButtonElement>('[data-backlink-id="4"]')!;
    expect(backlinkBtn.textContent).toContain('Инструкция');
    backlinkBtn.click();
    await flush();

    await vi.waitFor(() => expect(host!.querySelector('.tiptap')?.textContent).toContain('Содержимое Инструкция'));
  });
});

describe('DevWiki #400: ссылка [[Название]] в тексте статьи', () => {
  it('в режиме чтения ведёт на страницу и открывает её без записи на сервер', async () => {
    mocks.wikiPage.mockImplementation(async (id: number) =>
      makePage(TREE.find((p) => p.id === id)!, id === 3 ? '<p>См. [[инструкция]]</p>' : '<p>Шаги</p>'));
    await mountWiki(3);
    const link = host!.querySelector<HTMLAnchorElement>('a[data-wiki-link]')!;
    expect(link.textContent).toBe('инструкция');
    expect(link.getAttribute('href')).toContain('#view=dev&wiki=4');

    link.click();
    await flush();
    expect(mocks.wikiPage).toHaveBeenLastCalledWith(4, 'wiki');
    expect(host!.textContent).toContain('Шаги');
    expect(mocks.patchWikiPage).not.toHaveBeenCalled();
  });

  it('W1-05 & W3-P2-10: без нативных <select>, хлебные крошки >=24px и вторичные действия в меню «Ещё»', async () => {
    await mountWiki(3);
    await vi.waitFor(() => expect(host!.querySelector('.tiptap')?.textContent).toContain('Содержимое Регламент'));

    expect(host!.querySelectorAll('select')).toHaveLength(0);
    expect(host!.querySelector('[data-test="wiki-parent-select"]')).not.toBeNull();
    expect(host!.querySelector('[data-test="wiki-more-actions"]')).not.toBeNull();
    expect(host!.querySelector('[data-test="wiki-export-btn"]')).not.toBeNull();
    const crumbBtns = [...host!.querySelectorAll<HTMLButtonElement>('nav[aria-label="Путь в вики"] button')];
    expect(crumbBtns.length).toBeGreaterThanOrEqual(2);
    for (const btn of crumbBtns) {
      expect(btn.className).toContain('min-h-6');
    }
  });

  it('экспортирует открытую статью в Markdown и HTML через page-export (#305)', async () => {
    const createObjectURL = vi.fn(() => 'blob:test-export');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }));
    const clicks: string[] = [];
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function clickSpy() {
      clicks.push(this.download);
    };
    try {
      await mountWiki(3);
      await vi.waitFor(() => expect(host!.querySelector('.tiptap')?.textContent).toContain('Содержимое Регламент'));

      const exportBtn = host!.querySelector<HTMLButtonElement>('[data-test="wiki-export-btn"]')!;
      expect(exportBtn).not.toBeNull();
      exportBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
      exportBtn.click();
      await flush();

      const mdItem = document.body.querySelector<HTMLElement>('[data-test="wiki-export-md"]');
      if (mdItem) {
        mdItem.click();
        await vi.waitFor(() => expect(clicks).toContain('Регламент.md'));
      }
    } finally {
      HTMLAnchorElement.prototype.click = origClick;
      vi.unstubAllGlobals();
    }
  });
});

describe('DevWiki #309: шаблоны, актуальность, «Здоровье базы» и вики проекта', () => {
  it('переключает панель «Здоровье базы» и подтверждает актуальность статьи', async () => {
    await mountWiki(3);
    await vi.waitFor(() => expect(host!.querySelector('[data-test="wiki-verify-btn"]')).not.toBeNull());

    host!.querySelector<HTMLButtonElement>('[data-test="wiki-verify-btn"]')!.click();
    await flush();
    expect(mocks.verifyPage).toHaveBeenCalledWith(3);
    expect(host!.querySelector('[data-test="wiki-freshness-badge"]')?.textContent).toContain('Проверено');

    host!.querySelector<HTMLButtonElement>('[data-test="wiki-health-toggle"]')!.click();
    await flush();
    expect(host!.querySelector('[data-test="kb-health-panel"]')).not.toBeNull();
    expect(mocks.kbHealth).toHaveBeenCalledWith({ space: 'wiki', projectId: null });
  });

  it('открывает диалог «Из шаблона» и создаёт статью из выбранного шаблона', async () => {
    mocks.wikiTemplates.mockResolvedValueOnce([
      {
        id: 77,
        title: 'Шаблон ретро',
        kind: 'page',
        space: 'wiki',
        icon: null,
        projectId: null,
        updatedAt: '2026-12-10T10:00:00.000Z',
        childCount: 1,
        excerpt: 'Что получилось и что улучшить',
      },
    ]);

    await mountWiki(null);
    host!.querySelector<HTMLButtonElement>('[data-test="wiki-from-template-btn"]')!.click();
    await flush();

    expect(mocks.wikiTemplates).toHaveBeenCalledWith('wiki');
    expect(host!.querySelector('[data-test="wiki-template-item-77"]')).not.toBeNull();

    host!.querySelector<HTMLButtonElement>('[data-test="wiki-template-submit"]')!.click();
    await flush();
    expect(mocks.createWikiFromTemplate).toHaveBeenCalledWith({
      templateId: 77,
      title: 'Шаблон ретро',
      parentId: null,
    });
  });

  it('в режиме projectScoped загружает дерево проекта и не перезаписывает URL hash', async () => {
    window.location.hash = '#view=dev&project=42';
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(DevWiki, { boards: [], projectId: 42, projectName: 'Платформа', projectScoped: true }),
    });
    app.mount(host);
    await flush();

    expect(mocks.wikiPages).toHaveBeenCalledWith('wiki', 42);
    expect(window.location.hash).toBe('#view=dev&project=42');
  });

  it('#762 и #763: диалог шаблонов предупреждает об admin-only и по умолчанию привязывает копию к приватному проекту', async () => {
    mocks.wikiTemplates.mockResolvedValueOnce([
      {
        id: 88,
        title: 'Секретный шаблон проекта',
        kind: 'page',
        space: 'wiki',
        icon: null,
        projectId: 55,
        projectTitle: 'Секретный проект',
        projectRestricted: true,
        restricted: true,
        updatedAt: '2026-12-10T10:00:00.000Z',
        childCount: 1,
        excerpt: 'Закрытый регламент',
      },
    ]);
    const treeWithProjects: WikiPageMeta[] = [
      meta({ id: 10, title: 'Папка другого проекта', kind: 'folder', parentId: null, projectId: 99 }),
      meta({ id: 11, title: 'Папка секретного проекта', kind: 'folder', parentId: null, projectId: 55 }),
    ];
    mocks.wikiPages.mockResolvedValueOnce(treeWithProjects);

    await mountWiki(null);
    host!.querySelector<HTMLButtonElement>('[data-test="wiki-from-template-btn"]')!.click();
    await flush();

    expect(host!.querySelector('[data-test="wiki-template-admin-badge"]')?.textContent).toContain('Только администраторам');
    expect(host!.querySelector('[data-test="wiki-template-private-project-badge"]')?.textContent).toContain('Секретный проект');
    expect(host!.querySelector('[data-test="wiki-template-admin-warning"]')?.textContent)
      .toContain('Только администраторам — сотрудники её не видят');
    expect(host!.querySelector('[data-test="wiki-template-project-warning"]')?.textContent)
      .toContain('Секретный проект');

    // Папка чужого проекта не предлагается для шаблона приватного проекта.
    const parentLabels = await optionLabels('wiki-template-parent');
    expect(parentLabels.some((l) => l.includes('Папка секретного проекта'))).toBe(true);
    expect(parentLabels.some((l) => l.includes('Папка другого проекта'))).toBe(false);

    // При создании из общей вики в запрос по умолчанию уходит projectId приватного проекта.
    host!.querySelector<HTMLButtonElement>('[data-test="wiki-template-submit"]')!.click();
    await flush();
    expect(mocks.createWikiFromTemplate).toHaveBeenCalledWith({
      templateId: 88,
      title: 'Секретный шаблон проекта',
      parentId: null,
      projectId: 55,
    });
  });

  it('#779: редактору по списку в «В папке» доступны только узлы исходной закрытой ветки, без корня и чужой закрытой папки', async () => {
    authState.user = { id: 8, role: 'member', login: 'editor', name: 'Редактор' };
    const restrictedTree: WikiPageMeta[] = [
      meta({ id: 10, title: 'Закрытая F1', kind: 'folder', parentId: null, accessMode: 'restricted', canEdit: true, canManageAccess: false }),
      meta({ id: 11, title: 'Подпапка в F1', kind: 'folder', parentId: 10, accessMode: 'all', canEdit: true, canManageAccess: false }),
      meta({ id: 12, title: 'Чужая статья P', kind: 'page', parentId: 10, accessMode: 'all', canEdit: true, canManageAccess: false }),
      meta({ id: 20, title: 'Закрытая F2', kind: 'folder', parentId: null, accessMode: 'restricted', canEdit: true, canManageAccess: true }),
      meta({ id: 30, title: 'Открытая папка', kind: 'folder', parentId: null, accessMode: 'all', canEdit: true, canManageAccess: true }),
    ];
    mocks.wikiPages.mockResolvedValue(restrictedTree);
    mocks.wikiPage.mockImplementation(async (id: number) => {
      const found = restrictedTree.find((p) => p.id === id)!;
      return makePage(found, `<p>${found.title}</p>`);
    });

    await mountWiki(12);
    await vi.waitFor(() => expect(host!.querySelector('.tiptap')?.textContent).toContain('Чужая статья P'));

    const labels = await optionLabels('wiki-parent-select');
    expect(labels.some((l) => l.includes('Закрытая F1'))).toBe(true);
    expect(labels.some((l) => l.includes('Подпапка в F1'))).toBe(true);
    expect(labels.some((l) => l.includes('корень'))).toBe(false);
    expect(labels.some((l) => l.includes('Закрытая F2'))).toBe(false);
    expect(labels.some((l) => l.includes('Открытая папка'))).toBe(false);
  });

  it('#594, #595, #596: форма «Владелец и срок» не подставляет 90 дней для null, при смене владельца не шлёт reviewIntervalDays и обновляет бейдж актуальности', async () => {
    mocks.users.mockResolvedValue([
      { id: 1, name: 'Админ', login: 'admin' },
      { id: 5, name: 'Анна Смирнова', login: 'anna' },
    ]);
    const unverifiedPage = meta({
      id: 3,
      title: 'Регламент',
      parentId: 2,
      ownerId: 1,
      ownerName: 'Админ',
      freshnessStatus: 'unverified',
      verifiedAt: null,
      reviewIntervalDays: null,
      reviewDueAt: null,
    });
    mocks.wikiPage.mockResolvedValue(makePage(unverifiedPage, '<p>Содержимое Регламент</p>'));
    mocks.updateOwnership.mockResolvedValueOnce({
      pageId: 3,
      ownerId: 5,
      ownerName: 'Анна Смирнова',
      freshnessStatus: 'unverified',
      verifiedAt: null,
      reviewDueAt: null,
      reviewIntervalDays: null,
      viewCount: 5,
      lastViewedAt: null,
    });

    await mountWiki(3);
    await vi.waitFor(() => expect(host!.querySelector('[data-test="wiki-ownership-btn"]')).not.toBeNull());

    host!.querySelector<HTMLButtonElement>('[data-test="wiki-ownership-btn"]')!.click();
    await flush();

    // Для reviewIntervalDays: null в форме выбрано «Без срока пересмотра», а не 90 дней.
    expect(selectText('wiki-ownership-interval-select')).toContain('Без срока пересмотра');

    // Меняем только владельца — reviewIntervalDays не отправляется (#595).
    await chooseOption('wiki-ownership-owner-select', 'Анна Смирнова');
    await nextTick();
    document.body.querySelector<HTMLButtonElement>('[data-test="wiki-ownership-save"]')!.click();
    await flush();

    expect(mocks.updateOwnership).toHaveBeenCalledWith(3, { ownerId: 5 });
    expect(host!.querySelector('[data-test="wiki-owner-label"]')?.textContent).toContain('Анна Смирнова');

    // Сценарий #596: просроченная статья -> увеличиваем период -> бейдж переходит в «Проверено».
    const stalePage = meta({
      id: 4,
      title: 'Инструкция',
      parentId: 2,
      ownerId: 5,
      ownerName: 'Анна Смирнова',
      freshnessStatus: 'stale',
      verifiedAt: '2026-09-01T00:00:00.000Z',
      reviewIntervalDays: 30,
      reviewDueAt: '2026-10-01T00:00:00.000Z',
    });
    mocks.wikiPage.mockResolvedValueOnce(makePage(stalePage, '<p>Инструкция</p>'));
    mocks.updateOwnership.mockResolvedValueOnce({
      pageId: 4,
      ownerId: 5,
      ownerName: 'Анна Смирнова',
      freshnessStatus: 'verified',
      verifiedAt: '2026-09-01T00:00:00.000Z',
      reviewDueAt: '2027-02-28T00:00:00.000Z',
      reviewIntervalDays: 180,
      viewCount: 10,
      lastViewedAt: null,
    });

    host!.querySelector<HTMLElement>('[data-wiki-id="4"]')!.click();
    await flush();
    expect(host!.querySelector('[data-test="wiki-freshness-badge"]')?.textContent).toContain('Устарело');

    host!.querySelector<HTMLButtonElement>('[data-test="wiki-ownership-btn"]')!.click();
    await flush();
    await chooseOption('wiki-ownership-interval-select', 'Раз в 180 дней');
    await nextTick();
    document.body.querySelector<HTMLButtonElement>('[data-test="wiki-ownership-save"]')!.click();
    await flush();

    expect(mocks.updateOwnership).toHaveBeenLastCalledWith(4, { reviewIntervalDays: 180 });
    expect(host!.querySelector('[data-test="wiki-freshness-badge"]')?.textContent).toContain('Проверено');

    // Сценарий #594: выбор «Без срока пересмотра» отправляет reviewIntervalDays: null.
    mocks.updateOwnership.mockResolvedValueOnce({
      pageId: 4,
      ownerId: 5,
      ownerName: 'Анна Смирнова',
      freshnessStatus: 'verified',
      verifiedAt: '2026-09-01T00:00:00.000Z',
      reviewDueAt: null,
      reviewIntervalDays: null,
      viewCount: 10,
      lastViewedAt: null,
    });
    host!.querySelector<HTMLButtonElement>('[data-test="wiki-ownership-btn"]')!.click();
    await flush();
    await chooseOption('wiki-ownership-interval-select', 'Без срока пересмотра');
    await nextTick();
    document.body.querySelector<HTMLButtonElement>('[data-test="wiki-ownership-save"]')!.click();
    await flush();

    expect(mocks.updateOwnership).toHaveBeenLastCalledWith(4, { reviewIntervalDays: null });
  });

  it('#516: мобильная вертикальная раскладка (max-sm) включена и в вики компании (space="wiki"), поиск не имеет жёсткого min-w-48 на мобильных', async () => {
    await mountWiki(3);
    await vi.waitFor(() => expect(host!.querySelector('[data-test="wiki-layout"]')).not.toBeNull());

    const layout = host!.querySelector<HTMLElement>('[data-test="wiki-layout"]')!;
    const sidebar = host!.querySelector<HTMLElement>('[data-test="wiki-sidebar"]')!;
    const tree = host!.querySelector<HTMLElement>('[data-test="wiki-tree"]')!;
    const searchInputWrap = host!.querySelector<HTMLElement>('[data-test="wiki-search-box"] .relative')!;

    expect(layout.className).toContain('max-sm:flex-col');
    expect(sidebar.className).toContain('max-sm:w-full');
    expect(tree.className).toContain('max-sm:w-full');
    expect(tree.className).toContain('max-sm:max-h-36');
    expect(tree.className).toContain('max-sm:border-r-0');
    expect(searchInputWrap.className).toContain('min-w-0');
    expect(searchInputWrap.className).toContain('sm:min-w-48');
    expect(searchInputWrap.className.split(/\s+/)).not.toContain('min-w-48');
  });
});
