import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { Viewer } from '../records.js';

const mockQuery = vi.hoisted(() => vi.fn());
const mockCanReadHelpdesk = vi.hoisted(() => vi.fn());

vi.mock('../db.js', () => ({
  pool: { query: mockQuery },
  tx: async <T>(fn: (c: { query: typeof mockQuery }) => Promise<T>): Promise<T> => fn({ query: mockQuery }),
}));

vi.mock('../metamodel.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../metamodel.js')>()),
  accountId: vi.fn(async () => 7),
}));

vi.mock('../helpdesk/knowledge-access.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../helpdesk/knowledge-access.js')>();
  return {
    ...actual,
    canReadHelpdeskKnowledge: mockCanReadHelpdesk,
  };
});

import { buildWikiSearchSql, normalizeWikiSnippet, searchWikiPages } from '../dev/wiki-search.js';
import { wikiRouter } from '../routes/wiki-routes.js';

const MEMBER: Viewer = { userId: 2, role: 'member', isStaff: true };
const ADMIN: Viewer = { userId: 1, role: 'admin', isStaff: true };
const CLIENT: Viewer = { userId: 99, role: 'member', isStaff: false };

beforeEach(() => {
  mockQuery.mockReset();
  mockCanReadHelpdesk.mockReset();
});

describe('buildWikiSearchSql (GitLab #307)', () => {
  it('строит FTS-запрос с websearch_to_tsquery, ts_rank, ts_headline и ILIKE-фолбэком с экранированием', () => {
    const { sql, params } = buildWikiSearchSql({
      acc: 7,
      q: '100%_регламент',
      viewer: MEMBER,
      space: 'wiki',
    });

    expect(sql).toContain("websearch_to_tsquery('russian', $2)");
    expect(sql).toContain('p.search_vector @@ q.tsq');
    expect(sql).toContain('ts_rank(p.search_vector, q.tsq)');
    expect(sql).toContain('ts_headline(');
    expect(sql).toContain('public.dev_wiki_blocks_plain_text(p.blocks)');
    expect(sql).toContain("p.title ILIKE '%' || $3 || '%'");
    // Для участника проверяется видимость веток (admin_only + access_mode).
    expect(sql).toContain('closed_wiki');
    expect(sql).toContain('wiki_denied');
    // В параметрах: $2 — сырой запрос для FTS, $3 — экранированный для ILIKE.
    expect(params).toEqual([7, '100%_регламент', '100\\%\\_регламент', 'wiki']);
  });

  it('для helpdesk добавляет helpdeskTeamAccessSql для участника и пропускает для администратора', () => {
    const memberBuilt = buildWikiSearchSql({ acc: 7, q: 'vpn', viewer: MEMBER, space: 'helpdesk' });
    expect(memberBuilt.sql).toContain('helpdesk.knowledge.access');
    expect(memberBuilt.params).toEqual([7, 'vpn', 'vpn', 'helpdesk', MEMBER.userId]);

    const adminBuilt = buildWikiSearchSql({ acc: 7, q: 'vpn', viewer: ADMIN, space: 'helpdesk' });
    expect(adminBuilt.sql).not.toContain('helpdesk.knowledge.access');
    expect(adminBuilt.sql).not.toContain('closed_wiki');
    expect(adminBuilt.params).toEqual([7, 'vpn', 'vpn', 'helpdesk']);
  });
});

describe('normalizeWikiSnippet', () => {
  it('убирает теги ts_headline и сжимает пробелы', () => {
    expect(normalizeWikiSnippet('  Настройка <mark>VPN</mark>\n  для   сотрудников  ')).toBe(
      'Настройка VPN для сотрудников',
    );
    expect(normalizeWikiSnippet('   ')).toBeNull();
    expect(normalizeWikiSnippet(null)).toBeNull();
  });
});

