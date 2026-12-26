// Интеграционные тесты миграции 0361 (RLS/FORCE RLS + avateam_app),
// пространств БЗ (#305), автоподсказки статей по обращениям и FTS в MCP wiki_search (#308).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bypassConnect, pool } from '../src/db.js';
import { createPage } from '../src/dev/wiki.js';
import { setHelpdeskKnowledgeAccess } from '../src/helpdesk/knowledge-access.js';
import { listKnowledgeSpaces } from '../src/knowledge/spaces.js';
import {
  createKbArticleRequest,
  getKbUsageStats,
  getTicketKbSuggestions,
  recordKbSearchMiss,
  recordTicketArticleEvent,
} from '../src/knowledge/ticket-suggestions.js';
import { findTool } from '../src/mcp/tools.js';
import { accountId } from '../src/metamodel.js';
import type { Viewer } from '../src/records.js';
import { testActorId } from './task-fixture.js';

const SLOW = { timeout: 60_000 };
const MARK = `KB305308${Date.now()}`;
const ACCESS_KEY = 'helpdesk.knowledge.access';

let acc: number;
let teamId: number;
let manager: Viewer;
let support: Viewer;
let regularMember: Viewer;
let clientViewer: Viewer;
let previousSetting: { value: unknown; updated_at: Date } | undefined;
let createdTicketId: number | null = null;

async function createUser(suffix: string, kind: 'staff' | 'client' = 'staff'): Promise<Viewer> {
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO users (account_id, login, name, role, kind, status)
     VALUES ($1, $2, $2, 'member', $3, 'active') RETURNING id`,
    [acc, `${MARK}-${suffix}`, kind],
  );
  return { userId: Number(rows[0]!.id), role: 'member', isStaff: kind === 'staff' };
}

beforeAll(async () => {
  acc = await accountId();
  manager = { userId: await testActorId(), role: 'owner', isStaff: true };
  support = await createUser('support', 'staff');
  regularMember = await createUser('member', 'staff');
  clientViewer = await createUser('client', 'client');

  previousSetting = (await pool.query<{ value: unknown; updated_at: Date }>(
    'SELECT value, updated_at FROM account_settings WHERE account_id = $1 AND key = $2',
    [acc, ACCESS_KEY],
  )).rows[0];

  teamId = Number((await pool.query<{ id: number }>(
    'INSERT INTO teams (account_id, name) VALUES ($1, $2) RETURNING id',
    [acc, MARK],
  )).rows[0]!.id);
  await pool.query('INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)', [teamId, support.userId]);
  await setHelpdeskKnowledgeAccess(manager, [teamId]);
}, 60_000);

afterAll(async () => {
  if (acc == null) return;
  await pool.query('DELETE FROM kb_ticket_article_events WHERE account_id = $1 AND ticket_id = $2', [acc, createdTicketId]);
  await pool.query('DELETE FROM kb_search_misses WHERE account_id = $1 AND query LIKE $2', [acc, `%${MARK}%`]);
  await pool.query('DELETE FROM kb_article_requests WHERE account_id = $1 AND topic LIKE $2', [acc, `%${MARK}%`]);
  await pool.query('DELETE FROM notifications WHERE account_id = $1 AND text LIKE $2', [acc, `%${MARK}%`]);
  if (createdTicketId != null) {
    await pool.query('DELETE FROM record_actions WHERE record_id = $1', [createdTicketId]);
    await pool.query('DELETE FROM records WHERE account_id = $1 AND id = $2', [acc, createdTicketId]);
  }
  await pool.query('DELETE FROM dev_wiki_pages WHERE account_id = $1 AND title LIKE $2', [acc, `${MARK}%`]);
  if (previousSetting) {
    await pool.query(
      'UPDATE account_settings SET value = $3::jsonb, updated_at = $4 WHERE account_id = $1 AND key = $2',
      [acc, ACCESS_KEY, JSON.stringify(previousSetting.value), previousSetting.updated_at],
    );
  } else {
    await pool.query('DELETE FROM account_settings WHERE account_id = $1 AND key = $2', [acc, ACCESS_KEY]);
  }
  if (teamId != null) await pool.query('DELETE FROM teams WHERE account_id = $1 AND id = $2', [acc, teamId]);
  await pool.query('DELETE FROM users WHERE account_id = $1 AND login LIKE $2', [acc, `${MARK}-%`]);
  await pool.end();
}, 60_000);

describe('миграция 0361: RLS + FORCE RLS + гранты avateam_app', () => {
  it('изолирует kb_ticket_article_events, kb_search_misses и kb_article_requests между аккаунтами', SLOW, async () => {
    const c = await bypassConnect();
    try {
      await c.query('BEGIN');
      const tables = ['kb_ticket_article_events', 'kb_search_misses', 'kb_article_requests'];
      const rlsRows = (await c.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
          ORDER BY c.relname`,
        [tables],
      )).rows;
      expect(rlsRows).toEqual(tables.sort().map((relname) => ({
        relname,
        relrowsecurity: true,
        relforcerowsecurity: true,
      })));

      const accRows = (await c.query<{ id: string }>(
        "INSERT INTO accounts (name) VALUES ('KB0361 A'), ('KB0361 B') RETURNING id",
      )).rows.map((r) => Number(r.id));
      const [accA, accB] = accRows as [number, number];

      await c.query(
        "INSERT INTO kb_search_misses (account_id, space, source, query) VALUES ($1, 'helpdesk', 'kb', 'miss A'), ($2, 'helpdesk', 'kb', 'miss B')",
        [accA, accB],
      );
      await c.query(
        "INSERT INTO kb_article_requests (account_id, space, topic) VALUES ($1, 'helpdesk', 'topic A'), ($2, 'helpdesk', 'topic B')",
        [accA, accB],
      );

      await c.query('SET LOCAL ROLE avateam_app');
      await c.query("SELECT set_config('app.current_account', $1, true)", [String(accA)]);

      const missesA = (await c.query<{ query: string }>('SELECT query FROM kb_search_misses')).rows;
      expect(missesA).toEqual([{ query: 'miss A' }]);

      const reqsA = (await c.query<{ topic: string }>('SELECT topic FROM kb_article_requests')).rows;
      expect(reqsA).toEqual([{ topic: 'topic A' }]);

      // Вставка в чужой аккаунт должна падать по RLS (42501).
      await c.query('SAVEPOINT deny_cross_account_miss');
      await expect(
        c.query("INSERT INTO kb_search_misses (account_id, space, source, query) VALUES ($1, 'wiki', 'kb', 'evil')", [accB]),
      ).rejects.toMatchObject({ code: '42501' });
      await c.query('ROLLBACK TO SAVEPOINT deny_cross_account_miss');

      await c.query('SAVEPOINT deny_cross_account_req');
      await expect(
        c.query("INSERT INTO kb_article_requests (account_id, space, topic) VALUES ($1, 'wiki', 'evil topic')", [accB]),
      ).rejects.toMatchObject({ code: '42501' });
      await c.query('ROLLBACK TO SAVEPOINT deny_cross_account_req');

      // Вставка в свой аккаунт от avateam_app (проверка table + sequence grants).
      const inserted = await c.query<{ id: string }>(
        "INSERT INTO kb_search_misses (account_id, space, source, query) VALUES ($1, 'wiki', 'mcp', 'own miss') RETURNING id",
        [accA],
      );
      expect(Number(inserted.rows[0]?.id)).toBeGreaterThan(0);

      // Пустой app.current_account не видит ничего.
      await c.query("SELECT set_config('app.current_account', '', true)");
      expect((await c.query('SELECT id FROM kb_search_misses')).rows).toEqual([]);
      expect((await c.query('SELECT id FROM kb_article_requests')).rows).toEqual([]);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});

