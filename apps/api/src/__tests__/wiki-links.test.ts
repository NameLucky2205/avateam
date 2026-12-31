import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { Viewer } from '../records.js';
import type { WikiBlockInput } from '../dev/wiki.js';

interface PageRow {
  id: number;
  accountId: number;
  title: string;
  kind: 'page' | 'folder';
  space: 'wiki' | 'helpdesk';
  archivedAt: string | null;
  adminOnly: boolean;
  accessMode: 'all' | 'restricted';
  createdBy: number | null;
  updatedAt: Date;
}

interface LinkRow {
  accountId: number;
  fromPageId: number;
  toPageId: number | null;
  toRecordId: number | null;
  kind: 'wiki_link' | 'mention' | 'manual';
  createdAt: Date;
}

const store = vi.hoisted(() => ({
  pages: new Map<number, PageRow>(),
  records: new Map<number, { id: number; accountId: number; deletedAt: string | null; typeKey?: string }>(),
  links: [] as LinkRow[],
  visibleRecordsForUser: new Set<string>(),
  deniedWikiForUser: new Set<string>(),
  helpdeskAllowedUsers: new Set<number>(),
  canEdit: true,
  taskChangeError: null as string | null,
  ticketHandleError: null as string | null,
}));

const mockCan = vi.hoisted(() => vi.fn(async () => store.canEdit));
const mockAssertMayChangeTask = vi.hoisted(() => vi.fn(async () => {
  if (store.taskChangeError) throw Object.assign(new Error(store.taskChangeError), { status: 403 });
}));
const mockAssertMayHandleTicket = vi.hoisted(() => vi.fn(async () => {
  if (store.ticketHandleError) throw Object.assign(new Error(store.ticketHandleError), { status: 403 });
}));

const mockRecordVisibleTo = vi.hoisted(() =>
  vi.fn(async (recordId: number, viewer: Viewer) => {
    const rec = store.records.get(recordId);
    if (!rec || rec.deletedAt) return false;
    if (viewer.role === 'admin' || viewer.role === 'owner') return true;
    return store.visibleRecordsForUser.has(`${recordId}:${viewer.userId}`);
  }),
);