describe('searchWikiPages — права на пространства wiki и helpdesk', () => {
  it('не обращается к базе для пустого запроса и для внешнего пользователя', async () => {
    expect(await searchWikiPages('   ', ADMIN, 'all')).toEqual([]);
    expect(await searchWikiPages('регламент', CLIENT, 'all')).toEqual([]);
    expect(mockQuery).not.toHaveBeenCalled();
    expect(mockCanReadHelpdesk).not.toHaveBeenCalled();
  });

  it('space=all для участника БЕЗ доступа к поддержке ищет только в wiki и не трогает helpdesk', async () => {
    mockCanReadHelpdesk.mockResolvedValue(false);
    mockQuery.mockResolvedValueOnce({
      rows: [
        { id: 10, title: 'Регламент', kind: 'page', space: 'wiki', matchedIn: 'title', snippet: '<mark>Регламент</mark> деплоя' },
      ],
    });

    const hits = await searchWikiPages('регламент', MEMBER, 'all');

    expect(mockCanReadHelpdesk).toHaveBeenCalledWith(MEMBER, 7);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery.mock.calls[0]?.[1]).toEqual([7, 'регламент', 'регламент', 'wiki']);
    expect(hits).toEqual([
      { id: 10, title: 'Регламент', kind: 'page', space: 'wiki', matchedIn: 'title', snippet: 'Регламент деплоя' },
    ]);
  });

  it('space=all для участника С доступом к поддержке возвращает обе группы с полем space', async () => {
    mockCanReadHelpdesk.mockResolvedValue(true);
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          { id: 10, title: 'VPN компании', kind: 'page', space: 'wiki', matchedIn: 'title', snippet: null },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          { id: 25, title: 'Сброс VPN клиенту', kind: 'page', space: 'helpdesk', matchedIn: 'text', snippet: 'Инструкция <mark>VPN</mark>' },
        ],
      });

    const hits = await searchWikiPages('vpn', MEMBER, 'all');

    expect(mockQuery).toHaveBeenCalledTimes(2);
    expect(hits).toEqual([
      { id: 10, title: 'VPN компании', kind: 'page', space: 'wiki', matchedIn: 'title', snippet: null },
      { id: 25, title: 'Сброс VPN клиенту', kind: 'page', space: 'helpdesk', matchedIn: 'text', snippet: 'Инструкция VPN' },
    ]);
  });

  it('space=helpdesk для участника без доступа отдаёт пустой список до запроса в dev_wiki_pages', async () => {
    mockCanReadHelpdesk.mockResolvedValue(false);

    const hits = await searchWikiPages('vpn', MEMBER, 'helpdesk');

    expect(hits).toEqual([]);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('space=all для администратора запрашивает оба пространства без вызова canReadHelpdeskKnowledge', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: 1, title: 'A', kind: 'page', space: 'wiki', matchedIn: 'title', snippet: null }] })
      .mockResolvedValueOnce({ rows: [{ id: 2, title: 'B', kind: 'page', space: 'helpdesk', matchedIn: 'title', snippet: null }] });

    const hits = await searchWikiPages('test', ADMIN, 'all');

    expect(mockCanReadHelpdesk).not.toHaveBeenCalled();
    expect(hits.map((h) => `${h.space}:${h.id}`)).toEqual(['wiki:1', 'helpdesk:2']);
  });
});

describe('HTTP GET /api/dev/wiki/search', () => {
  const app = express();
  app.use((req, _res, next) => {
    req.auth = { userId: 1, accountId: 7, role: 'admin', login: 'admin', isStaff: true } as never;
    next();
  });
  app.use('/api', wikiRouter);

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

  it('не перехватывается маршрутом /dev/wiki/:id и возвращает результаты с Cache-Control', async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [
        { id: 3, title: 'Регламент', kind: 'page', space: 'wiki', matchedIn: 'title', snippet: 'Порядок <mark>регламент</mark>' },
      ],
    });

    const res = await fetch(`${base}/api/dev/wiki/search?q=%D1%80%D0%B5%D0%B3%D0%BB%D0%B0%D0%BC%D0%B5%D0%BD%D1%82&space=wiki`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.json()).toEqual([
      { id: 3, title: 'Регламент', kind: 'page', space: 'wiki', matchedIn: 'title', snippet: 'Порядок регламент' },
    ]);
  });
});