describe('пространства БЗ (#305), подсказки обращений и MCP FTS (#308) на реальной БД', () => {
  it('разделяет пространства, подсказывает статьи helpdesk через FTS и работает в MCP wiki_search', SLOW, async () => {
    // 1. Проверка /api/knowledge/spaces (listKnowledgeSpaces).
    await expect(listKnowledgeSpaces(clientViewer)).rejects.toMatchObject({ status: 403 });
    expect(await listKnowledgeSpaces(regularMember)).toEqual({
      spaces: [
        { key: 'wiki', label: 'Компания', canRead: true, canManage: false },
        { key: 'helpdesk', label: 'Поддержка', canRead: false, canManage: false },
      ],
    });
    expect(await listKnowledgeSpaces(support)).toEqual({
      spaces: [
        { key: 'wiki', label: 'Компания', canRead: true, canManage: false },
        { key: 'helpdesk', label: 'Поддержка', canRead: true, canManage: false },
      ],
    });
    expect(await listKnowledgeSpaces(manager)).toEqual({
      spaces: [
        { key: 'wiki', label: 'Компания', canRead: true, canManage: true },
        { key: 'helpdesk', label: 'Поддержка', canRead: true, canManage: true },
      ],
    });

    // 2. Создаём статьи в обоих пространствах.
    const helpdeskPage = await createPage({
      title: `${MARK} Настройка сертификата КриптоПро`,
      blocks: [{ type: 'text', html: '<p>Установите плагин браузера и переустановите сертификат ЭЦП.</p>' }],
      space: 'helpdesk',
    }, manager);
    const companyPage = await createPage({
      title: `${MARK} Внутренний регламент дежурств`,
      blocks: [{ type: 'text', html: '<p>График дежурств согласуется с тимлидом до пятницы.</p>' }],
      space: 'wiki',
    }, manager);

    // 3. Создаём реальное обращение и входящее сообщение клиента.
    const ticketType = (await pool.query<{ id: string }>(
      "SELECT id FROM object_types WHERE account_id = $1 AND key = 'ticket' LIMIT 1",
      [acc],
    )).rows[0];
    expect(ticketType).toBeDefined();

    createdTicketId = Number((await pool.query<{ id: string }>(
      `INSERT INTO records (account_id, object_type_id, title, author_id, team_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [acc, Number(ticketType!.id), `${MARK} Ошибка сертификатов при подписании`, manager.userId, teamId],
    )).rows[0]!.id);

    await pool.query(
      `INSERT INTO record_actions (record_id, type, direction, text, is_hidden)
       VALUES ($1, 'email', 'in', $2, false)`,
      [createdTicketId, 'Добрый день! Не подписывается документ через КриптоПро в браузере.'],
    );

    // 4. Автоподсказка статей: оператор поддержки получает FTS-подсказку, участник без доступа — 403.
    await expect(getTicketKbSuggestions(createdTicketId, regularMember)).rejects.toMatchObject({ status: 403 });
    const suggestions = await getTicketKbSuggestions(createdTicketId, support);
    expect(suggestions.ticketId).toBe(createdTicketId);
    expect(suggestions.items.some((i) => i.id === helpdeskPage.id)).toBe(true);
    // Статья из пространства компании не должна попадать в подсказки поддержки.
    expect(suggestions.items.some((i) => i.id === companyPage.id)).toBe(false);

    // 5. Учёт событий, нулевой поиск, запрос статьи и сводная аналитика.
    const ev = await recordTicketArticleEvent(
      { ticketId: createdTicketId, pageId: helpdeskPage.id, action: 'insert_link' },
      support,
    );
    expect(ev.action).toBe('insert_link');

    const miss = await recordKbSearchMiss(
      { query: `${MARK} отсутствующий запрос`, space: 'helpdesk', source: 'ticket_drawer', ticketId: createdTicketId },
      support,
    );
    expect(miss.query).toContain(MARK);

    const reqItem = await createKbArticleRequest(
      { topic: `${MARK} Инструкция по новому сканеру`, details: 'Нужны шаги установки', ticketId: createdTicketId, space: 'helpdesk' },
      support,
    );
    expect(reqItem.status).toBe('open');

    const stats = await getKbUsageStats(manager, { days: 7, space: 'helpdesk' });
    expect(stats.topArticles.some((a) => a.pageId === helpdeskPage.id && a.insertLinks >= 1)).toBe(true);
    expect(stats.topSearchMisses.some((m) => m.query.includes(MARK))).toBe(true);
    expect(stats.openRequestsCount).toBeGreaterThanOrEqual(1);

    // 6. MCP wiki_search использует PostgreSQL FTS (морфология + snippet + строгий RBAC).
    const wikiSearch = findTool('wiki_search')!;
    const mcpCompany = await wikiSearch.handler({ query: 'дежурства тимлиду', space: 'wiki' }, regularMember) as {
      pages: Array<{ id: number; space: string; snippet?: string }>;
    };
    expect(mcpCompany.pages.some((p) => p.id === companyPage.id)).toBe(true);

    // Обычный участник не получает статьи helpdesk ни напрямую (403), ни через space='all'.
    await expect(wikiSearch.handler({ query: 'сертификат', space: 'helpdesk' }, regularMember))
      .rejects.toMatchObject({ status: 403 });
    const mcpAllForMember = await wikiSearch.handler({ query: `${MARK}`, space: 'all' }, regularMember) as {
      pages: Array<{ id: number; space: string }>;
    };
    expect(mcpAllForMember.pages.some((p) => p.id === companyPage.id)).toBe(true);
    expect(mcpAllForMember.pages.some((p) => p.id === helpdeskPage.id)).toBe(false);

    // Оператор поддержки находит helpdesk через FTS (морфология «сертификатами» → «сертификат»).
    const mcpHelpdesk = await wikiSearch.handler({ query: 'сертификатами КриптоПро', space: 'helpdesk' }, support) as {
      pages: Array<{ id: number; space: string; snippet?: string }>;
    };
    expect(mcpHelpdesk.pages.some((p) => p.id === helpdeskPage.id)).toBe(true);
  });
});
