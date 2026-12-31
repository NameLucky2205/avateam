// Юнит-тесты duplicatePage (#524): пропуск архивных подстраниц и синхронизация dev_wiki_links.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';
import type { WikiBlockInput } from '../dev/wiki.js';

interface PageRow {
  id: number;
  accountId: number;
  parentId: number | null;
  title: string;
  blocks: WikiBlockInput[];
  kind: 'page' | 'folder';
  space: 'wiki' | 'helpdesk';
  icon: unknown;
  archivedAt: string | null;
  adminOnly: boolean;
  accessMode: 'all' | 'restricted';
  projectId: number | null;
  createdBy: number;
}

const store = vi.hoisted(() => ({
  pages: new Map<number, PageRow>(),
  nextId: 100,
  branchSql: '',
  syncCalls: [] as Array<{ acc: number; pageId: number; blocks: readonly WikiBlockInput[]; isNew?: boolean }>,
}));

const mockSyncWikiLinks = vi.hoisted(() =>
  vi.fn(async (_client: unknown, acc: number, pageId: number, blocks: readonly WikiBlockInput[], opts?: { isNew?: boolean }) => {
    store.syncCalls.push({ acc, pageId, blocks, isNew: opts?.isNew });
  }),
);

const mockQuery = vi.hoisted(() => vi.fn(async (sql: string, params: unknown[] = []) => {
  const s = sql.replace(/\s+/g, ' ').trim();

  // wikiPageFacts (WITH RECURSIVE up)
  if (s.includes('WITH RECURSIVE up AS') && s.includes('FROM dev_wiki_pages p WHERE p.id = $1')) {
    const id = Number(params[0]);
    const page = store.pages.get(id);
    if (!page) return { rows: [], rowCount: 0 };
    return {
      rows: [{
        createdBy: page.createdBy,
        ownerId: page.createdBy,
        space: page.space,
        parentId: page.parentId,
        restricted: page.adminOnly,
        ancestorProjectIds: page.projectId != null ? [page.projectId] : [],
      }],
      rowCount: 1,
    };
  }

  // wikiFactsForViewer listed/denied/editGrant
  if (s.includes('AS listed') && s.includes('AS denied') && s.includes('AS "editGrant"')) {
    return { rows: [{ listed: false, denied: false, editGrant: false }], rowCount: 1 };
  }

  // sourceParent select
  if (s.startsWith('SELECT parent_id AS "parentId" FROM dev_wiki_pages WHERE id = $1')) {
    const page = store.pages.get(Number(params[0]));
    return { rows: page ? [{ parentId: page.parentId }] : [], rowCount: page ? 1 : 0 };
  }

  // Recursive branch CTE in duplicatePage
  if (s.startsWith('WITH RECURSIVE sub AS') && s.includes('FROM dev_wiki_pages p JOIN sub ON sub.id = p.id')) {
    store.branchSql = s;
    const rootId = Number(params[0]);
    const acc = Number(params[1]);
    const root = store.pages.get(rootId);
    if (!root || root.accountId !== acc) return { rows: [], rowCount: 0 };

    const filtersArchivedChildren = s.includes('p.archived_at IS NULL');
    const result: Array<{ page: PageRow; depth: number }> = [{ page: root, depth: 1 }];
    const visited = new Set<number>([root.id]);
    const queue: Array<{ id: number; depth: number }> = [{ id: root.id, depth: 1 }];

    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const p of store.pages.values()) {
        if (p.accountId !== acc || p.parentId !== cur.id || visited.has(p.id)) continue;
        if (filtersArchivedChildren && p.archivedAt != null) continue;
        visited.add(p.id);
        result.push({ page: p, depth: cur.depth + 1 });
        queue.push({ id: p.id, depth: cur.depth + 1 });
      }
    }

    result.sort((a, b) => a.depth - b.depth || a.page.id - b.page.id);
    return {
      rows: result.map(({ page }) => ({
        id: page.id,
        parentId: page.parentId,
        title: page.title,
        blocks: structuredClone(page.blocks),
        kind: page.kind,
        icon: page.icon,
        adminOnly: page.adminOnly,
        projectId: page.projectId,
        listed: false,
        accessMode: page.accessMode,
      })),
      rowCount: result.length,
    };
  }

  // Room count check
  if (s.startsWith('SELECT COUNT(*)::int AS n FROM dev_wiki_pages')) {
    return { rows: [{ n: store.pages.size }], rowCount: 1 };
  }

  // INSERT duplicated page
  if (s.startsWith('INSERT INTO dev_wiki_pages')) {
    const newId = store.nextId++;
    const row: PageRow = {
      id: newId,
      accountId: Number(params[0]),
      title: String(params[1]),
      blocks: JSON.parse(String(params[2])) as WikiBlockInput[],
      createdBy: Number(params[3]),
      parentId: params[4] == null ? null : Number(params[4]),
      kind: params[5] as 'page' | 'folder',
      icon: params[6] == null ? null : JSON.parse(String(params[6])),
      adminOnly: Boolean(params[7]),
      space: params[8] as 'wiki' | 'helpdesk',
      accessMode: params[9] as 'all' | 'restricted',
      projectId: params[10] == null ? null : Number(params[10]),
      archivedAt: null,
    };
    store.pages.set(newId, row);
    return {
      rows: [{
        id: row.id,
        title: row.title,
        position: newId,
        updatedAt: '2026-12-30T10:00:00.000Z',
        parentId: row.parentId,
        kind: row.kind,
        space: row.space,
        icon: row.icon,
        archivedAt: null,
        isFavorite: false,
        adminOnly: row.adminOnly,
        canEdit: true,
        projectId: row.projectId,
        isTemplate: false,
        ownerId: row.createdBy,
      }],
      rowCount: 1,
    };
  }

  // Copy images / attachments
  if (s.startsWith('INSERT INTO dev_wiki_images') || s.startsWith('INSERT INTO dev_wiki_attachments')) {
    return { rows: [], rowCount: 0 };
  }

  throw new Error(`Unexpected SQL in wiki-duplicate test: ${s}`);
}));