const mockQuery = vi.hoisted(() => vi.fn(async (sql: string, params: unknown[] = []) => {
  const s = sql.replace(/\s+/g, ' ').trim();

  // SELECT record object type key (assertCanEditRecordForWikiLink)
  if (s.includes('SELECT ot.key FROM records r JOIN object_types ot ON ot.id = r.object_type_id')) {
    const recId = Number(params[0]);
    const acc = Number(params[1]);
    const rec = store.records.get(recId);
    if (!rec || rec.accountId !== acc || rec.deletedAt != null) return { rows: [], rowCount: 0 };
    return { rows: [{ key: rec.typeKey ?? 'task' }], rowCount: 1 };
  }

  // wikiPageFacts (WITH RECURSIVE up)
  if (s.includes('WITH RECURSIVE up AS') && s.includes('FROM dev_wiki_pages p WHERE p.id = $1')) {
    const id = Number(params[0]);
    const page = store.pages.get(id);
    if (!page) return { rows: [], rowCount: 0 };
    return { rows: [{ createdBy: page.createdBy, space: page.space, restricted: page.adminOnly }], rowCount: 1 };
  }

  // canReadHelpdeskKnowledge
  if (s.includes('helpdesk.knowledge.access') && s.includes('AS allowed')) {
    const uid = Number(params[1]);
    return { rows: [{ allowed: store.helpdeskAllowedUsers.has(uid) }], rowCount: 1 };
  }

  // wikiFactsForViewer
  if (s.includes('AS listed') && s.includes('AS denied') && s.includes('AS "editGrant"')) {
    const id = Number(params[0]);
    const page = store.pages.get(id);
    const matchUser = s.match(/user_id = (\d+)::bigint/);
    const uid = matchUser ? Number(matchUser[1]) : 0;
    const denied = page?.accessMode === 'restricted' && store.deniedWikiForUser.has(`${id}:${uid}`);
    return { rows: [{ listed: page?.accessMode === 'restricted', denied, editGrant: false }], rowCount: 1 };
  }

  // DELETE automatic links (syncWikiLinks)
  if (s.startsWith('DELETE FROM dev_wiki_links') && s.includes("kind IN ('wiki_link', 'mention')")) {
    const acc = Number(params[0]);
    const fromPageId = Number(params[1]);
    const before = store.links.length;
    store.links = store.links.filter(
      (l) => !(l.accountId === acc && l.fromPageId === fromPageId && (l.kind === 'wiki_link' || l.kind === 'mention')),
    );
    return { rows: [], rowCount: before - store.links.length };
  }

  // INSERT page links (syncWikiLinks)
  if (s.startsWith('INSERT INTO dev_wiki_links') && s.includes('to_page_id')) {
    const acc = Number(params[0]);
    const fromPageId = Number(params[1]);
    const targetIds = new Set((params[2] as number[]).map(Number));
    const lowerTitles = new Set((params[3] as string[]).map((t) => t.toLowerCase()));
    let added = 0;
    for (const p of store.pages.values()) {
      if (p.accountId !== acc || p.id === fromPageId) continue;
      if (!targetIds.has(p.id) && !lowerTitles.has(p.title.trim().toLowerCase())) continue;
      const exists = store.links.some(
        (l) => l.accountId === acc && l.fromPageId === fromPageId && l.toPageId === p.id && l.kind === 'wiki_link',
      );
      if (!exists) {
        store.links.push({
          accountId: acc,
          fromPageId,
          toPageId: p.id,
          toRecordId: null,
          kind: 'wiki_link',
          createdAt: new Date(),
        });
        added++;
      }
    }
    return { rows: [], rowCount: added };
  }

  // INSERT automatic record mentions (syncWikiLinks)
  if (s.startsWith('INSERT INTO dev_wiki_links') && s.includes("'mention'")) {
    const acc = Number(params[0]);
    const fromPageId = Number(params[1]);
    const recIds = new Set((params[2] as number[]).map(Number));
    let added = 0;
    for (const r of store.records.values()) {
      if (r.accountId !== acc || r.deletedAt != null || !recIds.has(r.id)) continue;
      const exists = store.links.some(
        (l) => l.accountId === acc && l.fromPageId === fromPageId && l.toRecordId === r.id && l.kind === 'mention',
      );
      if (!exists) {
        store.links.push({
          accountId: acc,
          fromPageId,
          toPageId: null,
          toRecordId: r.id,
          kind: 'mention',
          createdAt: new Date(),
        });
        added++;
      }
    }
    return { rows: [], rowCount: added };
  }

  // INSERT manual record wiki link
  if (s.startsWith('INSERT INTO dev_wiki_links') && s.includes("'manual'")) {
    const acc = Number(params[0]);
    const fromPageId = Number(params[1]);
    const toRecordId = Number(params[2]);
    const exists = store.links.some(
      (l) => l.accountId === acc && l.fromPageId === fromPageId && l.toRecordId === toRecordId && l.kind === 'manual',
    );
    if (!exists) {
      store.links.push({
        accountId: acc,
        fromPageId,
        toPageId: null,
        toRecordId,
        kind: 'manual',
        createdAt: new Date(),
      });
    }
    return { rows: [], rowCount: exists ? 0 : 1 };
  }

  // SELECT page meta after manual insert
  if (s.startsWith('SELECT id AS "pageId", title, kind, space, \'manual\'::text AS "linkKind"')) {
    const pageId = Number(params[0]);
    const acc = Number(params[1]);
    const p = store.pages.get(pageId);
    if (!p || p.accountId !== acc) return { rows: [], rowCount: 0 };
    return {
      rows: [{
        pageId: p.id,
        title: p.title,
        kind: p.kind,
        space: p.space,
        linkKind: 'manual',
        updatedAt: p.updatedAt,
      }],
      rowCount: 1,
    };
  }

  // DELETE manual record wiki link
  if (s.startsWith('DELETE FROM dev_wiki_links') && s.includes("kind = 'manual'")) {
    const acc = Number(params[0]);
    const fromPageId = Number(params[1]);
    const toRecordId = Number(params[2]);
    const before = store.links.length;
    store.links = store.links.filter(
      (l) => !(l.accountId === acc && l.fromPageId === fromPageId && l.toRecordId === toRecordId && l.kind === 'manual'),
    );
    return { rows: [], rowCount: before - store.links.length };
  }

  // SELECT backlinks or record mentions
  if (s.includes('FROM dev_wiki_links l JOIN dev_wiki_pages p')) {
    const acc = Number(params[0]);
    const targetId = Number(params[1]);
    const isRecordQuery = s.includes('l.to_record_id = $2');
    const isManager = !s.includes('closed_wiki');
    const viewerUserId = params[2] != null ? Number(params[2]) : null;

    const byPage = new Map<number, { row: PageRow; link: LinkRow }>();
    for (const l of store.links) {
      if (l.accountId !== acc) continue;
      if (isRecordQuery ? l.toRecordId !== targetId : l.toPageId !== targetId) continue;
      const p = store.pages.get(l.fromPageId);
      if (!p || p.accountId !== acc || p.archivedAt != null) continue;
      if (!isManager) {
        if (p.adminOnly) continue;
        if (p.accessMode === 'restricted' && viewerUserId != null && store.deniedWikiForUser.has(`${p.id}:${viewerUserId}`)) {
          continue;
        }
        if (p.space === 'helpdesk' && (viewerUserId == null || !store.helpdeskAllowedUsers.has(viewerUserId))) {
          continue;
        }
      }
      const prev = byPage.get(p.id);
      if (!prev || (l.kind === 'manual' && prev.link.kind !== 'manual')) {
        byPage.set(p.id, { row: p, link: l });
      }
    }

    const rows = [...byPage.values()].map(({ row, link }) => ({
      pageId: row.id,
      title: row.title,
      kind: row.kind,
      space: row.space,
      linkKind: link.kind,
      updatedAt: row.updatedAt,
    }));
    return { rows, rowCount: rows.length };
  }

  throw new Error(`Unexpected SQL in wiki-links test: ${s}`);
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

vi.mock('../records.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../records.js')>();
  return {
    ...actual,
    recordVisibleTo: mockRecordVisibleTo,
    assertMayChangeTask: mockAssertMayChangeTask,
  };
});

vi.mock('../permissions.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../permissions.js')>();
  return {
    ...actual,
    can: mockCan,
  };
});

