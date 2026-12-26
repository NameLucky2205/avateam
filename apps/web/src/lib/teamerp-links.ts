// Переписывание ссылок переехавшего Git-репозитория по конфигурации окружения
// (VITE_GIT_CANONICAL_REPO_URL и VITE_GIT_LEGACY_REPOS). Без явной настройки
// адреса не меняются; номера GitHub PR никогда не превращаются в GitLab MR.

export interface GitLegacyRepoRule {
  readonly host: string;
  readonly prefix: string;
  readonly github?: boolean;
}

export interface GitCanonicalConfig {
  readonly target: string;
  readonly legacy: readonly GitLegacyRepoRule[];
}

function parseLegacyRepos(raw: string | undefined): GitLegacyRepoRule[] {
  if (!raw?.trim()) return [];
  const rules: GitLegacyRepoRule[] = [];
  for (const item of raw.split(',')) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    try {
      const u = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
      const prefix = u.pathname.replace(/\/+$/, '');
      if (!u.hostname || !prefix || prefix === '/') continue;
      rules.push({ host: u.hostname.toLowerCase(), prefix, github: u.hostname.toLowerCase() === 'github.com' });
    } catch {
      // пропускаем некорректный элемент конфигурации
    }
  }
  return rules;
}

function defaultGitCanonicalConfig(): GitCanonicalConfig | null {
  const env = (import.meta as { env?: Record<string, string | undefined> }).env;
  const target = (env?.VITE_GIT_CANONICAL_REPO_URL || '').trim().replace(/\/+$/, '');
  if (!target) return null;
  const legacy = parseLegacyRepos(env?.VITE_GIT_LEGACY_REPOS);
  return legacy.length ? { target, legacy } : null;
}

export function canonicalTeamerpGitUrl(raw: string, config: GitCanonicalConfig | null = defaultGitCanonicalConfig()): string {
  if (!config || !config.target || !config.legacy.length) return raw;
  let url: URL;
  try { url = new URL(raw); } catch { return raw; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return raw;
  const host = url.hostname.toLowerCase();
  const rule = config.legacy.find((r) =>
    r.host.toLowerCase() === host && (url.pathname === r.prefix || url.pathname.startsWith(r.prefix + '/')),
  );
  if (!rule) return raw;
  let tail = url.pathname.slice(rule.prefix.length);
  if ((rule.github ?? host === 'github.com') && tail) {
    if (!/^\/(commit|blob|tree)\//.test(tail)) return raw;
    tail = '/-' + tail;
  }
  return config.target + tail + url.search + url.hash;
}

export function canonicalTeamerpGitReferences(text: string, config: GitCanonicalConfig | null = defaultGitCanonicalConfig()): string {
  if (!config || !config.target || !config.legacy.length) return text;
  return text.replace(/https?:\/\/[^\s<>"']+/g, (url) => canonicalTeamerpGitUrl(url, config));
}
