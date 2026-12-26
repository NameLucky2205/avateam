// Задачи GitLab → проект ERP (GitLab #372).
//
// Репозиторий привязан к проекту на вкладке «Код» (project_repos). Отсюда два следствия:
//   • новая задача GitLab из такого репозитория сразу получает проект — `projectForRepo` (project-repo.ts);
//   • открытые задачи репозитория можно завести в проект одним действием — `syncProjectIssues`:
//     та же `syncGitLabIssue`, что у вебхука и исторического переноса, без уведомлений,
//     с меткой партии для отката; задача без доски ставится на первую открытую доску проекта.
// Ничего не удаляется: задача, уже стоящая на какой-то доске или в другом проекте, остаётся где была.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import type { Viewer } from '../records.js';
import { syncGitLabIssue, type GitLabIssueInput } from '../integrations/gitlab-issue.js';
import { moveRecord } from './boards.js';
import { httpError } from './intake-common.js';
import { t } from '@avateam/shared';

export interface GitLabApiIssue {
  id?: number; iid: number; title: string; description?: string | null; state?: string | null;
  web_url?: string | null; labels?: string[]; due_date?: string | null; updated_at?: string;
  author?: { username?: string | null } | null;
}

/** Задача из ответа GitLab API → вход общей синхронизации. Действие — «обновление»: статус в ERP назад не двигается. */
export function issueInputOf(repoPath: string, issue: GitLabApiIssue): GitLabIssueInput {
  return {
    repoPath, iid: issue.iid, issueId: issue.id ?? null, title: issue.title, description: issue.description ?? null,
    state: issue.state ?? 'opened', action: 'update', webUrl: issue.web_url ?? null,
    labels: issue.labels ?? [], authorUsername: issue.author?.username ?? null,
    dueDate: issue.due_date ?? null, ...(issue.updated_at ? { updatedAt: issue.updated_at } : {}),
  };
}

export interface ProjectIssueSyncResult {
  repos: string[];
  total: number;
  created: number;
  updated: number;
  /** Пропущены защитой от петель или как неизменённые. */
  skipped: number;
  /** Поставлены на доску проекта этим запуском. */
  placed: number;
  errors: Array<{ issue: string; error: string }>;
  boardId: number | null;
  sourceTag: string;
}

export interface ProjectIssueSyncDeps {
  listRepos: (acc: number, projectId: number) => Promise<Array<{ baseUrl: string; projectPath: string }>>;
  fetchIssues: (baseUrl: string, projectPath: string) => Promise<GitLabApiIssue[]>;
  sync: typeof syncGitLabIssue;
  /** Первая открытая доска проекта и её первая колонка. */
  targetColumn: (acc: number, projectId: number) => Promise<{ boardId: number; columnId: number } | null>;
  /** Привязать задачу к проекту, если проекта у неё нет; вернуть, стоит ли она хоть на одной доске. */
  adopt: (acc: number, recordId: number, projectId: number) => Promise<{ onBoard: boolean; foreign: boolean }>;
  place: (recordId: number, columnId: number, viewer: Viewer) => Promise<void>;
}

const PER_PAGE = 100;
const MAX_PAGES = 30;

function originOfHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Токен GITLAB_TOKEN уходит только на доверенный origin (GITLAB_URL).
 * В production без заданного GITLAB_URL — fail-closed (false), чтобы репозиторий
 * с подменённым base_url не мог увести токен на сторонний сервер.
 */
export function isTrustedGitLabBaseUrl(baseUrl: string, trustedUrl = process.env.GITLAB_URL): boolean {
  const targetOrigin = originOfHttpUrl(baseUrl);
  if (!targetOrigin) return false;
  const configured = (trustedUrl || '').trim();
  if (!configured) return process.env.NODE_ENV !== 'production';
  const trustedOrigin = originOfHttpUrl(configured);
  return trustedOrigin !== null && targetOrigin === trustedOrigin;
}

