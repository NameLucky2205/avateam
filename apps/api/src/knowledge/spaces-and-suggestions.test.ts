import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  txQuery: vi.fn(),
  accountId: vi.fn(),
  canReadHelpdeskKnowledge: vi.fn(),
  recordVisibleTo: vi.fn(),
  readScopeOf: vi.fn(),
  assertWikiReadable: vi.fn(),
  notifyMany: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: async <T>(fn: (client: { query: typeof mocks.txQuery }) => Promise<T>): Promise<T> =>
    fn({ query: mocks.txQuery }),
}));

vi.mock('../metamodel.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../metamodel.js')>()),
  accountId: mocks.accountId,
}));

vi.mock('../helpdesk/knowledge-access.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../helpdesk/knowledge-access.js')>();
  return {
    ...actual,
    canReadHelpdeskKnowledge: mocks.canReadHelpdeskKnowledge,
  };
});

vi.mock('../records.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../records.js')>()),
  recordVisibleTo: mocks.recordVisibleTo,
}));

vi.mock('../dev/project-access.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../dev/project-access.js')>()),
  readScopeOf: mocks.readScopeOf,
}));

vi.mock('../dev/wiki-access.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dev/wiki-access.js')>();
  return {
    ...actual,
    assertWikiReadable: mocks.assertWikiReadable,
  };
});

vi.mock('../notifications.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../notifications.js')>()),
  notifyMany: mocks.notifyMany,
}));

import { listKnowledgeSpaces } from './spaces.js';
import {
  buildTicketSuggestionsSql,
  createKbArticleRequest,
  extractTicketSearchKeywords,
  getKbUsageStats,
  getTicketKbSuggestions,
  listKbArticleRequests,
  recordKbSearchMiss,
  recordTicketArticleEvent,
  requestTicketAccessSql,
} from './ticket-suggestions.js';

const ADMIN: Viewer = { userId: 1, role: 'admin', isStaff: true };
const MEMBER: Viewer = { userId: 2, role: 'member', isStaff: true };
const CLIENT: Viewer = { userId: 99, role: 'member', isStaff: false };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.accountId.mockResolvedValue(7);
  mocks.canReadHelpdeskKnowledge.mockResolvedValue(false);
  mocks.recordVisibleTo.mockResolvedValue(true);
  mocks.readScopeOf.mockResolvedValue({ hiddenIds: [] });
  mocks.assertWikiReadable.mockResolvedValue({ createdBy: 1, restricted: false, space: 'helpdesk' });
  mocks.notifyMany.mockResolvedValue(undefined);
});

describe('listKnowledgeSpaces (#305)', () => {
  it('внешней учётке (!isStaff) возвращает 403 до обращения в БД', async () => {
    await expect(listKnowledgeSpaces(CLIENT)).rejects.toMatchObject({ status: 403 });
    expect(mocks.accountId).not.toHaveBeenCalled();
    expect(mocks.canReadHelpdeskKnowledge).not.toHaveBeenCalled();
  });

  it('сотруднику без команды поддержки открывает только «Компания» (wiki)', async () => {
    mocks.canReadHelpdeskKnowledge.mockResolvedValue(false);
    const res = await listKnowledgeSpaces(MEMBER);
    expect(res).toEqual({
      spaces: [
        { key: 'wiki', label: 'Компания', canRead: true, canManage: false },
        { key: 'helpdesk', label: 'Поддержка', canRead: false, canManage: false },
      ],
    });
  });

  it('оператору поддержки открывает оба пространства на чтение без прав управления', async () => {
    mocks.canReadHelpdeskKnowledge.mockResolvedValue(true);
    const res = await listKnowledgeSpaces(MEMBER);
    expect(res).toEqual({
      spaces: [
        { key: 'wiki', label: 'Компания', canRead: true, canManage: false },
        { key: 'helpdesk', label: 'Поддержка', canRead: true, canManage: false },
      ],
    });
  });

  it('администратору открывает оба пространства на чтение и управление', async () => {
    mocks.canReadHelpdeskKnowledge.mockResolvedValue(true);
    const res = await listKnowledgeSpaces(ADMIN);
    expect(res).toEqual({
      spaces: [
        { key: 'wiki', label: 'Компания', canRead: true, canManage: true },
        { key: 'helpdesk', label: 'Поддержка', canRead: true, canManage: true },
      ],
    });
  });
});

