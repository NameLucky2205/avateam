// Блок «Ждут моего ревью» на экране «Моя работа» (GitLab #388).
//
// Собирает открытые (не черновые и ещё не одобренные этим сотрудником) MR из
// журнала вебхуков git_events, где сотрудник указан ревьюером (по e-mail,
// логину или полному имени «имя фамилия»). События сводятся по времени MR, как
// в code-path-rules.ts: запоздалый вебхук не оживляет влитый MR, а автор
// берётся из события открытия. Учитывает видимость проектов репозитория и задач.
import { pool } from '../db.js';
import { buildGitUrl, type GitProvider, type RepoLocation } from '../git/urls.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { personDisplayName } from '../user-name.js';
import { hiddenProjectRecordIds, memberProjectIdsAmong, type ReadScope } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';

const REVIEW_JOURNAL_LIMIT = 5000;

export interface GitReviewerCandidate {
  username?: string | null;
  email?: string | null;
  name?: string | null;
}

export interface ViewerGitIdentity {
  login: string;
  email: string;
  name: string;
}

export interface MrReviewEvent {
  id: number;
  repoId: number;
  iid: number;
  title: string | null;
  state: string | null;
  action: string | null;
  draft: boolean;
  source: string | null;
  target: string | null;
  updatedAt: string | null;
  receivedAt: Date | string;
  eventUser: GitReviewerCandidate | null;
  reviewers: readonly GitReviewerCandidate[];
}

export interface PendingReviewMr {
  repoId: number;
  iid: number;
  title: string;
  author: string | null;
  sourceBranch: string | null;
  targetBranch: string | null;
  updatedAt: string;
}

export interface WorkReview extends PendingReviewMr {
  repoName: string;
  url: string;
  projectId: number | null;
  projectName: string | null;
  recordId: number | null;
  recordKey: string | null;
  recordTitle: string | null;
}