vi.mock('../helpdesk/rights.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../helpdesk/rights.js')>();
  return {
    ...actual,
    assertMayHandleTicket: mockAssertMayHandleTicket,
  };
});

import {
  addManualRecordWikiLink,
  extractWikiReferences,
  listPageBacklinks,
  listRecordWikiMentions,
  removeManualRecordWikiLink,
  syncWikiLinks,
} from '../dev/wiki-links.js';
import { wikiRouter } from '../routes/wiki-routes.js';

const ADMIN: Viewer = { userId: 1, role: 'admin', isStaff: true };
const MEMBER: Viewer = { userId: 2, role: 'member', isStaff: true };
const CLIENT: Viewer = { userId: 99, role: 'member', isStaff: false };

function seedPage(over: Partial<PageRow> & { id: number; title: string }): PageRow {
  const row: PageRow = {
    accountId: 7,
    kind: 'page',
    space: 'wiki',
    archivedAt: null,
    adminOnly: false,
    accessMode: 'all',
    createdBy: 1,
    updatedAt: new Date('2026-12-10T10:00:00.000Z'),
    ...over,
  };
  store.pages.set(row.id, row);
  return row;
}

beforeEach(() => {
  store.pages.clear();
  store.records.clear();
  store.links.length = 0;
  store.visibleRecordsForUser.clear();
  store.deniedWikiForUser.clear();
  store.helpdeskAllowedUsers.clear();
  store.canEdit = true;
  store.taskChangeError = null;
  store.ticketHandleError = null;
  mockQuery.mockClear();
  mockRecordVisibleTo.mockClear();
  mockCan.mockClear();
  mockAssertMayChangeTask.mockClear();
  mockAssertMayHandleTicket.mockClear();
});

