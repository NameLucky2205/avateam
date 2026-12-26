// Ленивый каталог статей справки из help/*.md и кэшированная подгрузка «Что нового».
//
// Этот модуль импортируется только из ленивых HelpDrawer / HelpCenterView,
// поэтому тексты всех статей не попадают в стартовый бандл index.js.
// Кэш changelog привязан к активной сессии (user/role/isStaff/token), чтобы
// данные разных пользователей или аккаунтов не утекали при SPA-перевходе.

import { api, type ChangelogHistory } from '../api';
import { currentUser, token } from '../auth';
import { parseHelpArticle, type HelpArticle } from './help-parser';

const rawModules = import.meta.glob<string>(
  ['../../../../help/*.md', '!../../../../help/README.md'],
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
);

export const ALL_HELP_ARTICLES: readonly HelpArticle[] = Object.entries(rawModules)
  .map(([filePath, raw]) => {
    const name = filePath.split('/').pop() ?? filePath;
    return parseHelpArticle(name, raw);
  })
  .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, 'ru'));

let cachedSessionKey: string | null = null;
let changelogCache: ChangelogHistory | null = null;
let inflightSessionKey: string | null = null;
let changelogInflight: Promise<ChangelogHistory | null> | null = null;

function currentSessionKey(): string | null {
  const user = currentUser.value;
  const tok = token.value;
  if (!user && !tok) return null;
  return `${user?.id ?? ''}:${user?.role ?? ''}:${user?.isStaff ?? ''}:${tok ?? ''}`;
}

/** Загрузить историю «Что нового» один раз для текущей сессии (ошибка не мешает чтению справки). */
export async function loadHelpChangelog(): Promise<ChangelogHistory | null> {
  const key = currentSessionKey();
  if (!key) {
    resetHelpChangelogCache();
    return null;
  }
  if (changelogCache && cachedSessionKey === key) return changelogCache;
  if (changelogInflight && inflightSessionKey === key) return changelogInflight;

  const requestKey = key;
  inflightSessionKey = requestKey;
  const promise = api.changelog
    .history()
    .then((res) => {
      if (currentSessionKey() === requestKey) {
        cachedSessionKey = requestKey;
        changelogCache = res;
        return res;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      if (changelogInflight === promise) {
        changelogInflight = null;
        inflightSessionKey = null;
      }
    });

  changelogInflight = promise;
  return promise;
}

/** Сбросить кэш (при выходе пользователя и в тестах). */
export function resetHelpChangelogCache(): void {
  cachedSessionKey = null;
  changelogCache = null;
  inflightSessionKey = null;
  changelogInflight = null;
}
