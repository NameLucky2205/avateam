// Исходящая синхронизация при отклонении задачи во входящих ERP → закрытие GitLab issue (#354).
// Токен никогда не попадает в логи/ответы; при отсутствии токена или сбое сети
// операция в ERP не падает — возвращается `{ synced: false, note }`.

import { pool } from '../db.js';
import { log } from '../logger.js';
import { accountId } from '../metamodel.js';
import { ERP_ORIGIN_MARKER } from './gitlab-issue-labels.js';

const lg = log('gitlab-issue');

export interface CloseGitLabIssueResult {
  synced: boolean;
  note: string;
}

export interface CloseGitLabIssueDeps {
  accountId: () => Promise<number>;
  findLinkAndBaseUrl: (acc: number, recordId: number) => Promise<{
    repoPath: string;
    issueIid: number;
    baseUrl: string;
  } | null>;
  getToken: () => string;
  fetchImpl: typeof fetch;
}

function originOfUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return `${u.protocol}//${u.host}`.toLowerCase();
  } catch {
    return null;
  }
}

export function isTrustedGitLabOrigin(baseUrl: string, trustedUrl = process.env.GITLAB_URL): boolean {
  const targetOrigin = originOfUrl(baseUrl);
  if (!targetOrigin) return false;
  const trusted = (trustedUrl || '').trim();
  if (!trusted) return process.env.NODE_ENV !== 'production';
  const trustedOrigin = originOfUrl(trusted);
  return trustedOrigin !== null && targetOrigin === trustedOrigin;
}

function redactToken(text: string, token: string): string {
  if (!token) return text;
  return text.split(token).join('[REDACTED]');
}

const defaultCloseDeps: CloseGitLabIssueDeps = {
  accountId,
  async findLinkAndBaseUrl(acc, recordId) {
    const { rows } = await pool.query<{
      repoPath: string;
      issueIid: number;
      webUrl: string | null;
      repoBaseUrl: string | null;
    }>(
      `SELECT l.repo_path AS "repoPath",
              l.issue_iid AS "issueIid",
              l.web_url AS "webUrl",
              gr.base_url AS "repoBaseUrl"
         FROM git_issue_links l
         LEFT JOIN git_repos gr
           ON gr.account_id = l.account_id
          AND lower(gr.project_path) = lower(l.repo_path)
        WHERE l.account_id = $1 AND l.record_id = $2
        ORDER BY l.id DESC
        LIMIT 1`,
      [acc, recordId],
    );
    const row = rows[0];
    if (!row) return null;
    const baseUrl = (
      row.repoBaseUrl
      || originOfUrl(row.webUrl)
      || (process.env.GITLAB_URL || '').trim()
    ).replace(/\/+$/, '');
    return {
      repoPath: row.repoPath,
      issueIid: Number(row.issueIid),
      baseUrl,
    };
  },
  getToken: () => (process.env.GITLAB_TOKEN || '').trim(),
  fetchImpl: fetch,
};

/** Есть ли у сервера доступ на запись в GitLab. Без него экран говорит об этом до отклонения (#381). */
export function gitLabWriteAccess(getToken: () => string = defaultCloseDeps.getToken): { available: boolean; reason: string | null } {
  return getToken().trim()
    ? { available: true, reason: null }
    : { available: false, reason: 'на сервере не настроен доступ к GitLab' };
}

/** Закрыть связанный GitLab issue с комментарием-причиной при отклонении задачи во входящих (#354). */
export async function closeGitLabIssueForRecord(
  recordId: number,
  reason: string,
  customDeps: Partial<CloseGitLabIssueDeps> = {},
): Promise<CloseGitLabIssueResult> {
  return changeGitLabIssue(recordId, 'close', `Отклонено в ERP: ${reason.trim()}`, customDeps);
}

