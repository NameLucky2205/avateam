/**
 * Полнотекстовый поиск по базе знаний (вики компании и база поддержки, GitLab #307).
 *
 * Поиск идёт по `dev_wiki_pages.search_vector` (`websearch_to_tsquery('russian', $2)`)
 * с ранжированием `ts_rank` и фрагментом `ts_headline`. Для пустого `tsquery`
 * (стоп-слова/символы) и частичных префиксов работает запасной `ILIKE`.
 *
 * Вики — внутренняя: её видят сотрудники. Внешнему пользователю пустой ответ
 * отдаём до запроса в базу, а не фильтруем результат. Пространство `helpdesk`
 * возвращается только при наличии прав на базу знаний поддержки.
 */
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import type { Viewer } from '../records.js';
import { escapeLike } from '../sql-like.js';
import { canReadHelpdeskKnowledge, helpdeskTeamAccessSql } from '../helpdesk/knowledge-access.js';
import { isManagerRole } from '../record-rights.js';
import { assertProjectAccess } from './project-access.js';
import { wikiVisibleSql } from './wiki-access.js';
import type { WikiSpace } from './wiki-rights.js';

const WIKI_SEARCH_LIMIT = 10;
const FTS_LANG = 'russian';

/** Коэффициенты ранжирования по статусу актуальности (GitLab #309). */
export const FRESHNESS_RANK_BOOST = {
  verified: 1.25,
  stale: 0.65,
} as const;

export type WikiSearchSpace = WikiSpace | 'all';

export interface WikiHit {
  id: number;
  title: string;
  kind: 'page' | 'folder';
  space: WikiSpace;
  /** Где нашлось: в заголовке или в тексте статьи. */
  matchedIn: 'title' | 'text';
  /** Короткий фрагмент текста статьи вокруг совпадения (чистый текст без HTML). */
  snippet?: string | null;
  /** Статус актуальности статьи (GitLab #309). */
  freshnessStatus?: 'unverified' | 'verified' | 'review_due' | 'stale';
  /** Проект, к которому привязана статья (если есть). */
  projectId?: number | null;
}

/** Расширенный результат FTS-поиска (для MCP и ИИ-ассистента). */
export interface WikiFtsHit extends WikiHit {
  parentId: number | null;
  rank: number;
  updatedAt: string;
}

export interface BuiltWikiSearchQuery {
  sql: string;
  params: unknown[];
}

/** Очистить фрагмент ts_headline до безопасного обычного текста. */
export function normalizeWikiSnippet(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 0 ? cleaned.slice(0, 260) : null;
}

/**
 * Собрать параметризованный SQL поиска по одному пространству (`wiki` или `helpdesk`).
 *
 * Экспортируется для юнит-тестов: проверяем FTS-предикаты, fallback ILIKE,
 * экранирование спецсимволов и строгую проверку прав доступа.
 */