describe('extractTicketSearchKeywords & buildTicketSuggestionsSql (#308)', () => {
  it('извлекает значимые слова из темы и сообщения клиента, отбрасывая приветствия, HTML и URL', () => {
    const words = extractTicketSearchKeywords(
      'Не работает ЭЦП в браузере',
      '<p>Добрый день! Помогите, при подписании https://example.test ошибка КриптоПро CSP.</p>',
    );
    expect(words).toContain('работает');
    expect(words).toContain('эцп');
    expect(words).toContain('браузере');
    expect(words).toContain('криптопро');
    expect(words).not.toContain('добрый');
    expect(words).not.toContain('день');
    expect(words).not.toContain('помогите');
    expect(words).not.toContain('https');
  });

  it('строит параметризованный FTS-запрос по пространству helpdesk с team access и wikiVisibleSql', () => {
    const built = buildTicketSuggestionsSql({
      acc: 7,
      keywords: ['эцп', 'криптопро'],
      viewer: MEMBER,
      limit: 5,
    });
    expect(built.sql).toContain("p.space = 'helpdesk'");
    expect(built.sql).toContain("plainto_tsquery('russian', t.word)");
    expect(built.sql).toContain('ts_rank(p.search_vector, q.tsq)');
    expect(built.sql).toContain('ts_headline(');
    expect(built.sql).toContain('helpdesk.knowledge.access');
    expect(built.sql).toContain('closed_wiki');
    expect(built.params).toEqual([7, ['эцп', 'криптопро'], ['%эцп%', '%криптопро%'], MEMBER.userId]);
  });
});