/** Открыть GitLab issue заново, когда отклонённую задачу вернули в «Разбор» (#381). */
export async function reopenGitLabIssueForRecord(
  recordId: number,
  customDeps: Partial<CloseGitLabIssueDeps> = {},
): Promise<CloseGitLabIssueResult> {
  return changeGitLabIssue(recordId, 'reopen', 'Возвращено в разбор в ERP', customDeps);
}

async function changeGitLabIssue(
  recordId: number,
  event: 'close' | 'reopen',
  text: string,
  customDeps: Partial<CloseGitLabIssueDeps>,
): Promise<CloseGitLabIssueResult> {
  const closing = event === 'close';
  const deps: CloseGitLabIssueDeps = { ...defaultCloseDeps, ...customDeps };
  const acc = await deps.accountId();
  const link = await deps.findLinkAndBaseUrl(acc, recordId);
  if (!link) {
    return { synced: false, note: 'Нет связанного GitLab issue' };
  }

  const token = deps.getToken().trim();
  if (!token) {
    lg.warn({ recordId, repoPath: link.repoPath, issueIid: link.issueIid },
      `не задан GITLAB_TOKEN — связанный GitLab issue не ${closing ? 'закрыт' : 'открыт'}`);
    return {
      synced: false,
      note: closing
        ? 'Не задан GITLAB_TOKEN: задача отклонена в ERP, закройте issue в GitLab вручную'
        : 'Не задан GITLAB_TOKEN: задача возвращена в ERP, откройте issue в GitLab вручную',
    };
  }

  if (!isTrustedGitLabOrigin(link.baseUrl)) {
    lg.warn(
      { recordId, repoPath: link.repoPath, issueIid: link.issueIid },
      'origin GitLab не совпадает с доверенным GITLAB_URL — токен не отправлен',
    );
    return {
      synced: false,
      note: 'Адрес репозитория не совпадает с доверенным GITLAB_URL: токен не отправлен',
    };
  }

  const projectEncoded = encodeURIComponent(link.repoPath);
  const issueBase = `${link.baseUrl}/api/v4/projects/${projectEncoded}/issues/${link.issueIid}`;
  const headers: Record<string, string> = {
    'PRIVATE-TOKEN': token,
    'Content-Type': 'application/json',
  };

  try {
    const noteBody = `${text}\n\n${ERP_ORIGIN_MARKER}`;
    const noteRes = await deps.fetchImpl(`${issueBase}/notes`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ body: noteBody }),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!noteRes.ok) {
      lg.warn(
        { recordId, repoPath: link.repoPath, issueIid: link.issueIid, status: noteRes.status },
        'не удалось оставить комментарий в GitLab',
      );
      return {
        synced: false,
        note: `Не удалось оставить комментарий в GitLab (HTTP ${noteRes.status})`,
      };
    }

    const closeRes = await deps.fetchImpl(issueBase, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ state_event: event }),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!closeRes.ok) {
      lg.warn(
        { recordId, repoPath: link.repoPath, issueIid: link.issueIid, status: closeRes.status },
        `не удалось ${closing ? 'закрыть' : 'открыть'} GitLab issue вслед за ERP`,
      );
      return {
        synced: false,
        note: `Комментарий отправлен, но не удалось ${closing ? 'закрыть' : 'открыть'} issue в GitLab (HTTP ${closeRes.status})`,
      };
    }

    return {
      synced: true,
      note: `GitLab ${link.repoPath}#${link.issueIid} ${closing ? 'закрыто' : 'открыто заново'} с комментарием`,
    };
  } catch (err) {
    const safeMsg = redactToken(err instanceof Error ? err.message : 'ошибка сети', token);
    lg.warn(
      { recordId, repoPath: link.repoPath, issueIid: link.issueIid, error: safeMsg },
      `сетевой сбой при ${closing ? 'закрытии' : 'открытии'} GitLab issue`,
    );
    return {
      synced: false,
      note: `Не удалось связаться с GitLab: ${safeMsg}`,
    };
  }
}