describe('extractWikiReferences (GitLab #306)', () => {
  it('извлекает [[Page Title]], алиасы, ссылки #view=dev&wiki / article и упоминания записей', () => {
    const html = [
      '<p>См. [[Регламент деплоя]], [[регламент деплоя|повтор]], [[R&amp;D|R&amp;D команда]].</p>',
      '<p>Ссылка <a href="/#view=dev&amp;wiki=42">вики</a> и <a href="/#view=knowledge&amp;article=15">БЗ</a>.</p>',
      '<p>Задача #101, в скобках (#202), <span data-mention="record" data-id="303">#303 Карточка</span>,',
      ' <a data-id="404" data-mention="record">обратный порядок</a> и <a data-record-id="505">AI</a>.</p>',
    ].join('\n');

    const refs = extractWikiReferences(html);

    expect(refs.pageTitles).toEqual(['Регламент деплоя', 'R&D']);
    expect(refs.pageIds).toEqual([42, 15]);
    expect(refs.recordIds.sort((a, b) => a - b)).toEqual([101, 202, 303, 404, 505]);
  });

  it('не даёт ложных срабатываний на цвета CSS, сущности &#160;, telegram#12 и #123abc', () => {
    const html = '<p style="color: #112233">Текст&#160;канал telegram#12 код #123abc и пустая [[]].</p>';
    const refs = extractWikiReferences(html);
    expect(refs).toEqual({ pageTitles: [], pageIds: [], recordIds: [] });
  });

  it('принимает массив WikiBlockInput[] и пропускает блоки досок', () => {
    const blocks: WikiBlockInput[] = [
      { type: 'text', html: '<p>Смотри [[Онбординг]] и #77</p>' },
      { type: 'board', boardId: 9, view: 'summary' },
    ];
    const refs = extractWikiReferences(blocks);
    expect(refs).toEqual({ pageTitles: ['Онбординг'], pageIds: [], recordIds: [77] });
  });
});