const norm = (value: string | null | undefined): string =>
  (value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** Совпадает ли пользователь из события GitLab с сотрудником ERP (email → login → полное имя). */
export function matchesGitIdentity(
  candidate: GitReviewerCandidate | null | undefined,
  identity: ViewerGitIdentity,
): boolean {
  if (!candidate) return false;
  const email = norm(identity.email);
  const login = norm(identity.login);
  const name = norm(identity.name);
  if (!email && !login && name.length < 3) return false;
  const rEmail = norm(candidate.email);
  if (email && rEmail && rEmail === email) return true;
  const rUser = norm(candidate.username);
  if (login && rUser && rUser === login) return true;
  const rName = norm(candidate.name);
  if (name.length >= 3 && rName && rName === name) return true;
  return false;
}

/** Совпадает ли хотя бы один из ревьюеров MR с сотрудником ERP. */
export function matchesGitReviewer(
  reviewers: readonly GitReviewerCandidate[],
  identity: ViewerGitIdentity,
): boolean {
  return reviewers.some((r) => matchesGitIdentity(r, identity));
}

function eventTimeMs(updatedAt: string | null, receivedAt: Date | string): number {
  if (updatedAt) {
    const parsed = Date.parse(updatedAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  const fallback = Date.parse(String(receivedAt));
  return Number.isFinite(fallback) ? fallback : 0;
}

function eventState(ev: Pick<MrReviewEvent, 'state' | 'action' | 'draft'>): 'merged' | 'closed' | 'draft' | 'opened' {
  if (ev.state === 'merged' || ev.action === 'merge') return 'merged';
  if (ev.state === 'closed' || ev.action === 'close') return 'closed';
  return ev.draft ? 'draft' : 'opened';
}

/**
 * Свести события MR по (repoId, iid) в очередь ревью сотрудника (GitLab #388):
 *   • хронологический порядок по (updatedAt ?? receivedAt, id);
 *   • merged поглощает запоздалые open/update-вебхуки (как currentMrs в code-path-rules.ts);
 *   • автор берётся из action === 'open', иначе из самого раннего события;
 *   • MR, уже одобренный сотрудником (approved/approval без последующего unapproved/reopen),
 *     уходит из его очереди ревью.
 */
export function reducePendingReviews(
  events: readonly MrReviewEvent[],
  identity: ViewerGitIdentity,
): PendingReviewMr[] {
  const groups = new Map<string, MrReviewEvent[]>();
  for (const ev of events) {
    const key = `${ev.repoId}:${ev.iid}`;
    const list = groups.get(key);
    if (list) list.push(ev);
    else groups.set(key, [ev]);
  }

  const out: PendingReviewMr[] = [];
  for (const list of groups.values()) {
    const ordered = list
      .map((ev) => ({ ev, state: eventState(ev), ms: eventTimeMs(ev.updatedAt, ev.receivedAt) }))
      .sort((a, b) => a.ms - b.ms || a.ev.id - b.ev.id);

    // Влитый MR заново не открывают: запоздавшее событие его не оживляет.
    const merged = ordered.find((x) => x.state === 'merged');
    if (merged) continue;
    const last = ordered.at(-1)!;
    if (last.state !== 'opened') continue;
    if (!matchesGitReviewer(last.ev.reviewers, identity)) continue;

    // Уже одобренный этим сотрудником MR (без последующего снятия одобрения/reopen) не ждёт его ревью.
    let approvedByMe = false;
    for (const { ev } of ordered) {
      if (ev.action === 'reopen') {
        approvedByMe = false;
        continue;
      }
      if (!matchesGitIdentity(ev.eventUser, identity)) continue;
      if (ev.action === 'approved' || ev.action === 'approval') approvedByMe = true;
      else if (ev.action === 'unapproved' || ev.action === 'unapproval') approvedByMe = false;
    }
    if (approvedByMe) continue;

    const opener = ordered.find((x) => x.ev.action === 'open') ?? ordered[0]!;
    out.push({
      repoId: last.ev.repoId,
      iid: last.ev.iid,
      title: (last.ev.title ?? '').trim() || `MR !${last.ev.iid}`,
      author: opener.ev.eventUser?.name ?? null,
      sourceBranch: last.ev.source ?? null,
      targetBranch: last.ev.target ?? null,
      updatedAt: new Date(last.ms).toISOString(),
    });
  }

  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.repoId - b.repoId || b.iid - a.iid);
}

interface VisibleRepo extends RepoLocation {
  id: number;
  name: string;
  projectId: number | null;
  projectName: string | null;
}

async function scopeForIds(viewer: Viewer, ids: readonly number[], hiddenIds: readonly number[]): Promise<ReadScope> {
  if (viewer.role !== 'member') return { hiddenIds: [...hiddenIds] };
  return {
    hiddenIds: [...hiddenIds],
    memberProjectIds: ids.length ? await memberProjectIdsAmong(viewer.userId, ids) : [],
  };
}

/**
 * Репозитории аккаунта, которые не привязаны ни к одному скрытому или удалённому
 * проекту (как reposOfClosedProjects в code-path.ts). Для member требуем наличие
 * хотя бы одного видимого активного проекта у репозитория.
 */
async function visibleReposFor(
  acc: number,
  viewer: Viewer,
  hiddenIds: readonly number[],
): Promise<Map<number, VisibleRepo>> {
  const [reposRes, linksRes] = await Promise.all([
    pool.query<{
      id: string; title: string | null; provider: GitProvider; base_url: string; project_path: string;
    }>(
      `SELECT id, title, provider, base_url, project_path
         FROM git_repos
        WHERE account_id = $1`,
      [acc],
    ),
    // Без JOIN records / deleted_at IS NULL: репозиторий, привязанный к скрытому
    // или мягко удалённому закрытому проекту, тоже должен отсечься в closedRepos.
    pool.query<{ repo_id: string; project_id: string }>(
      `SELECT repo_id, project_id
         FROM project_repos
        WHERE account_id = $1
        ORDER BY project_id ASC`,
      [acc],
    ),
  ]);
  if (!reposRes.rows.length) return new Map();

  const allProjectIds = [...new Set(linksRes.rows.map((r) => Number(r.project_id)))];
  const openProjects = new Map<number, string>();
  if (allProjectIds.length > 0) {
    const params: unknown[] = [acc, allProjectIds];
    const scope = recordReadScopeSql(viewer, params, await scopeForIds(viewer, allProjectIds, hiddenIds));
    const openRes = await pool.query<{ id: string; title: string }>(
      `SELECT r.id, r.title FROM records r
        WHERE r.account_id = $1 AND r.deleted_at IS NULL AND r.id = ANY($2::bigint[]) ${scope}`,
      params,
    );
    for (const row of openRes.rows) openProjects.set(Number(row.id), row.title);
  }

  const closedRepos = new Set<number>();
  const primaryProjectOfRepo = new Map<number, { id: number; title: string }>();
  for (const link of linksRes.rows) {
    const repoId = Number(link.repo_id);
    const projectId = Number(link.project_id);
    const title = openProjects.get(projectId);
    if (title === undefined) {
      closedRepos.add(repoId);
    } else if (!primaryProjectOfRepo.has(repoId)) {
      primaryProjectOfRepo.set(repoId, { id: projectId, title });
    }
  }

  const out = new Map<number, VisibleRepo>();
  for (const r of reposRes.rows) {
    const id = Number(r.id);
    if (closedRepos.has(id)) continue;
    const proj = primaryProjectOfRepo.get(id) ?? null;
    if (viewer.role === 'member' && proj === null) continue;
    out.set(id, {
      id,
      name: r.title || r.project_path,
      provider: r.provider,
      baseUrl: r.base_url,
      projectPath: r.project_path,
      projectId: proj?.id ?? null,
      projectName: proj?.title ?? null,
    });
  }
  return out;
}

interface RawMrEventRow {
  id: string;
  repo_id: string;
  received_at: Date | string;
  iid: string | null;
  title: string | null;
  state: string | null;
  action: string | null;
  draft: boolean;
  source: string | null;
  target: string | null;
  updated_at: string | null;
  user_username: string | null;
  user_email: string | null;
  user_name: string | null;
  reviewers: GitReviewerCandidate[] | null;
}

/** Открытые MR, где текущий сотрудник назначен ревьюером и ещё не одобрил их. */
export async function readMyReviews(
  acc: number,
  viewer: Viewer,
  limit: number,
  knownHiddenIds?: readonly number[],
): Promise<{ items: WorkReview[]; total: number }> {
  if (viewer.isStaff === false || limit <= 0) return { items: [], total: 0 };

  const hiddenIds = knownHiddenIds ?? await hiddenProjectRecordIds(viewer.userId);
  const [userRes, repos] = await Promise.all([
    pool.query<{ login: string; email: string; name: string | null; surname: string | null }>(
      `SELECT COALESCE(login, '') AS login, COALESCE(email, '') AS email, name, surname
         FROM users WHERE id = $1 AND account_id = $2`,
      [viewer.userId, acc],
    ),
    visibleReposFor(acc, viewer, hiddenIds),
  ]);
  const user = userRes.rows[0];
  if (!user || repos.size === 0) return { items: [], total: 0 };
  const identity: ViewerGitIdentity = {
    login: user.login,
    email: user.email,
    name: personDisplayName(user.name, user.surname) ?? '',
  };
  if (!norm(identity.email) && !norm(identity.login) && norm(identity.name).length < 3) {
    return { items: [], total: 0 };
  }

  const repoIds = [...repos.keys()];
  const { rows: mrRows } = await pool.query<RawMrEventRow>(
    `WITH recent AS (
       SELECT id, repo_id, payload, received_at
         FROM git_events
        WHERE account_id = $1 AND repo_id = ANY($2::bigint[]) AND event_kind = 'merge_request'
        ORDER BY id DESC
        LIMIT $3
     )
     SELECT e.id, e.repo_id, e.received_at, a.iid, a.title, a.state, a.action,
            COALESCE(a.draft, a.work_in_progress, false) AS draft,
            a.source_branch AS source, a.target_branch AS target, a.updated_at,
            p."user"->>'username' AS user_username,
            p."user"->>'email' AS user_email,
            p."user"->>'name' AS user_name,
            COALESCE(
              (SELECT jsonb_agg(jsonb_build_object(
                 'username', x->>'username', 'email', x->>'email', 'name', x->>'name'
               ))
                 FROM jsonb_array_elements(
                   CASE WHEN jsonb_typeof(p.reviewers) = 'array' THEN p.reviewers ELSE '[]'::jsonb END
                 ) x),
              '[]'::jsonb
            ) AS reviewers
       FROM recent e
       CROSS JOIN LATERAL jsonb_to_record(e.payload) AS p(object_attributes jsonb, "user" jsonb, reviewers jsonb)
       CROSS JOIN LATERAL jsonb_to_record(
         CASE WHEN jsonb_typeof(p.object_attributes) = 'object' THEN p.object_attributes ELSE '{}'::jsonb END
       ) AS a(
         iid text, title text, state text, action text, draft boolean, work_in_progress boolean,
         source_branch text, target_branch text, updated_at text
       )
      WHERE a.iid ~ '^[0-9]+$'`,
    [acc, repoIds, REVIEW_JOURNAL_LIMIT],
  );

  const matched = reducePendingReviews(
    mrRows.map((row) => ({
      id: Number(row.id),
      repoId: Number(row.repo_id),
      iid: Number(row.iid),
      title: row.title,
      state: row.state,
      action: row.action,
      draft: row.draft,
      source: row.source,
      target: row.target,
      updatedAt: row.updated_at,
      receivedAt: row.received_at,
      eventUser: row.user_username || row.user_email || row.user_name
        ? { username: row.user_username, email: row.user_email, name: row.user_name }
        : null,
      reviewers: Array.isArray(row.reviewers) ? row.reviewers : [],
    })),
    identity,
  );

  const total = matched.length;
  const page = matched.slice(0, limit);
  if (!page.length) return { items: [], total: 0 };

  // Дочитываем привязанные задачи ERP с проверкой прав видимости.
  const pageRepoIds = [...new Set(page.map((m) => m.repoId))];
  const pageRefs = [...new Set(page.map((m) => String(m.iid)))];
  const linkRes = await pool.query<{ repo_id: string; ref: string; record_id: string }>(
    `SELECT repo_id, ref, record_id
       FROM git_links
      WHERE account_id = $1 AND kind = 'mr' AND repo_id = ANY($2::bigint[]) AND ref = ANY($3::text[])
      ORDER BY id ASC`,
    [acc, pageRepoIds, pageRefs],
  );
  const candidateRecordIds = [...new Set(linkRes.rows.map((l) => Number(l.record_id)))];
  const visibleTaskById = new Map<number, { title: string; key: string }>();
  if (candidateRecordIds.length > 0) {
    const tParams: unknown[] = [acc, candidateRecordIds];
    const tScope = recordReadScopeSql(viewer, tParams, await scopeForIds(viewer, candidateRecordIds, hiddenIds));
    const [taskRes, keys] = await Promise.all([
      pool.query<{ id: string; title: string }>(
        `SELECT r.id, r.title FROM records r
          WHERE r.account_id = $1 AND r.deleted_at IS NULL AND r.id = ANY($2::bigint[]) ${tScope}`,
        tParams,
      ),
      projectKeysOfRecords(candidateRecordIds, acc),
    ]);
    const keyOf = taskKeyFormatter(keys);
    for (const t of taskRes.rows) {
      const id = Number(t.id);
      visibleTaskById.set(id, { title: t.title, key: keyOf(id) });
    }
  }
  const taskByMr = new Map<string, { id: number; key: string; title: string }>();
  for (const link of linkRes.rows) {
    const key = `${Number(link.repo_id)}:${link.ref}`;
    if (taskByMr.has(key)) continue;
    const recId = Number(link.record_id);
    const visible = visibleTaskById.get(recId);
    if (visible) taskByMr.set(key, { id: recId, ...visible });
  }

  const items: WorkReview[] = page.map((m) => {
    const repo = repos.get(m.repoId)!;
    const task = taskByMr.get(`${m.repoId}:${m.iid}`) ?? null;
    return {
      ...m,
      repoName: repo.name,
      url: buildGitUrl(repo, 'mr', String(m.iid)),
      projectId: repo.projectId,
      projectName: repo.projectName,
      recordId: task?.id ?? null,
      recordKey: task?.key ?? null,
      recordTitle: task?.title ?? null,
    };
  });

  return { items, total };
}
