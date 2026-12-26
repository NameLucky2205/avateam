import { intlLocale } from '@/i18n';
// Ленивый каталог статей справки из help/*.md и help/en/*.md и кэшированная подгрузка «Что нового».
//
// Этот модуль импортируется только из ленивых HelpDrawer / HelpCenterView,
// поэтому тексты всех статей не попадают в стартовый бандл index.js.
// Кэш changelog привязан к активной сессии (user/role/isStaff/token), чтобы
// данные разных пользователей или аккаунтов не утекали при SPA-перевходе.

import { getLocale, type Locale } from '@avateam/shared';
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

const rawModulesEn = import.meta.glob<string>(
  ['../../../../help/en/*.md', '!../../../../help/en/README.md'],
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
);

export const ALL_HELP_ARTICLES: readonly HelpArticle[] = Object.entries(rawModules)
  .map(([filePath, raw]) => {
    const name = filePath.split('/').pop() ?? filePath;
    return parseHelpArticle(name, raw, 'ru');
  })
  .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, intlLocale()));

export const ALL_HELP_ARTICLES_EN: readonly HelpArticle[] = Object.entries(rawModulesEn)
  .map(([filePath, raw]) => {
    const name = filePath.split('/').pop() ?? filePath;
    return parseHelpArticle(name, raw, 'en');
  })
  .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, 'en'));

/** Return all Help Center articles for the active (or specified) locale. */
export function getHelpArticles(locale: Locale = getLocale()): readonly HelpArticle[] {
  return locale === 'en' ? ALL_HELP_ARTICLES_EN : ALL_HELP_ARTICLES;
}

let cachedSessionKey: string | null = null;
let changelogCache: ChangelogHistory | null = null;
let inflightSessionKey: string | null = null;
let changelogInflight: Promise<ChangelogHistory | null> | null = null;

function currentSessionKey(): string | null {
  const user = currentUser.value;
  const tok = token.value;
  if (!user && !tok) return null;
  return `${user?.id ?? ''}:${user?.role ?? ''}:${user?.isStaff ?? ''}:${tok ?? ''}:${getLocale()}`;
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