describe('syncWikiLinks, listPageBacklinks, record wiki-mentions', () => {
  it('синхронизирует [[links]] и #mentions, исключает self-link и сохраняет ручные связи (manual)', async () => {
    seedPage({ id: 10, title: 'Главная' });
    seedPage({ id: 11, title: 'Регламент деплоя' });
    seedPage({ id: 12, title: 'Архитектура' });
    store.records.set(500, { id: 500, accountId: 7, deletedAt: null });
    store.records.set(501, { id: 501, accountId: 7, deletedAt: '2026-12-01T00:00:00Z' });
    store.visibleRecordsForUser.add('500:2');

    // Ручная связь до автосинхронизации.
    await addManualRecordWikiLink(500, 10, ADMIN);

    // Первый sync: self-link [[Главная]], ссылка на [[регламент деплоя]], #view=dev&wiki=12, #500 и удалённая #501.
    await syncWikiLinks(
      { query: mockQuery as never },
      7,
      10,
      [{ type: 'text', html: '<p>[[Главная]] [[регламент деплоя]] #view=dev&wiki=12 #500 #501 #99999</p>' }],
    );

    const backlinks11 = await listPageBacklinks(11, MEMBER);
    expect(backlinks11.map((b) => b.pageId)).toEqual([10]);
    const backlinks12 = await listPageBacklinks(12, MEMBER);
    expect(backlinks12.map((b) => b.pageId)).toEqual([10]);
    // Self-link не создаётся.
    expect(await listPageBacklinks(10, MEMBER)).toEqual([]);

    // Повторный sync с пустым текстом удаляет автоматические связи, но сохраняет manual!
    await syncWikiLinks({ query: mockQuery as never }, 7, 10, [{ type: 'text', html: '<p>Без ссылок</p>' }]);
    expect(await listPageBacklinks(11, MEMBER)).toEqual([]);
    const mentions500 = await listRecordWikiMentions(500, MEMBER);
    expect(mentions500).toHaveLength(1);
    expect(mentions500[0]).toMatchObject({ pageId: 10, linkKind: 'manual' });
  });

  it('listPageBacklinks скрывает архивные, admin_only, restricted и недоступные helpdesk-страницы', async () => {
    seedPage({ id: 1, title: 'Цель' });
    seedPage({ id: 2, title: 'Открытая', updatedAt: new Date('2026-12-10T12:00:00Z') });
    seedPage({ id: 3, title: 'Архивная', archivedAt: '2026-12-10T11:00:00Z' });
    seedPage({ id: 4, title: 'Секрет админа', adminOnly: true });
    seedPage({ id: 5, title: 'Закрыта списком', accessMode: 'restricted' });
    seedPage({ id: 6, title: 'База поддержки', space: 'helpdesk' });
    store.deniedWikiForUser.add('5:2');

    for (const fromId of [2, 3, 4, 5, 6]) {
      await syncWikiLinks({ query: mockQuery as never }, 7, fromId, [{ type: 'text', html: '[[Цель]]' }]);
    }

    // Участник без доступа к поддержке и списку видит только открытую неархивную страницу.
    const memberLinks = await listPageBacklinks(1, MEMBER);
    expect(memberLinks.map((b) => b.pageId)).toEqual([2]);

    // Админ видит все неархивные (2, 4, 5, 6), архивная 3 исключена.
    const adminLinks = await listPageBacklinks(1, ADMIN);
    expect(adminLinks.map((b) => b.pageId).sort((a, b) => a - b)).toEqual([2, 4, 5, 6]);

    // Внешний пользователь получает 403.
    await expect(listPageBacklinks(1, CLIENT)).rejects.toMatchObject({ status: 403 });
  });

  it('removeManualRecordWikiLink удаляет только manual-связь, не трогая автоматическую mention', async () => {
    seedPage({ id: 10, title: 'Статья' });
    store.records.set(700, { id: 700, accountId: 7, deletedAt: null });

    await syncWikiLinks({ query: mockQuery as never }, 7, 10, [{ type: 'text', html: '<p>Смотри #700</p>' }]);
    await addManualRecordWikiLink(700, 10, ADMIN);

    expect(await removeManualRecordWikiLink(700, 10, ADMIN)).toBe(true);
    // Второй раз manual уже нет.
    expect(await removeManualRecordWikiLink(700, 10, ADMIN)).toBe(false);
    // Но автоматическое упоминание осталось.
    const mentions = await listRecordWikiMentions(700, ADMIN);
    expect(mentions).toHaveLength(1);
    expect(mentions[0]).toMatchObject({ pageId: 10, linkKind: 'mention' });
  });

  it('уважает права доступа к записи и скрытым страницам в wiki-mentions', async () => {
    seedPage({ id: 10, title: 'Открытая' });
    seedPage({ id: 11, title: 'Секрет', adminOnly: true });
    store.records.set(800, { id: 800, accountId: 7, deletedAt: null });
    store.visibleRecordsForUser.add('800:99');

    // Участник не видит запись 800 -> 404.
    await expect(listRecordWikiMentions(800, MEMBER)).rejects.toMatchObject({ status: 404 });
    // Клиент видит запись 800, но не является сотрудником -> пустой массив на чтение, 403 на запись.
    expect(await listRecordWikiMentions(800, CLIENT)).toEqual([]);
    await expect(addManualRecordWikiLink(800, 10, CLIENT)).rejects.toMatchObject({ status: 403 });

    // Участник видит запись, но пытается привязать скрытую страницу 11 -> 404 (не раскрываем её).
    store.visibleRecordsForUser.add('800:2');
    await expect(addManualRecordWikiLink(800, 11, MEMBER)).rejects.toMatchObject({ status: 404 });
  });
});

