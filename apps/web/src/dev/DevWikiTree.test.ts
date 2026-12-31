// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import DevWikiTree from './DevWikiTree.vue';
import type { WikiPageMeta } from '../api';

// Сеть дереву не нужна: иконок-картинок в примере нет. Хранилище свёрнутых
// веток — в памяти: у Node своё localStorage без файла, и оно не работает.
vi.mock('../api', () => ({ api: {} }));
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

/**
 * Жучок №80 (задача №60673): «не могу поднять статью повыше — предлагает
 * закинуть в уже существующую». Строка дерева принимала узел только внутрь.
 * Проверяем, что кромки строки ставят узел между строк, середина — вкладывает,
 * а внизу словами написано, куда он упадёт.
 */
const meta = (over: Partial<WikiPageMeta> & { id: number; title: string }): WikiPageMeta => ({
  position: over.id, updatedAt: '2026-10-16T00:00:00Z', parentId: null, kind: 'page',
  icon: null, archivedAt: null, isFavorite: false, ...over,
});

//  Платформа (1)
//  └── Инциденты (3)
//  Доступы (5)
const PAGES: WikiPageMeta[] = [
  meta({ id: 1, title: 'Платформа' }),
  meta({ id: 3, title: 'Инциденты', parentId: 1 }),
  meta({ id: 5, title: 'Доступы' }),
];

let app: App | undefined;
let host: HTMLDivElement | undefined;
const onMove = vi.fn();

async function mount(): Promise<void> {
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(DevWikiTree, {
      pages: PAGES, selectedId: null, defaultParentId: null, loading: false, error: '', onMove,
    }),
  });
  app.mount(host);
  await nextTick();
}

function row(id: number): HTMLElement {
  return host!.querySelector<HTMLElement>(`[data-wiki-id="${id}"]`)!;
}

/** Строка высотой 28px с верхом на 100px — так зона считается от курсора. */
function fire(el: HTMLElement, type: string, clientY = 0): void {
  el.getBoundingClientRect = () => ({ top: 100, height: 28, bottom: 128, left: 0, right: 200, width: 200, x: 0, y: 100, toJSON: () => ({}) });
  el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientY }));
}

afterEach(() => {
  app?.unmount(); host?.remove(); app = undefined; host = undefined; onMove.mockReset();
});

describe('DevWikiTree: перетаскивание', () => {
  it('верхняя кромка строки — встать перед ней: подстатья поднимается наверх', async () => {
    await mount();
    fire(row(3), 'dragstart');
    await nextTick();
    fire(row(5), 'dragover', 102);
    await nextTick();

    expect(host!.textContent).toContain('на верхний уровень, перед «Доступы»');
    expect(row(5).querySelector('.bg-primary.h-0\\.5')).not.toBeNull();

    fire(row(5), 'drop', 102);
    expect(onMove).toHaveBeenCalledWith(3, { parentId: null, beforeId: 5 });
  });

  it('середина строки — вложить, строка подсвечивается целиком', async () => {
    await mount();
    fire(row(5), 'dragstart');
    await nextTick();
    fire(row(3), 'dragover', 114);
    await nextTick();

    expect(row(3).className).toContain('ring-1');
    expect(host!.textContent).toContain('в «Инциденты», в конец');

    fire(row(3), 'drop', 114);
    expect(onMove).toHaveBeenCalledWith(5, { parentId: 3, beforeId: null });
  });

  it('в своего потомка не бросить: объясняет почему и ничего не шлёт', async () => {
    await mount();
    fire(row(1), 'dragstart');
    await nextTick();
    fire(row(3), 'dragover', 114);
    await nextTick();

    expect(host!.textContent).toContain('Нельзя: в себя и в свою подстраницу');
    fire(row(3), 'drop', 114);
    expect(onMove).not.toHaveBeenCalled();
  });
});

type TreeApi = { reveal: (id: number, opts?: { fresh?: boolean }) => void };

