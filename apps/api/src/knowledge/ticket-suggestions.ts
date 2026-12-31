// База знаний · этап 4 (GitLab #308): автоподсказка статей в обращениях,
// учёт использования статей, журнал нулевых поисков и запросы на новые статьи.
import { z } from 'zod';
import { pool, tx } from '../db.js';
import { httpError } from '../dev/intake-common.js';
import { readScopeOf, type ReadScope } from '../dev/project-access.js';
import { assertWikiReadable, assertWikiStaff, wikiVisibleSql } from '../dev/wiki-access.js';
import type { WikiSpace } from '../dev/wiki-rights.js';
import { normalizeWikiSnippet } from '../dev/wiki-search.js';
import { canReadHelpdeskKnowledge, helpdeskTeamAccessSql } from '../helpdesk/knowledge-access.js';
import { accountId } from '../metamodel.js';
import { notifyMany } from '../notifications.js';
import { isManagerRole } from '../record-rights.js';
import { recordReadScopeSql, recordVisibleTo, type Viewer } from '../records.js';
import { escapeLike } from '../sql-like.js';
import { displayNameSql } from '../user-name.js';

const FTS_LANG = 'russian';
const MAX_SUGGESTION_KEYWORDS = 12;
const DEFAULT_SUGGESTION_LIMIT = 5;
const MAX_SUGGESTION_LIMIT = 10;
const MIN_SEARCH_MISS_LEN = 3;

export const KB_TICKET_EVENT_ACTIONS = ['open', 'insert_link', 'insert_quote'] as const;
export type KbTicketEventAction = (typeof KB_TICKET_EVENT_ACTIONS)[number];

export const KB_SEARCH_MISS_SOURCES = ['kb', 'ticket_drawer', 'ticket_suggest', 'ai', 'mcp'] as const;
export type KbSearchMissSource = (typeof KB_SEARCH_MISS_SOURCES)[number];
export type KbSearchMissSpace = WikiSpace | 'all';

export const KB_ARTICLE_REQUEST_STATUSES = ['open', 'done', 'dismissed'] as const;
export type KbArticleRequestStatus = (typeof KB_ARTICLE_REQUEST_STATUSES)[number];

export const ticketArticleEventSchema = z.object({
  ticketId: z.coerce.number().int().positive(),
  pageId: z.coerce.number().int().positive(),
  action: z.enum(KB_TICKET_EVENT_ACTIONS),
}).strict();

export const searchMissInputSchema = z.object({
  query: z.string().trim().min(MIN_SEARCH_MISS_LEN, 'Запрос должен быть не короче 3 символов').max(300),
  space: z.enum(['wiki', 'helpdesk', 'all']).default('helpdesk'),
  source: z.enum(KB_SEARCH_MISS_SOURCES).default('kb'),
  ticketId: z.coerce.number().int().positive().nullable().optional(),
}).strict();

export const articleRequestInputSchema = z.object({
  topic: z.string().trim().min(3, 'Укажите тему статьи (от 3 символов)').max(300),
  details: z.string().trim().max(2000).default(''),
  ticketId: z.coerce.number().int().positive().nullable().optional(),
  space: z.enum(['wiki', 'helpdesk']).default('helpdesk'),
}).strict();

export interface TicketKbSuggestion {
  id: number;
  title: string;
  space: 'helpdesk';
  matchedIn: 'title' | 'text';
  snippet: string | null;
  rank: number;
}

export interface TicketKbSuggestionsResult {
  ticketId: number;
  query: string;
  items: TicketKbSuggestion[];
}

export interface KbTicketEventResult {
  id: number;
  ticketId: number;
  pageId: number;
  action: KbTicketEventAction;
  createdAt: string;
}

export interface KbSearchMissResult {
  id: number;
  query: string;
  space: KbSearchMissSpace;
  source: KbSearchMissSource;
  ticketId: number | null;
  createdAt: string;
}

