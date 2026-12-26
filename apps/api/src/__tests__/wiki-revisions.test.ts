import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { Viewer } from '../records.js';
import type { WikiBlockInput } from '../dev/wiki.js';

interface PageRow {
  id: number;
  accountId: number;
  title: string;
  blocks: WikiBlockInput[];
  position: number;
  parentId: number | null;
  kind: 'page' | 'folder';
  space: 'wiki' | 'helpdesk';
  icon: unknown;
  archivedAt: string | null;
  adminOnly: boolean;
  accessMode: 'all' | 'restricted';
  createdBy: number | null;
  updatedBy: number | null;
  createdAt: Date;
  updatedAt: Date;
}

interface RevRow {
  id: number;
  accountId: number;
  pageId: number;
  title: string;
  content: string;
  blocks: WikiBlockInput[];
  editedBy: number | null;
  createdAt: Date;
}

const store = vi.hoisted(() => ({
  pages: new Map<number, PageRow>(),
  revisions: [] as RevRow[],
  users: new Map<number, { name: string; surname: string; login: string }>([
    [1, { name: 'Иван', surname: 'Петров', login: 'ivan' }],
    [2, { name: 'Анна', surname: 'Смирнова', login: 'anna' }],
    [3, { name: 'Олег', surname: 'Сидоров', login: 'oleg' }],
  ]),
  nextRevId: 1,
  clockMs: Date.parse('2026-12-10T10:00:00.000Z'),
  deniedForUsers: new Set<string>(),
}));

function tick(): Date {
  store.clockMs += 1000;
  return new Date(store.clockMs);
}