describe('getTicketKbSuggestions & аналитика (#308)', () => {
  it('отказывает внешнему пользователю и сотруднику без доступа к поддержке (403)', async () => {
    await expect(getTicketKbSuggestions(100, CLIENT)).rejects.toMatchObject({ status: 403 });
    mocks.canReadHelpdeskKnowledge.mockResolvedValue(false);
    await expect(getTicketKbSuggestions(100, MEMBER)).rejects.toMatchObject({ status: 403 });
  });

  it('возвращает 404 если обращение не видно пользователю', async () => {
    mocks.canReadHelpdeskKnowledge.mockResolvedValue(true);
    mocks.recordVisibleTo.mockResolvedValue(false);
    await expect(getTicketKbSuggestions(100, MEMBER)).rejects.toMatchObject({ status: 404 });
  });

  it('возвращает подсказки статей из helpdesk по теме и последнему сообщению клиента', async () => {
    mocks.canReadHelpdeskKnowledge.mockResolvedValue(true);
    mocks.query
      .mockResolvedValueOnce({ rows: [{ title: 'Настройка ЭЦП' }] })
      .mockResolvedValueOnce({ rows: [{ text: 'Выдаёт ошибку КриптоПро при входе' }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: '25',
            title: 'Установка КриптоПро и ЭЦП',
            matchedIn: 'title',
            rank: 0.75,
            snippet: 'Установите <mark>КриптоПро</mark> CSP и плагин',
          },
        ],
      });

    const res = await getTicketKbSuggestions(100, MEMBER);
    expect(res.ticketId).toBe(100);
    expect(res.query).toContain('настройка');
    expect(res.query).toContain('криптопро');
    expect(res.items).toEqual([
      {
        id: 25,
        title: 'Установка КриптоПро и ЭЦП',
        space: 'helpdesk',
        matchedIn: 'title',
        snippet: 'Установите КриптоПро CSP и плагин',
        rank: 0.75,
      },
    ]);
  });

  it('записывает событие использования статьи с проверкой доступа к статье и обращению', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{ id: '1', ticket_id: '100', page_id: '25', action: 'insert_link', created_at: '2026-12-16T05:00:00.000Z' }],
    });
    const ev = await recordTicketArticleEvent({ ticketId: 100, pageId: 25, action: 'insert_link' }, MEMBER);
    expect(mocks.assertWikiReadable).toHaveBeenCalledWith(25, MEMBER);
    expect(mocks.recordVisibleTo).toHaveBeenCalledWith(100, MEMBER);
    expect(ev).toMatchObject({ id: 1, ticketId: 100, pageId: 25, action: 'insert_link' });
  });

  it('фиксирует нулевой поиск и проверяет доступ к пространству helpdesk', async () => {
    mocks.canReadHelpdeskKnowledge.mockResolvedValue(false);
    await expect(
      recordKbSearchMiss({ query: 'ошибка 502', space: 'helpdesk', source: 'ticket_drawer' }, MEMBER),
    ).rejects.toMatchObject({ status: 403 });

    mocks.canReadHelpdeskKnowledge.mockResolvedValue(true);
    mocks.query.mockResolvedValueOnce({
      rows: [{ id: '9', query: 'ошибка 502', space: 'helpdesk', source: 'ticket_drawer', ticket_id: '100', created_at: '2026-12-16T05:00:00.000Z' }],
    });
    const miss = await recordKbSearchMiss(
      { query: 'ошибка 502', space: 'helpdesk', source: 'ticket_drawer', ticketId: 100 },
      MEMBER,
    );
    expect(miss).toMatchObject({ id: 9, query: 'ошибка 502', space: 'helpdesk', source: 'ticket_drawer', ticketId: 100 });
  });

  it('создаёт запрос «Статьи нет — запросить» и уведомляет редакторов через notifyMany', async () => {
    mocks.canReadHelpdeskKnowledge.mockResolvedValue(true);
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: '15' }] })
      .mockResolvedValueOnce({ rows: [{ id: '1' }, { id: '3' }] });
    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: '15',
        ticketId: '100',
        userId: '2',
        userName: 'Оператор',
        space: 'helpdesk',
        topic: 'Настройка нового принтера',
        details: 'Клиент просит инструкцию',
        status: 'open',
        resolvedPageId: null,
        createdAt: '2026-12-16T05:00:00.000Z',
        updatedAt: '2026-12-16T05:00:00.000Z',
      }],
    });

    const created = await createKbArticleRequest(
      { topic: 'Настройка нового принтера', details: 'Клиент просит инструкцию', ticketId: 100, space: 'helpdesk' },
      MEMBER,
    );

    expect(created).toMatchObject({ id: 15, topic: 'Настройка нового принтера', space: 'helpdesk', status: 'open' });
    expect(mocks.notifyMany).toHaveBeenCalledWith(
      7,
      [1, 3],
      'kb_article_requested',
      expect.stringContaining('Настройка нового принтера'),
      100,
      expect.any(Object),
    );
  });

  it('ограничивает выдачу запросов и аналитики только доступными пользователю пространствами', async () => {
    mocks.canReadHelpdeskKnowledge.mockResolvedValue(false);
    await expect(listKbArticleRequests(MEMBER, { space: 'helpdesk' })).rejects.toMatchObject({ status: 403 });
    await expect(getKbUsageStats(MEMBER, { space: 'helpdesk' })).rejects.toMatchObject({ status: 403 });

    mocks.query
      .mockResolvedValueOnce({ rows: [] }) // topArticles
      .mockResolvedValueOnce({ rows: [] }) // topMisses
      .mockResolvedValueOnce({ rows: [{ count: '0' }] }) // openRequestsCount
      .mockResolvedValueOnce({ rows: [] }); // recentRequests

    const stats = await getKbUsageStats(MEMBER, { space: 'all', days: 14 });
    expect(stats.days).toBe(14);
    expect(mocks.query.mock.calls[0]?.[1]).toContain('wiki');
  });

  it('фильтрует listKbArticleRequests и getKbUsageStats через recordReadScopeSql, когда ticket_id IS NOT NULL (#598)', async () => {
    mocks.canReadHelpdeskKnowledge.mockResolvedValue(true);
    mocks.readScopeOf.mockResolvedValue({ hiddenIds: [501, 502] });
    mocks.query.mockResolvedValueOnce({ rows: [] });

    await listKbArticleRequests(ADMIN, { space: 'helpdesk' });
    const [reqSql, reqParams] = mocks.query.mock.calls[0] as [string, unknown[]];
    expect(reqSql).toContain('req.ticket_id IS NULL OR EXISTS');
    expect(reqSql).toContain('FROM records r');
    expect(reqSql).toContain('r.deleted_at IS NULL');
    expect(reqSql).toContain('NOT (r.id = ANY(');
    expect(reqSql).toContain("read_perm.role='admin' AND NOT read_perm.can_view");
    expect(reqParams).toContainEqual([501, 502]);

    mocks.query.mockClear();
    mocks.readScopeOf.mockResolvedValue({ hiddenIds: [777], memberProjectIds: [12] });
    mocks.query
      .mockResolvedValueOnce({ rows: [] }) // topArticles
      .mockResolvedValueOnce({ rows: [] }) // topMisses
      .mockResolvedValueOnce({ rows: [{ count: '2' }] }) // openRequestsCount
      .mockResolvedValueOnce({ rows: [] }); // recentRequests

    const stats = await getKbUsageStats(MEMBER, { space: 'helpdesk', days: 30 });
    expect(stats.openRequestsCount).toBe(2);

    const [missSql, missParams] = mocks.query.mock.calls[1] as [string, unknown[]];
    expect(missSql).toContain('m.ticket_id IS NULL OR EXISTS');
    expect(missSql).toContain('COALESCE(read_perm.can_view, true)');
    expect(missParams).toContainEqual([777]);

    const [countSql, countParams] = mocks.query.mock.calls[2] as [string, unknown[]];
    expect(countSql).toContain('req.ticket_id IS NULL OR EXISTS');
    expect(countSql).toContain('COALESCE(read_perm.can_view, true)');
    expect(countParams).toContainEqual([777]);

    const [recentSql, recentParams] = mocks.query.mock.calls[3] as [string, unknown[]];
    expect(recentSql).toContain('req.ticket_id IS NULL OR EXISTS');
    expect(recentSql).toContain('COALESCE(read_perm.can_view, true)');
    expect(recentParams).toContainEqual([777]);

    // Прямая проверка хелпера requestTicketAccessSql для самостоятельных запросов (ticket_id IS NULL) и привязанных к обращению.
    const helperParams: unknown[] = [];
    const clause = requestTicketAccessSql(ADMIN, helperParams, { hiddenIds: [888] });
    expect(clause).toContain('req.ticket_id IS NULL OR EXISTS');
    expect(clause).toContain('r.deleted_at IS NULL');
    expect(helperParams).toContainEqual([888]);
  });
});