export function buildWikiSearchSql(opts: {
  acc: number;
  q: string;
  viewer: Viewer;
  space: WikiSpace;
  limit?: number;
  projectId?: number | null;
  parentId?: number;
  includeArchived?: boolean;
}): BuiltWikiSearchQuery {
  const { acc, q, viewer, space, parentId, includeArchived } = opts;
  const limit = Math.max(1, Math.min(50, Math.trunc(opts.limit ?? WIKI_SEARCH_LIMIT)));
  const checkTeam = space === 'helpdesk' && !isManagerRole(viewer.role);
  // % и _ из запроса — буквальные символы, а не «что угодно» (жучок №186).
  const likeTerm = escapeLike(q);
  const params: unknown[] = [acc, q, likeTerm, space];
  const teamAccess = checkTeam ? helpdeskTeamAccessSql('$1', `$${params.push(viewer.userId)}`) : 'TRUE';
  let projectFilter = '';
  if (opts.projectId != null) {
    projectFilter = `\n       AND p.project_id = $${params.push(opts.projectId)}`;
  }

  let subtreeCte = '';
  let subtreeJoin = '';
  if (parentId !== undefined) {
    const parentParam = `$${params.push(parentId)}`;
    subtreeCte = `, sub AS (
      SELECT id, ARRAY[id] AS path FROM dev_wiki_pages WHERE id = ${parentParam} AND account_id = $1
      UNION ALL
      SELECT c.id, sub.path || c.id FROM dev_wiki_pages c JOIN sub ON c.parent_id = sub.id
       WHERE c.account_id = $1 AND NOT c.id = ANY(sub.path)
    )`;
    subtreeJoin = 'JOIN sub ON sub.id = p.id';
  }

  const archiveFilter = includeArchived === undefined
    ? "(p.space = 'wiki' OR p.archived_at IS NULL)"
    : includeArchived && space === 'wiki'
      ? 'TRUE'
      : 'p.archived_at IS NULL';

  const sql = `
    WITH${parentId !== undefined ? ' RECURSIVE' : ''} q AS (
      SELECT websearch_to_tsquery('${FTS_LANG}', $2) AS tsq
    )${subtreeCte}
    SELECT p.id, p.title, p.kind, p.parent_id AS "parentId", p.space, p.updated_at AS "updatedAt",
           p.freshness_status AS "freshnessStatus",
           p.project_id AS "projectId",
           CASE
             WHEN p.title ILIKE '%' || $3 || '%'
               OR (q.tsq <> ''::tsquery AND to_tsvector('${FTS_LANG}', coalesce(p.title, '')) @@ q.tsq)
             THEN 'title'
             ELSE 'text'
           END AS "matchedIn",
           (
             CASE
               WHEN q.tsq <> ''::tsquery THEN ts_rank(p.search_vector, q.tsq)
               ELSE 0.01
             END
             * CASE p.freshness_status
                 WHEN 'verified' THEN ${FRESHNESS_RANK_BOOST.verified}
                 WHEN 'stale' THEN ${FRESHNESS_RANK_BOOST.stale}
                 ELSE 1.0
               END
           ) AS rank,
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
      ${subtreeJoin}
      CROSS JOIN q
     WHERE p.account_id = $1
       AND p.space = $4
       AND ${teamAccess}${projectFilter}
       AND ${archiveFilter}
       -- Закрытые ветки (GitLab #134), списки доступа (0277) и скрытые проекты (#309) не находятся ни названием, ни текстом.
       AND ${wikiVisibleSql('p.id', '$1', viewer)}
       AND (
         (q.tsq <> ''::tsquery AND p.search_vector @@ q.tsq)
         OR p.title ILIKE '%' || $3 || '%'
         OR public.dev_wiki_blocks_plain_text(p.blocks) ILIKE '%' || $3 || '%'
       )
     ORDER BY
       (CASE
         WHEN p.title ILIKE '%' || $3 || '%'
           OR (q.tsq <> ''::tsquery AND to_tsvector('${FTS_LANG}', coalesce(p.title, '')) @@ q.tsq)
         THEN 0 ELSE 1
       END),
       rank DESC,
       p.updated_at DESC
     LIMIT ${limit}
  `;

  return { sql, params };
}

async function runSpaceSearchDetailed(opts: {
  acc: number;
  q: string;
  viewer: Viewer;
  space: WikiSpace;
  limit?: number;
  projectId?: number | null;
  parentId?: number;
  includeArchived?: boolean;
}): Promise<WikiFtsHit[]> {
  const { sql, params } = buildWikiSearchSql(opts);
  const { rows } = await pool.query(sql, params);
  return rows.map((r): WikiFtsHit => ({
    id: Number(r.id),
    title: String(r.title),
    kind: r.kind === 'folder' ? 'folder' : 'page',
    parentId: r.parentId == null ? null : Number(r.parentId),
    space: r.space === 'helpdesk' ? 'helpdesk' : 'wiki',
    matchedIn: r.matchedIn === 'title' ? 'title' : 'text',
    rank: Number(r.rank ?? 0),
    snippet: normalizeWikiSnippet(r.snippet),
    updatedAt: r.updatedAt ? String(r.updatedAt) : '',
    ...(r.freshnessStatus ? { freshnessStatus: r.freshnessStatus as WikiHit['freshnessStatus'] } : {}),
    ...(r.projectId !== undefined ? { projectId: r.projectId == null ? null : Number(r.projectId) } : {}),
  }));
}