const mockQuery = vi.hoisted(() => vi.fn(async (sql: string, params: unknown[] = []) => {
  const s = sql.replace(/\s+/g, ' ').trim();

  // wiki_page_secret_marks check
  if (s.includes('wiki_page_secret_marks')) {
    return { rows: [{ fresh: false }], rowCount: 1 };
  }

  // wikiPageFacts (WITH RECURSIVE up)
  if (s.includes('WITH RECURSIVE up AS') && s.includes('FROM dev_wiki_pages p WHERE p.id = $1')) {
    const id = Number(params[0]);
    const page = store.pages.get(id);
    if (!page) return { rows: [], rowCount: 0 };
    return { rows: [{ createdBy: page.createdBy, space: page.space, restricted: page.adminOnly }], rowCount: 1 };
  }

  // wikiFactsForViewer listed/denied/editGrant
  if (s.includes('AS listed') && s.includes('AS denied') && s.includes('AS "editGrant"')) {
    const id = Number(params[0]);
    const page = store.pages.get(id);
    const matchUser = s.match(/user_id = (\d+)::bigint/);
    const uid = matchUser ? Number(matchUser[1]) : 0;
    const denied = page?.accessMode === 'restricted' && store.deniedForUsers.has(`${id}:${uid}`);
    return { rows: [{ listed: page?.accessMode === 'restricted', denied, editGrant: false }], rowCount: 1 };
  }

  // FOR UPDATE snapshot select in updatePage / patchPage / restorePageRevision
  if (s.includes('SELECT title, blocks, updated_at AS "updatedAt"') && s.includes('FROM dev_wiki_pages')) {
    const id = Number(params[0]);
    const page = store.pages.get(id);
    if (!page) return { rows: [], rowCount: 0 };
    return {
      rows: [{
        title: page.title,
        blocks: structuredClone(page.blocks),
        updatedAt: page.updatedAt,
        updatedBy: page.updatedBy,
        createdBy: page.createdBy,
      }],
      rowCount: 1,
    };
  }

  // getPage full select
  if (s.includes('FROM dev_wiki_pages p LEFT JOIN users cu ON cu.id = p.created_by')) {
    const id = Number(params[0]);
    const page = store.pages.get(id);
    if (!page) return { rows: [], rowCount: 0 };
    const cu = page.createdBy ? store.users.get(page.createdBy) : undefined;
    const uu = page.updatedBy ? store.users.get(page.updatedBy) : undefined;
    return {
      rows: [{
        id: page.id,
        title: page.title,
        position: page.position,
        blocks: structuredClone(page.blocks),
        parentId: page.parentId,
        kind: page.kind,
        space: page.space,
        icon: page.icon,
        archivedAt: page.archivedAt,
        isFavorite: false,
        adminOnly: page.adminOnly,
        accessMode: page.accessMode,
        updatedAt: page.updatedAt.toISOString(),
        createdAt: page.createdAt.toISOString(),
        createdByName: cu ? `${cu.name} ${cu.surname}` : null,
        updatedByName: uu ? `${uu.name} ${uu.surname}` : null,
      }],
      rowCount: 1,
    };
  }

  // Check EXISTS in dev_wiki_revisions
  if (s.startsWith('SELECT EXISTS (SELECT 1 FROM dev_wiki_revisions')) {
    const acc = Number(params[0]);
    const pageId = Number(params[1]);
    const hasAny = store.revisions.some((r) => r.accountId === acc && r.pageId === pageId);
    return { rows: [{ hasAny }], rowCount: 1 };
  }

  // Insert revision (with or without explicit created_at)
  if (s.startsWith('INSERT INTO dev_wiki_revisions')) {
    const acc = Number(params[0]);
    const pageId = Number(params[1]);
    const title = String(params[2]);
    const content = String(params[3]);
    const blocks = JSON.parse(String(params[4])) as WikiBlockInput[];
    const editedBy = params[5] == null ? null : Number(params[5]);
    const createdAt = params[6] ? new Date(params[6] as string | Date) : tick();
    store.revisions.push({
      id: store.nextRevId++,
      accountId: acc,
      pageId,
      title,
      content,
      blocks,
      editedBy,
      createdAt,
    });
    return { rows: [], rowCount: 1 };
  }

  // Select list of revisions
  if (s.includes('FROM dev_wiki_revisions r LEFT JOIN users u ON u.id = r.edited_by')) {
    const acc = Number(params[0]);
    const pageId = Number(params[1]);
    const limit = Number(params[2] ?? 100);
    const list = store.revisions
      .filter((r) => r.accountId === acc && r.pageId === pageId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id)
      .slice(0, limit)
      .map((r) => {
        const u = r.editedBy ? store.users.get(r.editedBy) : undefined;
        return {
          id: r.id,
          pageId: r.pageId,
          title: r.title,
          content: r.content,
          blocks: structuredClone(r.blocks),
          editedBy: r.editedBy,
          editedByName: u ? `${u.name} ${u.surname}`.trim() || u.login : null,
          createdAt: r.createdAt,
        };
      });
    return { rows: list, rowCount: list.length };
  }

  // Select single revision by id
  if (s.startsWith('SELECT id, title, content, blocks FROM dev_wiki_revisions')) {
    const revId = Number(params[0]);
    const pageId = Number(params[1]);
    const acc = Number(params[2]);
    const found = store.revisions.find((r) => r.id === revId && r.pageId === pageId && r.accountId === acc);
    return { rows: found ? [structuredClone(found)] : [], rowCount: found ? 1 : 0 };
  }

  // Select latest revision
  if (s.startsWith('SELECT title, blocks FROM dev_wiki_revisions')) {
    const acc = Number(params[0]);
    const pageId = Number(params[1]);
    const latest = store.revisions
      .filter((r) => r.accountId === acc && r.pageId === pageId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id)[0];
    return { rows: latest ? [{ title: latest.title, blocks: structuredClone(latest.blocks) }] : [], rowCount: latest ? 1 : 0 };
  }

  // UPDATE dev_wiki_pages (updatePage / restorePageRevision)
  if (s.startsWith('UPDATE dev_wiki_pages SET title = $3, blocks = $4::jsonb')) {
    const id = Number(params[0]);
    const page = store.pages.get(id);
    if (!page) return { rows: [], rowCount: 0 };
    page.title = String(params[2]);
    page.blocks = JSON.parse(String(params[3])) as WikiBlockInput[];
    page.updatedBy = Number(params[4]);
    page.updatedAt = tick();
    return { rows: [], rowCount: 1 };
  }

  // UPDATE dev_wiki_pages (patchPage dynamic SET)
  if (s.startsWith('UPDATE dev_wiki_pages SET ') && s.includes('RETURNING updated_at AS "updatedAt"')) {
    const id = Number(params[0]);
    const page = store.pages.get(id);
    if (!page) return { rows: [], rowCount: 0 };
    const titleMatch = s.match(/title = \$(\d+)/);
    const blocksMatch = s.match(/blocks = \$(\d+)::jsonb/);
    const iconMatch = s.match(/icon = \$(\d+)::jsonb/);
    const adminOnlyMatch = s.match(/admin_only = \$(\d+)::boolean/);
    if (titleMatch) page.title = String(params[Number(titleMatch[1]) - 1]);
    if (blocksMatch) page.blocks = JSON.parse(String(params[Number(blocksMatch[1]) - 1])) as WikiBlockInput[];
    if (iconMatch) {
      const raw = params[Number(iconMatch[1]) - 1];
      page.icon = raw == null ? null : JSON.parse(String(raw));
    }
    if (adminOnlyMatch) page.adminOnly = Boolean(params[Number(adminOnlyMatch[1]) - 1]);
    page.updatedBy = Number(params[2]);
    page.updatedAt = tick();
    return { rows: [{ updatedAt: page.updatedAt.toISOString() }], rowCount: 1 };
  }

  // syncWikiLinks queries (GitLab #306)
  if (s.startsWith('DELETE FROM dev_wiki_links') || s.startsWith('INSERT INTO dev_wiki_links')) {
    return { rows: [], rowCount: 0 };
  }

  throw new Error(`Unexpected SQL in wiki-revisions test: ${s}`);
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

import { listPageRevisions, patchPage, restorePageRevision, updatePage } from '../dev/wiki.js';
import { wikiRouter } from '../routes/wiki-routes.js';

const AUTHOR: Viewer = { userId: 1, role: 'member', isStaff: true };
const READER: Viewer = { userId: 2, role: 'member', isStaff: true };
const ADMIN: Viewer = { userId: 3, role: 'admin', isStaff: true };
const CLIENT: Viewer = { userId: 99, role: 'member', isStaff: false };

function seedPage(over: Partial<PageRow> = {}): PageRow {
  const now = tick();
  const row: PageRow = {
    id: 10,
    accountId: 7,
    title: 'Регламент',
    blocks: [],
    position: 0,
    parentId: null,
    kind: 'page',
    space: 'wiki',
    icon: null,
    archivedAt: null,
    adminOnly: false,
    accessMode: 'all',
    createdBy: AUTHOR.userId,
    updatedBy: AUTHOR.userId,
    createdAt: now,
    updatedAt: now,
    ...over,
  };
  store.pages.set(row.id, row);
  return row;
}

beforeEach(() => {
  store.pages.clear();
  store.revisions.length = 0;
  store.deniedForUsers.clear();
  store.nextRevId = 1;
  mockQuery.mockClear();
});

describe('wiki revisions (GitLab #323)', () => {
  it('после двух правок в истории две версии, первая восстанавливается и вторая не теряется', async () => {
    seedPage({ id: 10, title: 'Регламент', blocks: [] });

    await patchPage(10, { html: '<p>Первая версия текста</p>' }, AUTHOR);
    await patchPage(10, { html: '<p>Вторая версия текста</p>' }, ADMIN);

    const history = await listPageRevisions(10, READER);
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({
      pageId: 10,
      title: 'Регламент',
      content: '<p>Вторая версия текста</p>',
      editedBy: ADMIN.userId,
      editedByName: 'Олег Сидоров',
    });
    expect(history[1]).toMatchObject({
      pageId: 10,
      title: 'Регламент',
      content: '<p>Первая версия текста</p>',
      editedBy: AUTHOR.userId,
      editedByName: 'Иван Петров',
    });

    const firstRev = history[1]!;
    const restored = await restorePageRevision(10, firstRev.id, AUTHOR);
    expect(restored).not.toBeNull();
    expect(restored!.title).toBe('Регламент');
    expect(restored!.blocks).toEqual([{ type: 'text', html: '<p>Первая версия текста</p>' }]);

    // Вторая версия осталась в истории, поверх появилась запись о восстановлении.
    const afterRestore = await listPageRevisions(10, AUTHOR);
    expect(afterRestore).toHaveLength(3);
    expect(afterRestore[0]!.content).toBe('<p>Первая версия текста</p>');
    expect(afterRestore[1]!.content).toBe('<p>Вторая версия текста</p>');
  });

  it('первая правка уже наполненной страницы сохраняет исходный снимок до правки', async () => {
    seedPage({
      id: 11,
      title: 'Старая статья',
      blocks: [{ type: 'text', html: '<p>Исходный текст</p>' }],
    });

    await patchPage(11, { html: '<p>Обновлённый текст</p>' }, AUTHOR);

    const history = await listPageRevisions(11, AUTHOR);
    expect(history).toHaveLength(2);
    expect(history[0]!.content).toBe('<p>Обновлённый текст</p>');
    expect(history[1]!.content).toBe('<p>Исходный текст</p>');
  });

  it('updatePage (PUT) тоже пишет ревизии, а повторное сохранение без изменений и смена иконки — нет', async () => {
    seedPage({ id: 12, title: 'Архитектура', blocks: [] });

    await updatePage(12, { title: 'Архитектура', blocks: [{ type: 'text', html: '<p>v1</p>' }] }, AUTHOR);
    // Повторное сохранение того же текста не плодит дубль.
    await patchPage(12, { html: '<p>v1</p>' }, AUTHOR);
    // Смена иконки не плодит ревизию текста.
    await patchPage(12, { icon: { kind: 'emoji', char: '📘' } }, AUTHOR);

    const history = await listPageRevisions(12, AUTHOR);
    expect(history).toHaveLength(1);
    expect(history[0]!.content).toBe('<p>v1</p>');
  });

  it('права: читатель видит историю, но не восстанавливает (403); клиент — 403; закрытая страница — 404', async () => {
    seedPage({ id: 13, title: 'Открытая', blocks: [] });
    await patchPage(13, { html: '<p>v1</p>' }, AUTHOR);
    const [rev] = await listPageRevisions(13, READER);
    expect(rev).toBeDefined();

    await expect(restorePageRevision(13, rev!.id, READER)).rejects.toMatchObject({ status: 403 });
    await expect(listPageRevisions(13, CLIENT)).rejects.toMatchObject({ status: 403 });
    await expect(restorePageRevision(13, rev!.id, CLIENT)).rejects.toMatchObject({ status: 403 });

    seedPage({ id: 14, title: 'Секрет', adminOnly: true, blocks: [{ type: 'text', html: '<p>тайна</p>' }] });
    await expect(listPageRevisions(14, READER)).rejects.toMatchObject({ status: 404 });
    await expect(restorePageRevision(14, 1, READER)).rejects.toMatchObject({ status: 404 });
  });
});

describe('wiki revision HTTP routes', () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = String(req.headers['x-role'] ?? 'member');
    const userId = Number(req.headers['x-user'] ?? 1);
    req.auth = { userId, accountId: 7, role, login: 'u', isStaff: true } as never;
    next();
  });
  app.use('/api', wikiRouter);
  app.use((err: { status?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.status ?? 500).json({ error: err.message ?? 'Ошибка' });
  });

  let server: Server;
  let base = '';
  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
        resolve();
      });
    });
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('GET /dev/wiki/:id/revisions и POST /dev/wiki/:id/revisions/:revId/restore работают и проверяют права', async () => {
    seedPage({ id: 20, title: 'Статья', blocks: [] });
    await patchPage(20, { html: '<p>Версия 1</p>' }, AUTHOR);
    await patchPage(20, { html: '<p>Версия 2</p>' }, AUTHOR);

    const listRes = await fetch(`${base}/api/dev/wiki/20/revisions`, { headers: { 'x-user': '2' } });
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get('cache-control')).toBe('private, no-store');
    const revisions = await listRes.json() as Array<{ id: number; content: string }>;
    expect(revisions).toHaveLength(2);
    expect(revisions[1]!.content).toBe('<p>Версия 1</p>');

    // Читатель получает 403 при попытке восстановления.
    const forbidden = await fetch(`${base}/api/dev/wiki/20/revisions/${revisions[1]!.id}/restore`, {
      method: 'POST', headers: { 'x-user': '2' },
    });
    expect(forbidden.status).toBe(403);

    // Автор восстанавливает первую версию.
    const ok = await fetch(`${base}/api/dev/wiki/20/revisions/${revisions[1]!.id}/restore`, {
      method: 'POST', headers: { 'x-user': '1' },
    });
    expect(ok.status).toBe(200);
    const restored = await ok.json() as { blocks: WikiBlockInput[] };
    expect(restored.blocks).toEqual([{ type: 'text', html: '<p>Версия 1</p>' }]);

    // Несуществующая ревизия — 404.
    const missing = await fetch(`${base}/api/dev/wiki/20/revisions/9999/restore`, {
      method: 'POST', headers: { 'x-user': '1' },
    });
    expect(missing.status).toBe(404);
  });
});