export interface KbArticleRequestItem {
  id: number;
  ticketId: number | null;
  userId: number | null;
  userName: string | null;
  space: WikiSpace;
  topic: string;
  details: string;
  status: KbArticleRequestStatus;
  resolvedPageId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface KbUsageArticleStat {
  pageId: number;
  title: string;
  space: WikiSpace;
  opens: number;
  insertLinks: number;
  insertQuotes: number;
  totalEvents: number;
}

export interface KbUsageSearchMissStat {
  query: string;
  space: KbSearchMissSpace;
  count: number;
  lastSeenAt: string;
}

export interface KbUsageStatsResult {
  days: number;
  topArticles: KbUsageArticleStat[];
  topSearchMisses: KbUsageSearchMissStat[];
  openRequestsCount: number;
  recentRequests: KbArticleRequestItem[];
}

/** Приветствия и общие слова, не несущие смысла для FTS-подбора статей по обращению. */
const NOISE_WORDS = new Set([
  'добрый', 'доброе', 'добрая', 'день', 'утро', 'вечер', 'здравствуйте', 'привет',
  'пожалуйста', 'спасибо', 'коллеги', 'помогите', 'подскажите', 'срочно', 'нужно',
  'надо', 'можно', 'есть', 'будет', 'было', 'были', 'чтобы', 'когда', 'после',
  'перед', 'между', 'через', 'очень', 'просто', 'сейчас', 'сегодня', 'вчера',
  'завтра', 'вопрос', 'обращение', 'заявка', 'письмо', 'hello', 'please', 'thanks',
]);

function stripHtmlAndUrls(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, ' ');
}

/**
 * Выделить значимые ключевые слова из темы обращения и последнего сообщения клиента.
 * Приоритет — слова из заголовка, затем слова из текста сообщения (без дублей).
 */
export function extractTicketSearchKeywords(
  title: string,
  lastClientMessage?: string | null,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  const collect = (raw: string | null | undefined): void => {
    if (!raw) return;
    const cleaned = stripHtmlAndUrls(raw).toLowerCase();
    for (const token of cleaned.split(/[^\p{L}\p{N}]+/u)) {
      if (token.length < 3 || /^\d+$/.test(token)) continue;
      if (NOISE_WORDS.has(token)) continue;
      if (seen.has(token)) continue;
      seen.add(token);
      out.push(token);
      if (out.length >= MAX_SUGGESTION_KEYWORDS) return;
    }
  };

  collect(title);
  if (out.length < MAX_SUGGESTION_KEYWORDS) collect(lastClientMessage);
  return out;
}

/**
 * Собрать FTS-запрос для автоподсказки статей поддержки по ключевым словам обращения.
 * Экспортируется для юнит-тестов (проверка FTS OR-выражения, ранжирования и RBAC).
 */