async function runSpaceSearch(
  acc: number,
  q: string,
  viewer: Viewer,
  space: WikiSpace,
  projectId?: number | null,
): Promise<WikiHit[]> {
  const hits = await runSpaceSearchDetailed({ acc, q, viewer, space, projectId });
  return hits.map(({ id, title, kind, space: s, matchedIn, snippet, freshnessStatus, projectId: pid }): WikiHit => ({
    id,
    title,
    kind,
    space: s,
    matchedIn,
    snippet,
    ...(freshnessStatus ? { freshnessStatus } : {}),
    ...(pid !== undefined ? { projectId: pid } : {}),
  }));
}

export async function searchWikiPagesFts(opts: {
  term: string;
  viewer: Viewer;
  space?: WikiSearchSpace;
  parentId?: number;
  includeArchived?: boolean;
  limit?: number;
}): Promise<WikiFtsHit[]> {
  const q = opts.term.trim();
  if (!q || !opts.viewer.isStaff) return [];
  const space = opts.space ?? 'wiki';
  const limit = Math.max(1, Math.min(50, Math.trunc(opts.limit ?? WIKI_SEARCH_LIMIT)));
  const acc = await accountId();

  if (space === 'all') {
    const canHelpdesk = isManagerRole(opts.viewer.role) || (await canReadHelpdeskKnowledge(opts.viewer, acc));
    if (!canHelpdesk) {
      return runSpaceSearchDetailed({
        acc, q, viewer: opts.viewer, space: 'wiki', limit,
        ...(opts.includeArchived !== undefined ? { includeArchived: opts.includeArchived } : {}),
      });
    }
    const [wikiHits, helpdeskHits] = await Promise.all([
      runSpaceSearchDetailed({
        acc, q, viewer: opts.viewer, space: 'wiki', limit,
        ...(opts.includeArchived !== undefined ? { includeArchived: opts.includeArchived } : {}),
      }),
      runSpaceSearchDetailed({
        acc, q, viewer: opts.viewer, space: 'helpdesk', limit, includeArchived: false,
      }),
    ]);
    return [...wikiHits, ...helpdeskHits]
      .sort((a, b) => {
        const titleDiff = (a.matchedIn === 'title' ? 0 : 1) - (b.matchedIn === 'title' ? 0 : 1);
        if (titleDiff !== 0) return titleDiff;
        if (b.rank !== a.rank) return b.rank - a.rank;
        return b.updatedAt.localeCompare(a.updatedAt);
      })
      .slice(0, limit);
  }

  if (space === 'helpdesk' && !isManagerRole(opts.viewer.role)) {
    if (!(await canReadHelpdeskKnowledge(opts.viewer, acc))) return [];
  }

  return runSpaceSearchDetailed({
    acc,
    q,
    viewer: opts.viewer,
    space,
    limit,
    ...(opts.parentId !== undefined ? { parentId: opts.parentId } : {}),
    ...(opts.includeArchived !== undefined ? { includeArchived: opts.includeArchived } : {}),
  });
}

export async function searchWikiPages(
  term: string,
  viewer: Viewer,
  space: WikiSearchSpace = 'wiki',
  opts?: { projectId?: number | null },
): Promise<WikiHit[]> {
  const q = term.trim();
  if (!q || !viewer.isStaff) return [];

  const projectId = opts?.projectId ?? null;
  if (projectId != null) {
    await assertProjectAccess(projectId, viewer);
  }

  const acc = await accountId();
  if (space === 'all') {
    const canHelpdesk = isManagerRole(viewer.role) || (await canReadHelpdeskKnowledge(viewer, acc));
    if (!canHelpdesk) {
      return runSpaceSearch(acc, q, viewer, 'wiki', projectId);
    }
    const [wikiHits, helpdeskHits] = await Promise.all([
      runSpaceSearch(acc, q, viewer, 'wiki', projectId),
      runSpaceSearch(acc, q, viewer, 'helpdesk', projectId),
    ]);
    return [...wikiHits, ...helpdeskHits];
  }

  if (space === 'helpdesk' && !isManagerRole(viewer.role)) {
    if (!(await canReadHelpdeskKnowledge(viewer, acc))) return [];
  }

  return runSpaceSearch(acc, q, viewer, space, projectId);
}