/** Смонтировать дерево с доступом к его reveal; свёрнутые ветки — заданные. */
async function mountWithApi(selectedId: number, collapsedIds: number[]): Promise<TreeApi> {
  localStorage.clear();
  localStorage.setItem('avateam.wiki.collapsed', JSON.stringify(collapsedIds));
  const tree = ref<TreeApi | null>(null);
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(DevWikiTree, {
      ref: tree, pages: PAGES, selectedId, defaultParentId: null, loading: false, error: '',
    }),
  });
  app.mount(host);
  await nextTick();
  return tree.value!;
}

/**
 * Жучок №147: новая страница должна быть видна в дереве — ветка раскрыта,
 * строка прокручена в поле зрения и на пару секунд подсвечена как новая,
 * чтобы её не приходилось искать глазами среди соседей.
 */
describe('DevWikiTree: показать новый узел', () => {
  const scrolled: string[] = [];
  beforeEach(() => {
    scrolled.length = 0;
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value(this: HTMLElement) { scrolled.push(this.dataset.wikiId ?? ''); },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  });

  it('раскрывает свёрнутую ветку, прокручивает к строке и подсвечивает её как новую', async () => {
    vi.useFakeTimers();
    const tree = await mountWithApi(3, [1]);
    expect(host!.querySelector('[data-wiki-id="3"]')).toBeNull();

    tree.reveal(3, { fresh: true });
    await nextTick();
    await nextTick();

    expect(scrolled).toContain('3');
    expect(row(3).dataset.wikiFresh).toBe('true');

    vi.advanceTimersByTime(5000);
    await nextTick();
    expect(row(3).dataset.wikiFresh).toBeUndefined();
  });

  it('обычное открытие страницы прокручивает к ней, но новой не подсвечивает', async () => {
    const tree = await mountWithApi(5, []);
    tree.reveal(5);
    await nextTick();
    await nextTick();
    expect(scrolled).toContain('5');
    expect(row(5).dataset.wikiFresh).toBeUndefined();
  });
});

describe('DevWikiTree: создание папки в текущем разделе (GitLab #324)', () => {
  it('кнопка «Папка» передаёт defaultParentId и показывает полный путь раздела в подсказке', async () => {
    const onCreate = vi.fn();
    const pages: WikiPageMeta[] = [
      meta({ id: 1, title: 'Платформа', kind: 'folder' }),
      meta({ id: 2, title: 'Разработка', kind: 'folder', parentId: 1 }),
      meta({ id: 3, title: 'Регламент', kind: 'page', parentId: 2 }),
    ];
    localStorage.clear();
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(DevWikiTree, {
        pages, selectedId: 3, defaultParentId: 2, loading: false, error: '', onCreate,
      }),
    });
    app.mount(host);
    await nextTick();

    const addFolder = host.querySelector<HTMLButtonElement>('[data-test="wiki-tree-add-folder"]')!;
    expect(addFolder.title).toBe('Новая папка в «Вики / Платформа / Разработка»');
    addFolder.click();
    expect(onCreate).toHaveBeenCalledWith('folder', 2);
  });

  it('в базе знаний поддержки (supportLayout=true) пустое дерево говорит про папку базы знаний, а не проекта', async () => {
    localStorage.clear();
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(DevWikiTree, {
        pages: [], selectedId: null, defaultParentId: null, loading: false, error: '', supportLayout: true,
      }),
    });
    app.mount(host);
    await nextTick();
    expect(host.textContent).toContain('Создайте папку базы знаний');
    expect(host.textContent).not.toContain('Создайте папку проекта');
  });

  it('#516: дерево сворачивается на узких экранах (max-sm) и без supportLayout', async () => {
    localStorage.clear();
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(DevWikiTree, {
        pages: PAGES, selectedId: null, defaultParentId: null, loading: false, error: '', supportLayout: false,
      }),
    });
    app.mount(host);
    await nextTick();

    const aside = host.querySelector<HTMLElement>('[data-test="wiki-tree"]')!;
    expect(aside.className).toContain('max-sm:w-full');
    expect(aside.className).toContain('max-sm:max-h-36');
    expect(aside.className).toContain('max-sm:border-b');
    expect(aside.className).toContain('max-sm:border-r-0');
  });
});