export function buildTicketSuggestionsSql(opts: {
  acc: number;
  keywords: readonly string[];
  viewer: Viewer;
  limit?: number;
}): { sql: string; params: unknown[] } {
  const { acc, keywords, viewer } = opts;
  const limit = Math.max(1, Math.min(MAX_SUGGESTION_LIMIT, Math.trunc(opts.limit ?? DEFAULT_SUGGESTION_LIMIT)));
  const checkTeam = !isManagerRole(viewer.role);
  const likePatterns = keywords.slice(0, 4).map((w) => `%${escapeLike(w)}%`);
  const params: unknown[] = [acc, [...keywords], likePatterns];
  const teamAccess = checkTeam ? helpdeskTeamAccessSql('$1', `$${params.push(viewer.userId)}`) : 'TRUE';

  const sql = `
    WITH q AS (
      SELECT COALESCE(
        (SELECT string_agg(part::text, ' | ')
           FROM unnest($2::text[]) AS t(word),
                LATERAL plainto_tsquery('${FTS_LANG}', t.word) AS part
          WHERE part <> ''::tsquery),
        ''
      )::tsquery AS tsq
    )
    SELECT p.id, p.title, p.space,
           CASE
             WHEN (q.tsq <> ''::tsquery AND to_tsvector('${FTS_LANG}', coalesce(p.title, '')) @@ q.tsq)
               OR p.title ILIKE ANY($3::text[])
             THEN 'title'
             ELSE 'text'
           END AS "matchedIn",
           CASE
             WHEN q.tsq <> ''::tsquery THEN ts_rank(p.search_vector, q.tsq)
             ELSE 0
           END AS rank,
           CASE
             WHEN q.tsq <> ''::tsquery THEN
               NULLIF(btrim(ts_headline(
                 '${FTS_LANG}',
                 public.dev_wiki_blocks_plain_text(p.blocks),
                 q.tsq,
                 'StartSel=<mark>, StopSel=</mark>, MaxWords=24, MinWords=8, MaxFragments=1, ShortWord=2'
               )), '')
             ELSE NULL
           END AS snippet
      FROM dev_wiki_pages p
      CROSS JOIN q
     WHERE p.account_id = $1
       AND p.space = 'helpdesk'
       AND p.kind = 'page'
       AND p.archived_at IS NULL
       AND ${teamAccess}
       AND ${wikiVisibleSql('p.id', '$1', viewer)}
       AND (
         (q.tsq <> ''::tsquery AND p.search_vector @@ q.tsq)
         OR p.title ILIKE ANY($3::text[])
       )
     ORDER BY
       (CASE
         WHEN (q.tsq <> ''::tsquery AND to_tsvector('${FTS_LANG}', coalesce(p.title, '')) @@ q.tsq)
           OR p.title ILIKE ANY($3::text[])
         THEN 0 ELSE 1
       END),
       rank DESC,
       p.updated_at DESC
     LIMIT ${limit}
  `;

  return { sql, params };
}

/** Автоподсказка статей из пространства `helpdesk` по теме и последнему сообщению клиента. */
export async function getTicketKbSuggestions(
  ticketId: number,
  viewer: Viewer,
  limit = DEFAULT_SUGGESTION_LIMIT,
): Promise<TicketKbSuggestionsResult> {
  assertWikiStaff(viewer);
  const acc = await accountId();
  if (!(await canReadHelpdeskKnowledge(viewer, acc))) {
    throw httpError(403, 'Нет доступа к базе знаний поддержки');
  }
  if (!(await recordVisibleTo(ticketId, viewer))) {
    throw httpError(404, 'Обращение не найдено');
  }

  const ticketRow = (await pool.query<{ title: string }>(
    'SELECT title FROM records WHERE id = $1 AND account_id = $2 AND deleted_at IS NULL',
    [ticketId, acc],
  )).rows[0];
  if (!ticketRow) throw httpError(404, 'Обращение не найдено');

  // Берём только нескрытые и неудалённые входящие сообщения клиента или комментарии — внутренние заметки не подмешиваем.
  const msgRow = (await pool.query<{ text: string }>(
    `SELECT text
       FROM record_actions
      WHERE record_id = $1
        AND text IS NOT NULL
        AND btrim(text) <> ''
        AND is_hidden = false
        AND is_deleted = false
        AND (direction = 'in' OR type = 'comment')
      ORDER BY CASE WHEN direction = 'in' THEN 0 ELSE 1 END, id DESC
      LIMIT 1`,
    [ticketId],
  )).rows[0];

  const keywords = extractTicketSearchKeywords(ticketRow.title ?? '', msgRow?.text ?? null);
  const queryText = keywords.join(' ');
  if (keywords.length === 0) {
    return { ticketId, query: '', items: [] };
  }

  const { sql, params } = buildTicketSuggestionsSql({ acc, keywords, viewer, limit });
  const { rows } = await pool.query<{
    id: number | string;
    title: string;
    matchedIn: string;
    rank: number | string | null;
    snippet: string | null;
  }>(sql, params);

  const items: TicketKbSuggestion[] = rows.map((r) => ({
    id: Number(r.id),
    title: String(r.title),
    space: 'helpdesk',
    matchedIn: r.matchedIn === 'title' ? 'title' : 'text',
    snippet: normalizeWikiSnippet(r.snippet),
    rank: Number(r.rank ?? 0),
  }));

  return { ticketId, query: queryText, items };
}

