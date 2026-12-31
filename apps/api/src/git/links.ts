// Связи записи с кодом (git_links, миграция 0241; GitLab #163, #167).
//
// Один путь записи для всех источников — вебхука, кнопки «+ коммит» и агента
// (MCP link_commit): карточка не должна различать, кто ссылку принёс, а дубль
// одного коммита (хеш в 7 и в 10 знаков) не должен появляться ни из какого.
//
// Ссылка не хранится: в строке — хеш, номер MR или ветка и репозиторий, адрес
// собирается из git_repos (urls.ts).
import type pg from 'pg';
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { buildGitUrl, type GitProvider } from './urls.js';

export type LinkSource = 'webhook' | 'manual' | 'agent' | 'migration';
export type MrState = 'opened' | 'draft' | 'merged' | 'closed';

const MAX_TITLE = 200;
const MAX_REF = 250;

export interface CommitLinkInput {
  recordId: number;
  repoId: number;
  sha: string;
  title?: string;
  author?: string | null;
  agent?: string | null;
  agentUserId?: number | null;
  createdBy?: number | null;
  source: LinkSource;
  /** В сообщении коммита было «fixes» / «закрывает»: по нему выкладка двигает статус (GitLab #383). */
  resolving?: boolean;
}

export interface UpsertResult {
  id: number;
  created: boolean;
  /** Вебхук уже писал о коммите в ленту (повторный push) — молчим. */
  notified: boolean;
}

const clip = (s: string | null | undefined, n: number): string => String(s ?? '').trim().slice(0, n);

/**
 * Связать запись с коммитом. Короткий и полный хеш одного коммита — одна строка:
 * остаётся более длинный, пустые поля дополняются, заполненные не затираются.
 */