describe('HTTP маршруты backlinks и wiki-mentions', () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = String(req.headers['x-role'] ?? 'admin');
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

  it('GET /dev/wiki/:id/backlinks и CRUD /records/:id/wiki-mentions работают', async () => {
    seedPage({ id: 30, title: 'Регламент' });
    seedPage({ id: 31, title: 'Обзор' });
    store.records.set(900, { id: 900, accountId: 7, deletedAt: null });

    await syncWikiLinks({ query: mockQuery as never }, 7, 31, [{ type: 'text', html: '<p>[[Регламент]]</p>' }]);

    const blRes = await fetch(`${base}/api/dev/wiki/30/backlinks`);
    expect(blRes.status).toBe(200);
    expect(blRes.headers.get('cache-control')).toBe('private, no-store');
    expect(await blRes.json()).toMatchObject([{ pageId: 31, title: 'Обзор', linkKind: 'wiki_link' }]);

    const postRes = await fetch(`${base}/api/records/900/wiki-mentions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pageId: 30 }),
    });
    expect(postRes.status).toBe(201);
    expect(await postRes.json()).toMatchObject({ pageId: 30, title: 'Регламент', linkKind: 'manual' });

    const listRes = await fetch(`${base}/api/records/900/wiki-mentions`);
    expect(listRes.status).toBe(200);
    expect(await listRes.json()).toMatchObject([{ pageId: 30, linkKind: 'manual' }]);

    const delRes = await fetch(`${base}/api/records/900/wiki-mentions/30`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true });

    const delMissing = await fetch(`${base}/api/records/900/wiki-mentions/30`, { method: 'DELETE' });
    expect(delMissing.status).toBe(404);
  });

  it('POST и DELETE /records/:id/wiki-mentions проверяют can(edit), assertMayChangeTask и assertMayHandleTicket (#520)', async () => {
    seedPage({ id: 40, title: 'Статья' });
    store.records.set(950, { id: 950, accountId: 7, deletedAt: null, typeKey: 'ticket' });
    store.visibleRecordsForUser.add('950:2');

    // Создаём ручную связь под админом, чтобы проверить отказ на DELETE тоже.
    await addManualRecordWikiLink(950, 40, ADMIN);

    const memberHeaders = { 'content-type': 'application/json', 'x-role': 'member', 'x-user': '2' };

    // 1. Запрет редактирования типа (can(..., 'edit') = false) → 403 на POST и DELETE.
    store.canEdit = false;
    expect((await fetch(`${base}/api/records/950/wiki-mentions`, {
      method: 'POST', headers: memberHeaders, body: JSON.stringify({ pageId: 40 }),
    })).status).toBe(403);
    expect((await fetch(`${base}/api/records/950/wiki-mentions/40`, {
      method: 'DELETE', headers: memberHeaders,
    })).status).toBe(403);
    expect(mockCan).toHaveBeenCalledWith('ticket', 'member', 'edit');

    // 2. Отказ assertMayChangeTask (наблюдатель-аудитор или чужая задача) → 403 на POST и DELETE.
    store.canEdit = true;
    store.taskChangeError = 'Роль «наблюдатель» на этой записи — доступно только чтение';
    expect((await fetch(`${base}/api/records/950/wiki-mentions`, {
      method: 'POST', headers: memberHeaders, body: JSON.stringify({ pageId: 40 }),
    })).status).toBe(403);
    expect((await fetch(`${base}/api/records/950/wiki-mentions/40`, {
      method: 'DELETE', headers: memberHeaders,
    })).status).toBe(403);
    expect(mockAssertMayChangeTask).toHaveBeenCalledWith(950, 2);

    // 3. Отказ assertMayHandleTicket (обращение ведёт другой оператор) → 403 на POST и DELETE.
    store.taskChangeError = null;
    store.ticketHandleError = 'Обращение ведёт другой сотрудник';
    expect((await fetch(`${base}/api/records/950/wiki-mentions`, {
      method: 'POST', headers: memberHeaders, body: JSON.stringify({ pageId: 40 }),
    })).status).toBe(403);
    expect((await fetch(`${base}/api/records/950/wiki-mentions/40`, {
      method: 'DELETE', headers: memberHeaders,
    })).status).toBe(403);
    expect(mockAssertMayHandleTicket).toHaveBeenCalledWith(950, { userId: 2, role: 'member' });

    // Связь осталась нетронутой.
    expect(await listRecordWikiMentions(950, ADMIN)).toHaveLength(1);
  });
});