/** Зафиксировать событие использования статьи из обращения (`open`, `insert_link`, `insert_quote`). */
export async function recordTicketArticleEvent(
  input: z.infer<typeof ticketArticleEventSchema>,
  viewer: Viewer,
): Promise<KbTicketEventResult> {
  assertWikiStaff(viewer);
  await assertWikiReadable(input.pageId, viewer);
  if (!(await recordVisibleTo(input.ticketId, viewer))) {
    throw httpError(404, 'Обращение не найдено');
  }
  const acc = await accountId();
  const { rows } = await pool.query<{
    id: string;
    ticket_id: string;
    page_id: string;
    action: KbTicketEventAction;
    created_at: Date | string;
  }>(
    `INSERT INTO kb_ticket_article_events (account_id, ticket_id, page_id, user_id, action)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, ticket_id, page_id, action, created_at`,
    [acc, input.ticketId, input.pageId, viewer.userId, input.action],
  );
  const row = rows[0];
  if (!row) throw httpError(500, 'Не удалось сохранить событие использования статьи');
  return {
    id: Number(row.id),
    ticketId: Number(row.ticket_id),
    pageId: Number(row.page_id),
    action: row.action,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

/** Записать поисковый запрос без результатов в `kb_search_misses` (длина >= 3). */
export async function recordKbSearchMiss(
  input: z.infer<typeof searchMissInputSchema>,
  viewer: Viewer,
): Promise<KbSearchMissResult> {
  assertWikiStaff(viewer);
  const acc = await accountId();
  if (input.space === 'helpdesk' && !(await canReadHelpdeskKnowledge(viewer, acc))) {
    throw httpError(403, 'Нет доступа к базе знаний поддержки');
  }
  if (input.ticketId != null && !(await recordVisibleTo(input.ticketId, viewer))) {
    throw httpError(404, 'Обращение не найдено');
  }
  const { rows } = await pool.query<{
    id: string;
    query: string;
    space: KbSearchMissSpace;
    source: KbSearchMissSource;
    ticket_id: string | null;
    created_at: Date | string;
  }>(
    `INSERT INTO kb_search_misses (account_id, user_id, space, source, query, ticket_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, query, space, source, ticket_id, created_at`,
    [acc, viewer.userId, input.space, input.source, input.query.trim().slice(0, 300), input.ticketId ?? null],
  );
  const row = rows[0];
  if (!row) throw httpError(500, 'Не удалось записать нулевой поиск');
  return {
    id: Number(row.id),
    query: row.query,
    space: row.space,
    source: row.source,
    ticketId: row.ticket_id == null ? null : Number(row.ticket_id),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

/**
 * Автоматическая безопасная запись нулевого поиска: работает только для запросов
 * длиной >= 3 от сотрудника с правом чтения пространства и никогда не ломает сам поиск.
 */
export async function recordKbSearchMissSafe(
  opts: {
    query: string;
    space: KbSearchMissSpace;
    source: KbSearchMissSource;
    ticketId?: number | null;
  },
  viewer: Viewer,
): Promise<void> {
  const q = opts.query.trim();
  if (!viewer.isStaff || q.length < MIN_SEARCH_MISS_LEN) return;
  try {
    const acc = await accountId();
    if (opts.space === 'helpdesk' && !isManagerRole(viewer.role)) {
      if (!(await canReadHelpdeskKnowledge(viewer, acc))) return;
    }
    const safeTicketId = opts.ticketId != null && (await recordVisibleTo(opts.ticketId, viewer))
      ? opts.ticketId
      : null;
    await pool.query(
      `INSERT INTO kb_search_misses (account_id, user_id, space, source, query, ticket_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [acc, viewer.userId, opts.space, opts.source, q.slice(0, 300), safeTicketId],
    );
  } catch {
    // Ошибка журналирования не должна срывать поисковый ответ.
  }
}

interface RequestRow {
  id: string;
  ticketId: string | null;
  userId: string | null;
  userName: string | null;
  space: WikiSpace;
  topic: string;
  details: string;
  status: KbArticleRequestStatus;
  resolvedPageId: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

function mapRequestRow(r: RequestRow): KbArticleRequestItem {
  return {
    id: Number(r.id),
    ticketId: r.ticketId == null ? null : Number(r.ticketId),
    userId: r.userId == null ? null : Number(r.userId),
    userName: r.userName ?? null,
    space: r.space === 'wiki' ? 'wiki' : 'helpdesk',
    topic: r.topic,
    details: r.details ?? '',
    status: r.status,
    resolvedPageId: r.resolvedPageId == null ? null : Number(r.resolvedPageId),
    createdAt: new Date(r.createdAt).toISOString(),
    updatedAt: new Date(r.updatedAt).toISOString(),
  };
}

/** Создать запрос «Статьи нет — запросить» и уведомить редакторов БЗ через notifyMany. */
export async function createKbArticleRequest(
  input: z.infer<typeof articleRequestInputSchema>,
  viewer: Viewer,
): Promise<KbArticleRequestItem> {
  assertWikiStaff(viewer);
  const acc = await accountId();
  if (input.space === 'helpdesk' && !(await canReadHelpdeskKnowledge(viewer, acc))) {
    throw httpError(403, 'Нет доступа к базе знаний поддержки');
  }
  if (input.ticketId != null && !(await recordVisibleTo(input.ticketId, viewer))) {
    throw httpError(404, 'Обращение не найдено');
  }

  const createdId = await tx(async (client) => {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO kb_article_requests (account_id, ticket_id, user_id, space, topic, details)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [acc, input.ticketId ?? null, viewer.userId, input.space, input.topic, input.details ?? ''],
    );
    const reqId = Number(ins.rows[0]?.id);

    const editors = (await client.query<{ id: string }>(
      `SELECT id
         FROM users
        WHERE account_id = $1
          AND role IN ('owner', 'admin')
          AND kind = 'staff'
          AND status = 'active'
          AND id <> $2`,
      [acc, viewer.userId],
    )).rows.map((r) => Number(r.id));

    if (editors.length > 0) {
      const spaceLabel = input.space === 'helpdesk' ? 'Поддержка' : 'Компания';
      const ticketPart = input.ticketId != null ? ` (из обращения #${input.ticketId})` : '';
      const text = `Запрос новой статьи в базе знаний «${spaceLabel}»${ticketPart}: «${input.topic.slice(0, 180)}»`;
      await notifyMany(acc, editors, 'kb_article_requested', text, input.ticketId ?? null, client);
    }

    return reqId;
  });

  const row = (await pool.query<RequestRow>(
    `SELECT r.id, r.ticket_id AS "ticketId", r.user_id AS "userId",
            ${displayNameSql('u')} AS "userName",
            r.space, r.topic, r.details, r.status,
            r.resolved_page_id AS "resolvedPageId",
            r.created_at AS "createdAt", r.updated_at AS "updatedAt"
       FROM kb_article_requests r
       LEFT JOIN users u ON u.id = r.user_id AND u.account_id = r.account_id
      WHERE r.account_id = $1 AND r.id = $2`,
    [acc, createdId],
  )).rows[0];

  if (!row) throw httpError(500, 'Запрос статьи не найден после создания');
  return mapRequestRow(row);
}

/**
 * Ограничение видимости строк, привязанных к обращению (`ticket_id IS NOT NULL`):
 * не раскрывает тему и текст переписки клиента из недоступных или удалённых обращений (#598).
 */
export function requestTicketAccessSql(
  viewer: Viewer,
  params: unknown[],
  readScope: ReadScope,
  alias = 'req',
): string {
  const ticketScope = recordReadScopeSql(viewer, params, readScope);
  return `(${alias}.ticket_id IS NULL OR EXISTS (
    SELECT 1 FROM records r
     WHERE r.id = ${alias}.ticket_id
       AND r.account_id = ${alias}.account_id
       AND r.deleted_at IS NULL
       ${ticketScope}
  ))`;
}

/** Список запросов на статьи с учётом прав на пространство `helpdesk` и видимости исходного обращения (#598). */
export async function listKbArticleRequests(
  viewer: Viewer,
  opts: {
    status?: KbArticleRequestStatus | 'all';
    space?: WikiSpace | 'all';
    limit?: number;
    readScope?: ReadScope;
  } = {},
): Promise<{ items: KbArticleRequestItem[] }> {
  assertWikiStaff(viewer);
  const acc = await accountId();
  const canHelpdesk = isManagerRole(viewer.role) || (await canReadHelpdeskKnowledge(viewer, acc));
  const requestedSpace = opts.space ?? 'all';
  if (requestedSpace === 'helpdesk' && !canHelpdesk) {
    throw httpError(403, 'Нет доступа к базе знаний поддержки');
  }

  const effectiveSpace: WikiSpace | 'all' = requestedSpace === 'all' && !canHelpdesk ? 'wiki' : requestedSpace;
  const status = opts.status ?? 'all';
  const limit = Math.max(1, Math.min(100, Math.trunc(opts.limit ?? 50)));
  const readScope = opts.readScope ?? (await readScopeOf(viewer));

  const params: unknown[] = [acc];
  const where: string[] = ['req.account_id = $1'];
  if (effectiveSpace !== 'all') {
    where.push(`req.space = $${params.push(effectiveSpace)}`);
  }
  if (status !== 'all') {
    where.push(`req.status = $${params.push(status)}`);
  }
  where.push(requestTicketAccessSql(viewer, params, readScope, 'req'));
  const limitParam = `$${params.push(limit)}`;

  const { rows } = await pool.query<RequestRow>(
    `SELECT req.id, req.ticket_id AS "ticketId", req.user_id AS "userId",
            ${displayNameSql('u')} AS "userName",
            req.space, req.topic, req.details, req.status,
            req.resolved_page_id AS "resolvedPageId",
            req.created_at AS "createdAt", req.updated_at AS "updatedAt"
       FROM kb_article_requests req
       LEFT JOIN users u ON u.id = req.user_id AND u.account_id = req.account_id
      WHERE ${where.join(' AND ')}
      ORDER BY req.created_at DESC, req.id DESC
      LIMIT ${limitParam}`,
    params,
  );

  return { items: rows.map(mapRequestRow) };
}

/** Сводная аналитика использования статей из обращений, нулевых поисков и запросов статей. */
export async function getKbUsageStats(
  viewer: Viewer,
  opts: { days?: number; space?: WikiSpace | 'all'; limit?: number } = {},
): Promise<KbUsageStatsResult> {
  assertWikiStaff(viewer);
  const acc = await accountId();
  const canHelpdesk = isManagerRole(viewer.role) || (await canReadHelpdeskKnowledge(viewer, acc));
  const requestedSpace = opts.space ?? 'all';
  if (requestedSpace === 'helpdesk' && !canHelpdesk) {
    throw httpError(403, 'Нет доступа к базе знаний поддержки');
  }

  const days = Math.max(1, Math.min(365, Math.trunc(opts.days ?? 30)));
  const limit = Math.max(1, Math.min(50, Math.trunc(opts.limit ?? 20)));
  const effectiveSpace: WikiSpace | 'all' = requestedSpace === 'all' && !canHelpdesk ? 'wiki' : requestedSpace;
  const readScope = await readScopeOf(viewer);

  const articleParams: unknown[] = [acc, days, limit];
  const articleSpaceFilter = effectiveSpace === 'all'
    ? ''
    : `AND p.space = $${articleParams.push(effectiveSpace)}`;

  const topArticlesRows = (await pool.query<{
    pageId: string;
    title: string;
    space: WikiSpace;
    opens: string;
    insertLinks: string;
    insertQuotes: string;
    totalEvents: string;
  }>(
    `SELECT p.id AS "pageId", p.title, p.space,
            COUNT(*) FILTER (WHERE e.action = 'open')::int AS opens,
            COUNT(*) FILTER (WHERE e.action = 'insert_link')::int AS "insertLinks",
            COUNT(*) FILTER (WHERE e.action = 'insert_quote')::int AS "insertQuotes",
            COUNT(*)::int AS "totalEvents"
       FROM kb_ticket_article_events e
       JOIN dev_wiki_pages p ON p.id = e.page_id AND p.account_id = e.account_id
      WHERE e.account_id = $1
        AND e.created_at >= now() - make_interval(days => $2)
        AND ${wikiVisibleSql('p.id', '$1', viewer)}
        ${articleSpaceFilter}
      GROUP BY p.id, p.title, p.space
      ORDER BY "totalEvents" DESC, p.id DESC
      LIMIT $3`,
    articleParams,
  )).rows;

  const missParams: unknown[] = [acc, days, limit];
  const missSpaceFilter = effectiveSpace === 'all'
    ? ''
    : effectiveSpace === 'wiki'
      ? `AND m.space IN ('wiki', 'all')`
      : `AND m.space = $${missParams.push(effectiveSpace)}`;
  const missTicketAccess = requestTicketAccessSql(viewer, missParams, readScope, 'm');

  const topMissRows = (await pool.query<{
    query: string;
    space: KbSearchMissSpace;
    count: string;
    lastSeenAt: Date | string;
  }>(
    `SELECT MIN(btrim(m.query)) AS query,
            m.space,
            COUNT(*)::int AS count,
            MAX(m.created_at) AS "lastSeenAt"
       FROM kb_search_misses m
      WHERE m.account_id = $1
        AND m.created_at >= now() - make_interval(days => $2)
        ${missSpaceFilter}
        AND ${missTicketAccess}
      GROUP BY lower(btrim(m.query)), m.space
      ORDER BY count DESC, "lastSeenAt" DESC
      LIMIT $3`,
    missParams,
  )).rows;

  const reqCountParams: unknown[] = [acc];
  const reqCountWhere: string[] = ['req.account_id = $1', `req.status = 'open'`];
  if (effectiveSpace !== 'all') {
    reqCountWhere.push(`req.space = $${reqCountParams.push(effectiveSpace)}`);
  }
  reqCountWhere.push(requestTicketAccessSql(viewer, reqCountParams, readScope, 'req'));
  const openCountRow = (await pool.query<{ count: string }>(
    `SELECT COUNT(*)::int AS count
       FROM kb_article_requests req
      WHERE ${reqCountWhere.join(' AND ')}`,
    reqCountParams,
  )).rows[0];

  const recent = await listKbArticleRequests(viewer, {
    status: 'open',
    space: effectiveSpace,
    limit: Math.min(limit, 10),
    readScope,
  });

  return {
    days,
    topArticles: topArticlesRows.map((r) => ({
      pageId: Number(r.pageId),
      title: r.title,
      space: r.space === 'helpdesk' ? 'helpdesk' : 'wiki',
      opens: Number(r.opens),
      insertLinks: Number(r.insertLinks),
      insertQuotes: Number(r.insertQuotes),
      totalEvents: Number(r.totalEvents),
    })),
    topSearchMisses: topMissRows.map((r) => ({
      query: r.query,
      space: r.space,
      count: Number(r.count),
      lastSeenAt: new Date(r.lastSeenAt).toISOString(),
    })),
    openRequestsCount: Number(openCountRow?.count ?? 0),
    recentRequests: recent.items,
  };
}