export async function linkCommit(input: CommitLinkInput, db?: pg.PoolClient): Promise<UpsertResult> {
  const sha = input.sha.trim().toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(sha)) throw Object.assign(new Error('Хеш коммита — от 7 до 40 знаков 0-9a-f'), { status: 400 });
  const run = async (c: pg.PoolClient): Promise<UpsertResult> => {
    const acc = await accountId();
    // Блокировка записи: два пути (вебхук и агент) пишут один коммит одновременно.
    await c.query('SELECT 1 FROM records WHERE id = $1 AND account_id = $2 FOR UPDATE', [input.recordId, acc]);
    const same = await c.query<{ id: string; ref: string; notified_at: Date | null }>(
      `SELECT id, ref, notified_at FROM git_links
        WHERE record_id = $1 AND repo_id = $2 AND kind = 'commit'
          AND (left($3, length(ref)) = ref OR left(ref, length($3)) = $3)
        ORDER BY length(ref) DESC LIMIT 1`,
      [input.recordId, input.repoId, sha]);
    const prev = same.rows[0];
    if (prev) {
      await c.query(
        `UPDATE git_links
            SET ref = CASE WHEN length($2) > length(ref) THEN $2 ELSE ref END,
                title = CASE WHEN title = '' THEN $3 ELSE title END,
                author = COALESCE(author, $4),
                agent = COALESCE(agent, $5),
                agent_user_id = COALESCE(agent_user_id, $6),
                source = CASE WHEN $7 = 'webhook' THEN 'webhook' ELSE source END,
                resolving = resolving OR $8,
                missing = false,
                updated_at = now()
          WHERE id = $1`,
        [prev.id, sha, clip(input.title, MAX_TITLE), input.author ?? null, input.agent ?? null,
          input.agentUserId ?? null, input.source, input.resolving ?? false]);
      return { id: Number(prev.id), created: false, notified: prev.notified_at != null };
    }
    const ins = await c.query<{ id: string }>(
      `INSERT INTO git_links (account_id, record_id, repo_id, kind, ref, title, author, agent, agent_user_id, created_by, source, resolving)
       VALUES ($1, $2, $3, 'commit', $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [acc, input.recordId, input.repoId, sha, clip(input.title, MAX_TITLE), input.author ?? null, input.agent ?? null,
        input.agentUserId ?? null, input.createdBy ?? null, input.source, input.resolving ?? false]);
    return { id: Number(ins.rows[0]!.id), created: true, notified: false };
  };
  return db ? run(db) : tx(run);
}

/** Вебхук написал о коммите в ленту — повторный push того же коммита молчит. */
export async function markNotified(linkId: number): Promise<void> {
  await pool.query('UPDATE git_links SET notified_at = COALESCE(notified_at, now()) WHERE id = $1', [linkId]);
}

export interface BranchLinkInput {
  recordId: number;
  repoId: number;
  branch: string;
  author?: string | null;
  createdBy?: number | null;
}

/** Связать запись с веткой (ключ задачи в имени ветки, #164). created — впервые. */
export async function linkBranch(input: BranchLinkInput): Promise<UpsertResult> {
  const acc = await accountId();
  const { rows } = await pool.query<{ id: string; created: boolean; notified_at: Date | null }>(
    `INSERT INTO git_links (account_id, record_id, repo_id, kind, ref, author, created_by, source)
     VALUES ($1, $2, $3, 'branch', $4, $5, $6, 'webhook')
     ON CONFLICT (record_id, repo_id, kind, ref) DO UPDATE SET updated_at = now()
     RETURNING id, (xmax = 0) AS created, notified_at`,
    [acc, input.recordId, input.repoId, clip(input.branch, MAX_REF), input.author ?? null, input.createdBy ?? null]);
  const r = rows[0]!;
  return { id: Number(r.id), created: r.created, notified: r.notified_at != null };
}

export interface MrLinkInput {
  recordId: number;
  repoId: number;
  iid: number;
  title: string;
  state: MrState;
  targetBranch: string | null;
  headSha: string | null;
  author?: string | null;
  createdBy?: number | null;
  landedEventId?: number | null;
  /** Закрывающий MR (Fixes/Closes/ветка задачи) — двигает статус и учитывается в ожидании слияния (#355). */
  resolving?: boolean;
}

/** Связать запись с MR; возвращает прежнее состояние — по нему решают, писать ли в ленту. */
export async function linkMr(input: MrLinkInput): Promise<{ id: number; previous: MrState | null }> {
  const acc = await accountId();
  const resolving = input.resolving ?? true;
  return tx(async (c) => {
    // Блокировка записи: open и update одного MR обрабатываются параллельно,
    // без неё второй упал бы на уникальном индексе.
    await c.query('SELECT 1 FROM records WHERE id = $1 AND account_id = $2 FOR UPDATE', [input.recordId, acc]);
    const prev = await c.query<{ id: string; state: MrState | null }>(
      `SELECT id, state FROM git_links WHERE record_id = $1 AND repo_id = $2 AND kind = 'mr' AND ref = $3 FOR UPDATE`,
      [input.recordId, input.repoId, String(input.iid)]);
    const landed = input.state === 'merged' && input.landedEventId != null;
    if (prev.rows[0]) {
      await c.query(
        `UPDATE git_links SET title = $2, state = $3, target_branch = $4, head_sha = COALESCE($5, head_sha),
                landed_at = CASE WHEN $6 AND landed_at IS NULL THEN now() ELSE landed_at END,
                landed_event_id = CASE WHEN $6 AND (landed_event_id IS NULL OR landed_event_id > $7::bigint)
                                       THEN $7::bigint ELSE landed_event_id END,
                resolving = $8,
                updated_at = now()
          WHERE id = $1`,
        [prev.rows[0].id, clip(input.title, MAX_TITLE), input.state, input.targetBranch, input.headSha, landed,
          input.landedEventId ?? null, resolving]);
      return { id: Number(prev.rows[0].id), previous: prev.rows[0].state };
    }
    const ins = await c.query<{ id: string }>(
      `INSERT INTO git_links (account_id, record_id, repo_id, kind, ref, title, author, created_by, source, state,
                              target_branch, head_sha, landed_at, landed_event_id, resolving)
       VALUES ($1, $2, $3, 'mr', $4, $5, $6, $7, 'webhook', $8, $9, $10,
               CASE WHEN $11 THEN now() END, CASE WHEN $11 THEN $12::bigint END, $13)
       RETURNING id`,
      [acc, input.recordId, input.repoId, String(input.iid), clip(input.title, MAX_TITLE), input.author ?? null,
        input.createdBy ?? null, input.state, input.targetBranch, input.headSha, landed, input.landedEventId ?? null,
        resolving]);
    return { id: Number(ins.rows[0]!.id), previous: null };
  });
}

/** Задача уже связана с этим MR. */
export async function hasMrLink(recordId: number, repoId: number, iid: number): Promise<boolean> {
  const r = await pool.query(
    `SELECT 1 FROM git_links WHERE account_id = $1 AND record_id = $2 AND repo_id = $3 AND kind = 'mr' AND ref = $4`,
    [await accountId(), recordId, repoId, String(iid)]);
  return (r.rowCount ?? 0) > 0;
}

/**
 * Есть ли у задачи другие открытые (draft или opened) закрывающие MR,
 * кроме указанного (repoId, iid). Используется при слиянии MR: задача ждёт,
 * пока не сольются все её закрывающие MR (GitLab #355).
 */
export async function hasOtherOpenResolvingMrs(
  recordId: number,
  excludeRepoId: number,
  excludeIid: number,
): Promise<boolean> {
  const acc = await accountId();
  const r = await pool.query(
    `SELECT 1 FROM git_links
      WHERE account_id = $1 AND record_id = $2 AND kind = 'mr'
        AND resolving = TRUE AND state IN ('draft', 'opened')
        AND NOT (repo_id = $3 AND ref = $4)
      LIMIT 1`,
    [acc, recordId, excludeRepoId, String(excludeIid)]);
  return (r.rowCount ?? 0) > 0;
}

/**
 * Работа по задаче объявлена законченной: есть влитый закрывающий MR или коммит с
 * «fixes», и нет открытых закрывающих MR. Простое упоминание задачи в коммите
 * выложенным делает код, но не всю задачу (GitLab #383).
 */
export async function isWorkFinished(recordId: number): Promise<boolean> {
  const r = await pool.query<{ finished: boolean | null }>(
    `SELECT bool_or(kind = 'commit' OR state = 'merged') AND NOT bool_or(kind = 'mr' AND state IN ('draft', 'opened')) AS finished
       FROM git_links
      WHERE account_id = $1 AND record_id = $2 AND resolving AND kind IN ('commit', 'mr')`,
    [await accountId(), recordId]);
  return r.rows[0]?.finished === true;
}

/**
 * Коммиты попали в основную ветку: отметить связи с ними (по префиксу хеша) и
 * влитые MR с этим коммитом слияния. По отметке выкладка находит свои задачи (#165).
 */
export async function markLanded(repoId: number, fullShas: readonly string[], eventId: number): Promise<number> {
  const shas = fullShas.map((s) => s.toLowerCase()).filter((s) => /^[0-9a-f]{40}$/.test(s));
  if (!shas.length) return 0;
  const acc = await accountId();
  // Коммит — первое попадание; MR — самое раннее событие из двух (merge и push
  // коммита слияния приходят в любом порядке), иначе выкладка его не увидит.
  const r = await pool.query(
    `UPDATE git_links l SET landed_at = COALESCE(l.landed_at, now()), landed_event_id = $3, updated_at = now()
      WHERE l.account_id = $1 AND l.repo_id = $2
        AND ((l.kind = 'commit' AND l.landed_event_id IS NULL
              AND EXISTS (SELECT 1 FROM unnest($4::text[]) s WHERE left(s, length(l.ref)) = l.ref))
          OR (l.kind = 'mr' AND l.state = 'merged' AND l.head_sha = ANY($4::text[])
              AND (l.landed_event_id IS NULL OR l.landed_event_id > $3)))`,
    [acc, repoId, eventId, shas]);
  return r.rowCount ?? 0;
}

/** Убрать связь с коммитом по хешу (любой длины от 7). Нет такой — 404. */
export async function unlinkCommit(recordId: number, sha: string): Promise<void> {
  const s = sha.trim().toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(s)) throw Object.assign(new Error('Коммит не найден'), { status: 404 });
  const acc = await accountId();
  const r = await pool.query(
    `DELETE FROM git_links WHERE account_id = $1 AND record_id = $2 AND kind = 'commit'
        AND (left($3, length(ref)) = ref OR left(ref, length($3)) = $3)`,
    [acc, recordId, s]);
  if (!r.rowCount) throw Object.assign(new Error('Коммит не найден'), { status: 404 });
}

export interface CommitView {
  /** Короткий хеш для показа (10 знаков). */
  sha: string;
  fullSha: string;
  url: string;
  title: string;
  author: string | null;
  agent: string | null;
  source: LinkSource;
  repo: string;
  landed: boolean;
  missing: boolean;
  at: string;
}

export interface MrView {
  iid: number;
  url: string;
  title: string;
  state: MrState | null;
  targetBranch: string | null;
  resolving: boolean;
  repo: string;
  at: string;
}

export interface BranchView { name: string; url: string; repo: string; at: string }

export interface RecordGitLinks {
  commits: CommitView[];
  mrs: MrView[];
  branches: BranchView[];
}

interface LinkRow {
  kind: 'commit' | 'branch' | 'mr';
  ref: string;
  title: string;
  author: string | null;
  agent: string | null;
  source: LinkSource;
  state: MrState | null;
  target_branch: string | null;
  resolving: boolean;
  landed_at: Date | null;
  missing: boolean;
  created_at: Date;
  provider: GitProvider;
  base_url: string;
  project_path: string;
}

/** Связи записи с кодом с готовыми ссылками — для карточки (#166). Новые — первыми. */
export async function recordGitLinks(recordId: number, db: Db = pool): Promise<RecordGitLinks> {
  const acc = await accountId();
  const { rows } = await db.query<LinkRow>(
    `SELECT l.kind, l.ref, l.title, l.author, l.agent, l.source, l.state, l.target_branch, l.resolving,
            l.landed_at, l.missing, l.created_at, r.provider, r.base_url, r.project_path
       FROM git_links l JOIN git_repos r ON r.id = l.repo_id
      WHERE l.account_id = $1 AND l.record_id = $2
      ORDER BY l.created_at DESC, l.id DESC`,
    [acc, recordId]);
  const out: RecordGitLinks = { commits: [], mrs: [], branches: [] };
  for (const r of rows) {
    const loc = { provider: r.provider, baseUrl: r.base_url, projectPath: r.project_path };
    const at = r.created_at.toISOString();
    if (r.kind === 'commit') {
      out.commits.push({
        sha: r.ref.slice(0, 10), fullSha: r.ref, url: buildGitUrl(loc, 'commit', r.ref), title: r.title,
        author: r.author, agent: r.agent, source: r.source, repo: r.project_path, landed: r.landed_at != null,
        missing: r.missing, at,
      });
    } else if (r.kind === 'mr') {
      out.mrs.push({
        iid: Number(r.ref), url: buildGitUrl(loc, 'mr', r.ref), title: r.title, state: r.state,
        targetBranch: r.target_branch, resolving: r.resolving !== false, repo: r.project_path, at,
      });
    } else {
      out.branches.push({ name: r.ref, url: buildGitUrl(loc, 'branch', r.ref), repo: r.project_path, at });
    }
  }
  return out;
}

/**
 * Совпадение связи в источнике `s` и цели `t`: для коммитов — по префиксу SHA
 * (7-значный и 40-значный хеш одного коммита считаются одной связью, #644),
 * для веток и MR — точное совпадение `ref`.
 */
const SAME_GIT_LINK_SQL = `t.account_id = s.account_id AND t.repo_id = s.repo_id AND t.kind = s.kind
  AND (t.ref = s.ref
    OR (s.kind = 'commit' AND (left(t.ref, length(s.ref)) = s.ref OR left(s.ref, length(t.ref)) = t.ref)))`;

/**
 * При объединении записей связи с кодом переезжают в цель, дубли не плодятся (records-merge.ts).
 * При совпадении связи (включая короткий и полный SHA коммита, #644) целевая строка
 * сохраняет более длинный хеш, объединяет `resolving = t.resolving OR s.resolving` (#645)
 * и дозаполняет недостающие метаданные из источника.
 */
export async function moveGitLinks(c: pg.PoolClient, sourceId: number, targetId: number): Promise<void> {
  if (sourceId === targetId) return;
  await c.query(
    `WITH matched AS (
       SELECT DISTINCT ON (s.id)
         s.id AS src_id,
         t.id AS tgt_id,
         s.ref AS s_ref,
         s.title AS s_title,
         s.author AS s_author,
         s.agent AS s_agent,
         s.agent_user_id AS s_agent_user_id,
         s.created_by AS s_created_by,
         s.source AS s_source,
         s.state AS s_state,
         s.target_branch AS s_target_branch,
         s.head_sha AS s_head_sha,
         s.landed_at AS s_landed_at,
         s.landed_event_id AS s_landed_event_id,
         s.notified_at AS s_notified_at,
         s.missing AS s_missing,
         s.legacy AS s_legacy,
         s.resolving AS s_resolving
       FROM git_links s
       JOIN git_links t
         ON t.record_id = $2 AND ${SAME_GIT_LINK_SQL}
       WHERE s.record_id = $1
       ORDER BY s.id, (t.ref = s.ref) DESC, length(t.ref) DESC, t.id ASC
     ),
     merged AS (
       SELECT
         tgt_id,
         (array_agg(s_ref ORDER BY length(s_ref) DESC, src_id ASC))[1] AS s_ref,
         COALESCE((array_agg(s_title ORDER BY src_id ASC) FILTER (WHERE s_title <> ''))[1], '') AS s_title,
         (array_agg(s_author ORDER BY src_id ASC) FILTER (WHERE s_author IS NOT NULL))[1] AS s_author,
         (array_agg(s_agent ORDER BY src_id ASC) FILTER (WHERE s_agent IS NOT NULL))[1] AS s_agent,
         (array_agg(s_agent_user_id ORDER BY src_id ASC) FILTER (WHERE s_agent_user_id IS NOT NULL))[1] AS s_agent_user_id,
         (array_agg(s_created_by ORDER BY src_id ASC) FILTER (WHERE s_created_by IS NOT NULL))[1] AS s_created_by,
         bool_or(s_source = 'webhook') AS has_webhook,
         bool_or(s_state = 'merged') AS has_merged_state,
         (array_agg(s_state ORDER BY src_id ASC) FILTER (WHERE s_state IS NOT NULL))[1] AS s_state,
         (array_agg(s_target_branch ORDER BY src_id ASC) FILTER (WHERE s_target_branch IS NOT NULL))[1] AS s_target_branch,
         (array_agg(s_head_sha ORDER BY src_id ASC) FILTER (WHERE s_head_sha IS NOT NULL))[1] AS s_head_sha,
         min(s_landed_at) AS s_landed_at,
         min(s_landed_event_id) AS s_landed_event_id,
         min(s_notified_at) AS s_notified_at,
         bool_and(s_missing) AS all_missing,
         (array_agg(s_legacy ORDER BY src_id ASC) FILTER (WHERE s_legacy IS NOT NULL))[1] AS s_legacy,
         bool_or(s_resolving) AS s_resolving
       FROM matched
       GROUP BY tgt_id
     )
     UPDATE git_links t
        SET ref = CASE
                    WHEN t.kind = 'commit' AND length(m.s_ref) > length(t.ref)
                     AND NOT EXISTS (
                       SELECT 1 FROM git_links dup
                        WHERE dup.record_id = t.record_id AND dup.repo_id = t.repo_id
                          AND dup.kind = t.kind AND dup.ref = m.s_ref AND dup.id <> t.id
                     )
                    THEN m.s_ref
                    ELSE t.ref
                  END,
            title = CASE WHEN t.title = '' THEN m.s_title ELSE t.title END,
            author = COALESCE(t.author, m.s_author),
            agent = COALESCE(t.agent, m.s_agent),
            agent_user_id = COALESCE(t.agent_user_id, m.s_agent_user_id),
            created_by = COALESCE(t.created_by, m.s_created_by),
            source = CASE WHEN m.has_webhook THEN 'webhook' ELSE t.source END,
            state = CASE WHEN t.state = 'merged' OR m.has_merged_state THEN 'merged' ELSE COALESCE(t.state, m.s_state) END,
            target_branch = COALESCE(t.target_branch, m.s_target_branch),
            head_sha = COALESCE(t.head_sha, m.s_head_sha),
            landed_at = CASE
                          WHEN t.landed_at IS NULL THEN m.s_landed_at
                          WHEN m.s_landed_at IS NULL THEN t.landed_at
                          ELSE LEAST(t.landed_at, m.s_landed_at)
                        END,
            landed_event_id = CASE
                                WHEN t.landed_event_id IS NULL THEN m.s_landed_event_id
                                WHEN m.s_landed_event_id IS NULL THEN t.landed_event_id
                                ELSE LEAST(t.landed_event_id, m.s_landed_event_id)
                              END,
            notified_at = COALESCE(t.notified_at, m.s_notified_at),
            missing = t.missing AND m.all_missing,
            legacy = COALESCE(t.legacy, m.s_legacy),
            resolving = t.resolving OR m.s_resolving,
            updated_at = now()
       FROM merged m
      WHERE t.id = m.tgt_id`,
    [sourceId, targetId]);
  await c.query(
    `UPDATE git_links s SET record_id = $2, updated_at = now()
      WHERE s.record_id = $1
        AND NOT EXISTS (SELECT 1 FROM git_links t
                         WHERE t.record_id = $2 AND ${SAME_GIT_LINK_SQL})`,
    [sourceId, targetId]);
  await c.query(
    `DELETE FROM git_links s
      WHERE s.record_id = $1
        AND EXISTS (SELECT 1 FROM git_links t
                     WHERE t.record_id = $2 AND ${SAME_GIT_LINK_SQL})`,
    [sourceId, targetId]);
}
