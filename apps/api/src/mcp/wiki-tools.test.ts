// Unit-тесты расширенных MCP-инструментов вики и базы знаний (GitLab #456).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';
import type { WikiPageMeta, WikiPageRevision } from '../dev/wiki.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
  assertProjectAccess: vi.fn(),
  assertWikiStaff: vi.fn(),
  assertWikiReadable: vi.fn(),
  assertWikiEditable: vi.fn(),
  wikiVisibleSql: vi.fn(),
  listPages: vi.fn(),
  getPage: vi.fn(),
  movePage: vi.fn(),
  setArchived: vi.fn(),
  listPageRevisions: vi.fn(),
  restorePageRevision: vi.fn(),
  listWikiComments: vi.fn(),
  addWikiComment: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../metamodel.js')>();
  return { ...actual, accountId: mocks.accountId };
});
vi.mock('../dev/project-access.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dev/project-access.js')>();
  return { ...actual, assertProjectAccess: mocks.assertProjectAccess };
});
vi.mock('../dev/wiki-access.js', () => ({
  assertWikiStaff: mocks.assertWikiStaff,
  assertWikiReadable: mocks.assertWikiReadable,
  assertWikiEditable: mocks.assertWikiEditable,
  wikiVisibleSql: mocks.wikiVisibleSql,
}));
vi.mock('../dev/wiki.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dev/wiki.js')>();
  return {
    ...actual,
    listPages: mocks.listPages,
    getPage: mocks.getPage,
    movePage: mocks.movePage,
    setArchived: mocks.setArchived,
    listPageRevisions: mocks.listPageRevisions,
    restorePageRevision: mocks.restorePageRevision,
  };
});
vi.mock('../dev/wiki-comments.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dev/wiki-comments.js')>();
  return {
    ...actual,
    listWikiComments: mocks.listWikiComments,
    addWikiComment: mocks.addWikiComment,
  };
});

import { DEFAULT_KEY_TOOLS, keyToolCatalog } from './key-policy.js';
import { findTool, InvalidToolArgs, type McpTool } from './tools.js';
import { diffWikiRevisions } from './wiki-tools.js';

const STAFF: Viewer = { userId: 42, role: 'member', isStaff: true };

function tool(name: string): McpTool {
  const found = findTool(name);
  if (!found) throw new Error(`Инструмент ${name} не зарегистрирован`);
  return found;
}

function makeMeta(overrides: Partial<WikiPageMeta> & { id: number; title: string }): WikiPageMeta {
  return {
    position: 0,
    updatedAt: '2026-12-15T10:00:00.000Z',
    parentId: null,
    kind: 'page',
    space: 'wiki',
    icon: null,
    archivedAt: null,
    isFavorite: false,
    adminOnly: false,
    restricted: false,
    canEdit: true,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.accountId.mockResolvedValue(1);
  mocks.assertProjectAccess.mockResolvedValue(undefined);
  mocks.assertWikiReadable.mockResolvedValue({ space: 'wiki' });
  mocks.assertWikiEditable.mockResolvedValue({ space: 'wiki' });
  mocks.query.mockResolvedValue({ rows: [] });
});

describe('регистрация инструментов вики волны 2 в key-policy (#456)', () => {
  it('чтение входит в набор по умолчанию, мутации — явно, все в группе wiki', () => {
    for (const name of ['wiki_tree', 'wiki_revisions', 'wiki_comments']) {
      expect(DEFAULT_KEY_TOOLS).toContain(name);
      expect(keyToolCatalog().find((t) => t.name === name)).toMatchObject({
        group: 'wiki', readOnly: true, byDefault: true,
      });
    }
    for (const name of ['wiki_move_page', 'wiki_archive_page', 'wiki_restore_revision', 'wiki_add_comment']) {
      expect(DEFAULT_KEY_TOOLS).not.toContain(name);
      expect(keyToolCatalog().find((t) => t.name === name)).toMatchObject({
        group: 'wiki', readOnly: false, byDefault: false,
      });
    }
  });
});