async function fetchOpenIssues(baseUrl: string, projectPath: string): Promise<GitLabApiIssue[]> {
  const token = (process.env.GITLAB_TOKEN || '').trim();
  if (!token) throw httpError(409, 'На сервере не задан доступ к GitLab (GITLAB_TOKEN): перенос задач недоступен');
  if (!isTrustedGitLabBaseUrl(baseUrl)) {
    throw httpError(409, 'Адрес репозитория не совпадает с доверенным GITLAB_URL: отправка токена запрещена');
  }
  const out: GitLabApiIssue[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = `${baseUrl.replace(/\/+$/, '')}/api/v4/projects/${encodeURIComponent(projectPath)}/issues`
      + `?state=opened&per_page=${PER_PAGE}&page=${page}&order_by=created_at&sort=asc`;
    const res = await fetch(url, {
      headers: { 'PRIVATE-TOKEN': token },
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw httpError(502, t('GitLab ответил {v0} на список задач {v1}', { v0: res.status, v1: projectPath }));
    const batch = await res.json() as GitLabApiIssue[];
    out.push(...batch);
    if (batch.length < PER_PAGE) break;
  }
  return out;
}

const defaultDeps: ProjectIssueSyncDeps = {
  async listRepos(acc, projectId) {
    const { rows } = await pool.query<{ baseUrl: string; projectPath: string }>(
      `SELECT g.base_url AS "baseUrl", g.project_path AS "projectPath"
         FROM project_repos pr JOIN git_repos g ON g.id = pr.repo_id AND g.account_id = pr.account_id
        WHERE pr.account_id = $1 AND pr.project_id = $2 ORDER BY g.project_path`,
      [acc, projectId]);
    return rows;
  },
  fetchIssues: fetchOpenIssues,
  sync: syncGitLabIssue,
  async targetColumn(acc, projectId) {
    const { rows } = await pool.query<{ boardId: number | string; columnId: number | string }>(
      `SELECT b.id AS "boardId", c.id AS "columnId"
         FROM boards b JOIN board_columns c ON c.board_id = b.id
        WHERE b.account_id = $1 AND b.project_id = $2 AND b.archived_at IS NULL AND b.closed_at IS NULL
        ORDER BY (b.kind = 'standard') DESC, b.id, (CASE WHEN c.stage = 'backlog' THEN 0 ELSE 1 END), c.position, c.id
        LIMIT 1`,
      [acc, projectId]);
    return rows[0] ? { boardId: Number(rows[0].boardId), columnId: Number(rows[0].columnId) } : null;
  },
  async adopt(acc, recordId, projectId) {
    const { rows } = await pool.query<{ projectId: number | string | null; onBoard: boolean }>(
      `UPDATE records r SET project_id = COALESCE(r.project_id, $3)
        WHERE r.id = $2 AND r.account_id = $1 AND r.deleted_at IS NULL
        RETURNING r.project_id AS "projectId",
                  EXISTS (SELECT 1 FROM record_locations l WHERE l.record_id = r.id AND l.account_id = r.account_id) AS "onBoard"`,
      [acc, recordId, projectId]);
    const row = rows[0];
    if (!row) return { onBoard: true, foreign: true };
    return { onBoard: row.onBoard, foreign: Number(row.projectId) !== projectId };
  },
  async place(recordId, columnId, viewer) {
    await moveRecord(recordId, columnId, viewer.userId, undefined, undefined, viewer);
  },
};

/** Завести открытые задачи GitLab из репозиториев проекта в проект. Повторный запуск дублей не создаёт. */
export async function syncProjectIssues(
  projectId: number, viewer: Viewer, custom: Partial<ProjectIssueSyncDeps> = {},
): Promise<ProjectIssueSyncResult> {
  const deps = { ...defaultDeps, ...custom };
  const acc = await accountId();
  const repos = await deps.listRepos(acc, projectId);
  if (!repos.length) throw httpError(409, 'К проекту не привязан ни один репозиторий: отметьте его на вкладке «Код»');
  const target = await deps.targetColumn(acc, projectId);
  const sourceTag = `project-sync-${projectId}`;
  const result: ProjectIssueSyncResult = {
    repos: repos.map((r) => r.projectPath), total: 0, created: 0, updated: 0, skipped: 0, placed: 0,
    errors: [], boardId: target?.boardId ?? null, sourceTag,
  };
  for (const repo of repos) {
    const repoPath = repo.projectPath.toLowerCase();
    for (const issue of await deps.fetchIssues(repo.baseUrl, repo.projectPath)) {
      result.total += 1;
      try {
        const synced = await deps.sync(issueInputOf(repoPath, issue), { projectId, silent: true, sourceTag });
        if (synced.created) result.created += 1;
        else if (synced.outcome === 'updated') result.updated += 1;
        else result.skipped += 1;
        if (synced.recordId == null) continue;
        const state = await deps.adopt(acc, synced.recordId, projectId);
        // Задача чужого проекта или уже стоящая на доске остаётся где была.
        if (target && !state.onBoard && !state.foreign) {
          await deps.place(synced.recordId, target.columnId, viewer);
          result.placed += 1;
        }
      } catch (e) {
        result.errors.push({ issue: `${repo.projectPath}#${issue.iid}`, error: e instanceof Error ? e.message : 'ошибка' });
      }
    }
  }
  return result;
}
