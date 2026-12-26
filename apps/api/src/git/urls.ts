// Адреса на код: разбор вставленной ссылки и сборка ссылки из репозитория.
//
// Готовая ссылка в записи не хранится (GitLab #163, #167): в записи — хеш, номер
// MR или имя ветки и репозиторий, а адрес собирается из его настройки. Сервер
// переехал — правится одна строка в git_repos, а не тысячи задач.
//
// Чистый модуль без базы.

export type GitProvider = 'gitlab' | 'github' | 'gitverse' | 'other';
export type GitLinkKind = 'commit' | 'mr' | 'branch' | 'pipeline';

export interface RepoLocation {
  provider: GitProvider;
  baseUrl: string;
  projectPath: string;
}

export interface ParsedGitUrl extends RepoLocation {
  kind: 'commit' | 'mr';
  ref: string;
}

const SHA_RE = /^[0-9a-f]{7,40}$/i;
/** Короче семи знаков хеш не однозначен — так же считает и git. */
const MIN_SHA = 7;

export function isSha(value: unknown): value is string {
  return typeof value === 'string' && SHA_RE.test(value.trim());
}

/** Один ли это коммит: короткий хеш — начало полного (GitLab #167, дубли 7 и 10 знаков). */
export function sameCommit(a: string, b: string): boolean {
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  if (x.length < MIN_SHA || y.length < MIN_SHA) return false;
  return x.length <= y.length ? y.startsWith(x) : x.startsWith(y);
}

/** Адрес сервера: только http(s), только схема и хост, хост в нижнем регистре. */
export function normalizeBaseUrl(value: string): string | null {
  let u: URL;
  try { u = new URL(value.trim()); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.pathname.replace(/\/+$/, '') !== '' || u.search || u.hash) return null;
  return `${u.protocol}//${u.host.toLowerCase()}`;
}

function providerOf(host: string, gitlabStyle: boolean): GitProvider {
  if (host === 'github.com') return 'github';
  if (host === 'gitverse.ru') return 'gitverse';
  return gitlabStyle ? 'gitlab' : 'other';
}

/** Ссылка на коммит или MR → репозиторий и ссылка внутри него; иначе null. */
export function parseGitUrl(value: string): ParsedGitUrl | null {
  let u: URL;
  try { u = new URL(value.trim()); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const baseUrl = `${u.protocol}//${u.host.toLowerCase()}`;
  let parts: string[];
  try {
    parts = u.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  } catch {
    return null; // битая %-последовательность — не ссылка, а не 500
  }
  const dash = parts.indexOf('-');
  // GitLab: <группа/…/проект>/-/commit/<sha> и /-/merge_requests/<iid>.
  if (dash >= 2 && parts.length >= dash + 3) {
    const projectPath = parts.slice(0, dash).join('/');
    const [what, ref] = [parts[dash + 1], parts[dash + 2]!];
    const provider = providerOf(u.host.toLowerCase(), true);
    if (what === 'commit' && isSha(ref)) return { provider, baseUrl, projectPath, kind: 'commit', ref };
    if (what === 'merge_requests' && /^\d{1,9}$/.test(ref)) return { provider, baseUrl, projectPath, kind: 'mr', ref };
    return null;
  }
  // GitHub, GitVerse: <владелец>/<репо>/commit/<sha>, /pull/<n>.
  if (parts.length >= 4) {
    const projectPath = parts.slice(0, 2).join('/');
    const [what, ref] = [parts[2], parts[3]!];
    const provider = providerOf(u.host.toLowerCase(), false);
    if ((what === 'commit' || what === 'commits') && isSha(ref)) return { provider, baseUrl, projectPath, kind: 'commit', ref };
    if (what === 'pull' && /^\d{1,9}$/.test(ref)) return { provider, baseUrl, projectPath, kind: 'mr', ref };
  }
  return null;
}

const encodePath = (s: string): string => s.split('/').map(encodeURIComponent).join('/');

/** Адрес коммита, MR, ветки или пайплайна в репозитории. */
export function buildGitUrl(repo: RepoLocation, kind: GitLinkKind, ref: string): string {
  const root = `${repo.baseUrl}/${encodePath(repo.projectPath)}`;
  const r = encodeURIComponent(ref);
  if (repo.provider === 'gitlab') {
    if (kind === 'commit') return `${root}/-/commit/${r}`;
    if (kind === 'mr') return `${root}/-/merge_requests/${r}`;
    if (kind === 'branch') return `${root}/-/tree/${encodePath(ref)}`;
    return `${root}/-/pipelines/${r}`;
  }
  if (kind === 'commit') return `${root}/commit/${r}`;
  if (kind === 'mr') return `${root}/pull/${r}`;
  if (kind === 'branch') return `${root}/tree/${encodePath(ref)}`;
  return `${root}/actions/runs/${r}`;
}