vi.mock('../db.js', () => {
  const client = { query: mockQuery };
  return {
    pool: client,
    tx: async <T>(fn: (c: typeof client) => Promise<T>): Promise<T> => fn(client),
  };
});

vi.mock('../metamodel.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../metamodel.js')>()),
  accountId: vi.fn(async () => 7),
}));

vi.mock('../dev/wiki-links.js', () => ({
  syncWikiLinks: mockSyncWikiLinks,
}));

import { duplicatePage } from '../dev/wiki.js';

const ADMIN: Viewer = { userId: 1, role: 'admin', isStaff: true };

function seed(over: Partial<PageRow> & { id: number; title: string }): void {
  store.pages.set(over.id, {
    accountId: 7,
    parentId: null,
    blocks: [],
    kind: 'page',
    space: 'wiki',
    icon: null,
    archivedAt: null,
    adminOnly: false,
    accessMode: 'all',
    projectId: null,
    createdBy: 1,
    ...over,
  });
}

beforeEach(() => {
  store.pages.clear();
  store.nextId = 100;
  store.branchSql = '';
  store.syncCalls.length = 0;
  mockQuery.mockClear();
  mockSyncWikiLinks.mockClear();
});

describe('duplicatePage (#524)', () => {
  it('не копирует архивные подстраницы и их потомков, и синхронизирует dev_wiki_links для всех созданных копий', async () => {
    const rootBlocks: WikiBlockInput[] = [{ type: 'text', html: '<p>Смотри [[Целевая]] и задачу #501</p>' }];
    const activeChildBlocks: WikiBlockInput[] = [{ type: 'text', html: '<p>Детали в #502</p>' }];
    const archivedChildBlocks: WikiBlockInput[] = [{ type: 'text', html: '<p>Устаревшее #503</p>' }];

    seed({ id: 10, title: 'Родитель', blocks: rootBlocks });
    seed({ id: 11, parentId: 10, title: 'Активная подстраница', blocks: activeChildBlocks });
    seed({ id: 12, parentId: 10, title: 'Архивная подстраница', blocks: archivedChildBlocks, archivedAt: '2026-12-01T00:00:00.000Z' });
    seed({ id: 13, parentId: 12, title: 'Потомок архивной', blocks: [], archivedAt: '2026-12-01T00:00:00.000Z' });

    const copy = await duplicatePage(10, ADMIN);
    expect(copy).not.toBeNull();
    expect(copy!.title).toBe('Родитель — копия');

    // SQL рекурсивного CTE обязан отфильтровывать архивных потомков.
    expect(store.branchSql).toContain('p.archived_at IS NULL');

    // Созданы ровно 2 новые страницы: копия родителя (100) и копия активной подстраницы (101).
    const created = [...store.pages.values()].filter((p) => p.id >= 100);
    expect(created.map((p) => ({ id: p.id, parentId: p.parentId, title: p.title }))).toEqual([
      { id: 100, parentId: null, title: 'Родитель — копия' },
      { id: 101, parentId: 100, title: 'Активная подстраница' },
    ]);

    // Архивная подстраница и её потомок не воскресли.
    expect(created.some((p) => p.title.includes('Архивная') || p.title.includes('Потомок'))).toBe(false);

    // syncWikiLinks вызван для каждой созданной копии с isNew: true.
    expect(store.syncCalls).toEqual([
      { acc: 7, pageId: 100, blocks: rootBlocks, isNew: true },
      { acc: 7, pageId: 101, blocks: activeChildBlocks, isNew: true },
    ]);
  });
});