describe('MCP вики: дерево, перемещение, архив, ревизии и комментарии (#456)', () => {
  it('wiki_tree строит упорядоченную иерархию, скрывает архив по умолчанию и фильтрует по проекту/ветке', async () => {
    mocks.listPages.mockResolvedValue([
      makeMeta({ id: 2, title: 'Вторая папка', kind: 'folder', position: 1 }),
      makeMeta({ id: 1, title: 'Первая папка', kind: 'folder', position: 0 }),
      makeMeta({ id: 11, title: 'Дочерняя B', parentId: 1, position: 1 }),
      makeMeta({ id: 10, title: 'Дочерняя A', parentId: 1, position: 0 }),
      makeMeta({ id: 99, title: 'Архивная', parentId: 1, position: 2, archivedAt: '2026-12-01T00:00:00.000Z' }),
    ]);

    const res = await tool('wiki_tree').handler({}, STAFF) as {
      count: number;
      tree: Array<{ id: number; children: Array<{ id: number }> }>;
    };
    expect(res.count).toBe(4);
    expect(res.tree.map((n) => n.id)).toEqual([1, 2]);
    expect(res.tree[0]!.children.map((c) => c.id)).toEqual([10, 11]);

    // С includeArchived: true архивная страница включена.
    const withArch = await tool('wiki_tree').handler({ includeArchived: true }, STAFF) as { count: number };
    expect(withArch.count).toBe(5);

    // Фильтр по projectId проверяет доступ к проекту и оставляет ветку проекта.
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 1 }] });
    const byProject = await tool('wiki_tree').handler({ projectId: 50 }, STAFF) as {
      projectId: number; count: number; tree: Array<{ id: number }>;
    };
    expect(mocks.assertProjectAccess).toHaveBeenCalledWith(50, STAFF);
    expect(byProject.projectId).toBe(50);
    expect(byProject.count).toBe(3);
    expect(byProject.tree.map((n) => n.id)).toEqual([1]);

    // Фильтр по parentId в другом пространстве → 404.
    mocks.assertWikiReadable.mockResolvedValueOnce({ space: 'helpdesk' });
    await expect(tool('wiki_tree').handler({ space: 'wiki', parentId: 1 }, STAFF))
      .rejects.toMatchObject({ status: 404 });
  });

  it('wiki_move_page проверяет обязательный parentId, уважает 403 и переносит страницу с beforeId', async () => {
    await expect(tool('wiki_move_page').handler({ pageId: 10 }, STAFF))
      .rejects.toBeInstanceOf(InvalidToolArgs);

    mocks.movePage.mockRejectedValueOnce(Object.assign(new Error('Нет права редактировать'), { status: 403 }));
    await expect(tool('wiki_move_page').handler({ pageId: 10, parentId: null }, STAFF))
      .rejects.toMatchObject({ status: 403 });

    mocks.movePage.mockResolvedValueOnce(true);
    const moved = await tool('wiki_move_page').handler({ pageId: 10, parentId: 2, beforeId: 11 }, STAFF);
    expect(moved).toEqual({ ok: true, pageId: 10, parentId: 2, beforeId: 11 });
    expect(mocks.movePage).toHaveBeenCalledWith(10, { parentId: 2, beforeId: 11 }, STAFF);

    mocks.movePage.mockResolvedValueOnce(false);
    await expect(tool('wiki_move_page').handler({ pageId: 999, parentId: null }, STAFF))
      .rejects.toMatchObject({ status: 404 });
  });

  it('wiki_archive_page архивирует и разархивирует ветку через setArchived', async () => {
    mocks.setArchived.mockResolvedValueOnce(3);
    expect(await tool('wiki_archive_page').handler({ pageId: 1 }, STAFF)).toEqual({
      ok: true, pageId: 1, archived: true, pages: 3,
    });
    expect(mocks.setArchived).toHaveBeenCalledWith(1, true, STAFF);

    mocks.setArchived.mockResolvedValueOnce(3);
    expect(await tool('wiki_archive_page').handler({ pageId: 1, archived: false }, STAFF)).toEqual({
      ok: true, pageId: 1, archived: false, pages: 3,
    });
    expect(mocks.setArchived).toHaveBeenCalledWith(1, false, STAFF);

    mocks.setArchived.mockResolvedValueOnce(0);
    await expect(tool('wiki_archive_page').handler({ pageId: 999 }, STAFF))
      .rejects.toMatchObject({ status: 404 });
  });

  it('wiki_revisions отдаёт список ревизий и строит diff выбранной ревизии', async () => {
    const revisions: WikiPageRevision[] = [
      {
        id: 20, pageId: 10, title: 'Регламент v2', content: '<p>Строка 1</p><p>Строка 2 новая</p>',
        blocks: [{ type: 'text', html: '<p>Строка 1</p><p>Строка 2 новая</p>' }],
        editedBy: 42, editedByName: 'Анна', createdAt: '2026-12-15T12:00:00.000Z',
      },
      {
        id: 19, pageId: 10, title: 'Регламент v1', content: '<p>Строка 1</p><p>Строка 2 старая</p>',
        blocks: [{ type: 'text', html: '<p>Строка 1</p><p>Строка 2 старая</p>' }],
        editedBy: 42, editedByName: 'Анна', createdAt: '2026-12-14T12:00:00.000Z',
      },
    ];
    mocks.listPageRevisions.mockResolvedValue(revisions);

    const list = await tool('wiki_revisions').handler({ pageId: 10, limit: 5 }, STAFF) as {
      total: number; revisions: Array<{ id: number; title: string }>;
    };
    expect(list.total).toBe(2);
    expect(list.revisions.map((r) => r.id)).toEqual([20, 19]);

    const detail = await tool('wiki_revisions').handler({ pageId: 10, revisionId: 20 }, STAFF) as {
      revision: WikiPageRevision;
      comparedTo: { id: number };
      diff: ReturnType<typeof diffWikiRevisions>;
    };
    expect(detail.revision.id).toBe(20);
    expect(detail.comparedTo.id).toBe(19);
    expect(detail.diff).toMatchObject({
      titleChanged: true,
      fromTitle: 'Регламент v1',
      toTitle: 'Регламент v2',
      addedLines: ['Строка 2 новая'],
      removedLines: ['Строка 2 старая'],
    });

    await expect(tool('wiki_revisions').handler({ pageId: 10, revisionId: 999 }, STAFF))
      .rejects.toMatchObject({ status: 404 });
  });

  it('wiki_restore_revision поддерживает dry_run=true и откатывает через restorePageRevision', async () => {
    mocks.listPageRevisions.mockResolvedValue([
      {
        id: 19, pageId: 10, title: 'Старый заголовок', content: '<p>Старый текст</p>',
        blocks: [{ type: 'text', html: '<p>Старый текст</p>' }],
        editedBy: 42, editedByName: 'Анна', createdAt: '2026-12-14T12:00:00.000Z',
      },
    ]);
    mocks.getPage.mockResolvedValue({
      id: 10, title: 'Новый заголовок', blocks: [{ type: 'text', html: '<p>Новый текст</p>' }],
    });

    const preview = await tool('wiki_restore_revision').handler({ pageId: 10, revisionId: 19, dry_run: true }, STAFF);
    expect(preview).toMatchObject({
      dryRun: true,
      pageId: 10,
      revisionId: 19,
      currentTitle: 'Новый заголовок',
      restoreTitle: 'Старый заголовок',
    });
    expect(mocks.restorePageRevision).not.toHaveBeenCalled();

    mocks.restorePageRevision.mockResolvedValueOnce({ id: 10, title: 'Старый заголовок' });
    const restored = await tool('wiki_restore_revision').handler({ pageId: 10, revisionId: 19 }, STAFF);
    expect(restored).toEqual({ ok: true, page: { id: 10, title: 'Старый заголовок' } });
    expect(mocks.restorePageRevision).toHaveBeenCalledWith(10, 19, STAFF);
  });

  it('wiki_comments и wiki_add_comment читают и добавляют комментарии с проверкой прав и текста', async () => {
    mocks.listWikiComments.mockResolvedValue([
      { id: 1, pageId: 10, authorId: 42, authorName: 'Анна', text: 'Актуализировать пункт 2', createdAt: '2026-12-15T10:00:00Z', editedAt: null, canEdit: true, canDelete: true },
    ]);
    const list = await tool('wiki_comments').handler({ pageId: 10 }, STAFF);
    expect(list).toMatchObject({ pageId: 10, count: 1 });

    mocks.addWikiComment.mockResolvedValue({
      id: 2, pageId: 10, authorId: 42, authorName: 'Анна', text: 'Готово', createdAt: '2026-12-15T11:00:00Z', editedAt: null, canEdit: true, canDelete: true,
    });
    const added = await tool('wiki_add_comment').handler({ pageId: 10, text: 'Готово' }, STAFF);
    expect(added).toMatchObject({ comment: { id: 2, text: 'Готово' } });
    expect(mocks.addWikiComment).toHaveBeenCalledWith(10, { text: 'Готово' }, STAFF);

    await expect(tool('wiki_add_comment').handler({ pageId: 10, text: '   ' }, STAFF))
      .rejects.toBeInstanceOf(InvalidToolArgs);
  });
});
