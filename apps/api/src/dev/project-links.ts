import { buildGitUrl, isSha, normalizeBaseUrl, type RepoLocation } from '../git/urls.js';

export interface ProjectLink extends RepoLocation {
  kind: 'commit' | 'mr';
  ref: string;
}

export interface ProjectRepository {
  name: string;
  url: string;
  latest: Array<Pick<ProjectLink, 'kind' | 'ref'> & { url: string }>;
}

/** Репозитории определяет фактическая связь с кодом. Совпадения названий
 * проектов и репозиторий по умолчанию здесь не используются. */
export function projectRepositories(rows: ProjectLink[]): ProjectRepository[] {
  const groups = new Map<string, ProjectRepository>();
  for (const row of rows) {
    const baseUrl = normalizeBaseUrl(row.baseUrl);
    const parts = row.projectPath.split('/');
    if (!baseUrl || row.baseUrl.includes('@') || parts.length < 2 ||
        parts.some(p => !p || p === '.' || p === '..' || /[\\?#]/.test(p))) continue;
    if (row.kind === 'commit' ? !isSha(row.ref) : !/^[1-9]\d*$/.test(row.ref)) continue;
    const url = baseUrl + '/' + parts.map(encodeURIComponent).join('/');
    const group = groups.get(url) ?? { name: row.projectPath, url, latest: [] };
    const { kind, ref } = row;
    group.latest.push({ kind, ref, url: buildGitUrl({ ...row, baseUrl }, kind, ref) });
    groups.set(url, group);
  }
  return [...groups.values()];
}
