import { ref } from 'vue';
import { t } from '@/i18n';

// Недавно открытые записи: реактивный список в localStorage (последние первыми).
// Подмешивается в командную палитру (группа «Недавние») при пустом запросе.

export interface RecentItem {
  id: number;
  title: string;
  typeKey: string;
  typeName?: string;
  /**
   * Что именно открывали. У статьи вики своё пространство id, и открывается
   * она не карточкой записи, а разделом «Разработка → Вики»: без этой пометки
   * клик по недавней статье открывал бы запись с тем же номером.
   * Поле появилось позже, поэтому необязательное: старый список из браузера
   * читается как список записей.
   */
  kind?: 'record' | 'wiki';
  at: number;
}

export interface RecentScope {
  accountId?: number | null;
  userId: number;
}

export const LEGACY_RECENT_STORAGE_KEY = 'avateam.recent';
const STORAGE_KEY_PREFIX = 'avateam.recent:';
const MAX_RECENT = 10;

let activeStorageKey: string | null = null;

/** Построить ключ хранения недавних, строго привязанный к (accountId, userId). */
export function recentStorageKey(scope: RecentScope): string | null {
  if (!Number.isSafeInteger(scope.userId) || scope.userId <= 0) return null;
  const accountPart =
    typeof scope.accountId === 'number' && Number.isSafeInteger(scope.accountId) && scope.accountId > 0
      ? String(scope.accountId)
      : 'default';
  return `${STORAGE_KEY_PREFIX}${accountPart}:${scope.userId}`;
}

function removeKeyQuietly(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // localStorage может быть недоступен (приватный режим / квота) — молча игнорируем.
  }
}

function purgeScopedKeys(keepKey: string | null = null): void {
  try {
    if (typeof localStorage.length !== 'number' || typeof localStorage.key !== 'function') return;
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || k === keepKey) continue;
      if (k === LEGACY_RECENT_STORAGE_KEY || k.startsWith(STORAGE_KEY_PREFIX)) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) localStorage.removeItem(k);
  } catch {
    // localStorage может быть недоступен — молча игнорируем.
  }
}

/** Прочитать и провалидировать список из localStorage (никогда не кидает). */
function readFromStorage(key: string): RecentItem[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is RecentItem =>
        !!x && typeof x === 'object' &&
        typeof (x as RecentItem).id === 'number' &&
        typeof (x as RecentItem).title === 'string' &&
        typeof (x as RecentItem).typeKey === 'string' &&
        typeof (x as RecentItem).at === 'number'
      )
      .slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

export const recent = ref<RecentItem[]>([]);

function persist(key: string, items: RecentItem[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(items));
  } catch {
    // localStorage может быть недоступен (приватный режим / квота) — молча игнорируем.
  }
}

/**
 * Переключить область хранения недавних на конкретного пользователя и аккаунт.
 * Общий устаревший ключ `avateam.recent` всегда удаляется, чтобы данные прошлой
 * сессии не просачивались между пользователями.
 */
export function setRecentScope(scope: RecentScope | null): void {
  removeKeyQuietly(LEGACY_RECENT_STORAGE_KEY);
  const nextKey = scope ? recentStorageKey(scope) : null;
  activeStorageKey = nextKey;
  recent.value = nextKey ? readFromStorage(nextKey) : [];
}

/**
 * Удалить устаревший общий ключ и все чужие `avateam.recent:*`, оставив только
 * указанную область (смена пользователя или вход поверх «осиротевших» ключей).
 */
export function purgeOtherRecentScopes(keepScope: RecentScope | null): void {
  removeKeyQuietly(LEGACY_RECENT_STORAGE_KEY);
  purgeScopedKeys(keepScope ? recentStorageKey(keepScope) : null);
}

/**
 * Очистить список недавних в памяти и в localStorage (выход / смена аккаунта).
 */
export function clearRecent(
  scope?: RecentScope | null,
  options: { purgeAll?: boolean; keepScope?: RecentScope | null } = {},
): void {
  const previousKey = activeStorageKey;
  const explicitKey = scope ? recentStorageKey(scope) : null;
  const keepKey = options.keepScope ? recentStorageKey(options.keepScope) : null;
  activeStorageKey = null;
  recent.value = [];
  removeKeyQuietly(LEGACY_RECENT_STORAGE_KEY);
  if (previousKey && previousKey !== keepKey) removeKeyQuietly(previousKey);
  if (explicitKey && explicitKey !== previousKey && explicitKey !== keepKey) removeKeyQuietly(explicitKey);
  if (options.purgeAll ?? true) purgeScopedKeys(keepKey);
}

/** Добавить запись в начало списка: дедуп по id, обрезка до MAX_RECENT, запись в storage. */
export function addRecent(
  item: { id: number; title: string; typeKey: string; typeName?: string; kind?: 'record' | 'wiki' }
): void {
  if (!activeStorageKey) return;
  const kind = item.kind ?? 'record';
  const entry: RecentItem = {
    id: item.id,
    title: item.title,
    typeKey: item.typeKey,
    typeName: item.typeName,
    kind,
    at: Date.now(),
  };
  // Дедуп по паре «что открыли + номер»: задача №7 и статья №7 — разные вещи.
  const same = (r: RecentItem): boolean => r.id === item.id && (r.kind ?? 'record') === kind;
  const next = [entry, ...recent.value.filter((r) => !same(r))].slice(0, MAX_RECENT);
  recent.value = next;
  persist(activeStorageKey, next);
}

/** Запомнить открытую статью вики. */
export function addRecentWiki(page: { id: number; title: string; kind: 'page' | 'folder' }): void {
  addRecent({
    id: page.id,
    title: page.title,
    typeKey: 'wiki',
    typeName: page.kind === 'folder' ? t('Папка вики') : t('Вики'),
    kind: 'wiki',
  });
}

/**
 * Убрать запись из списка.
 *
 * Список жил в браузере и ничего не знал о судьбе записи: удалённая задача
 * оставалась в «Недавно просмотренных» навсегда, а клик по ней открывал экран
 * «Запись не найдена». Вычёркиваем ровно тогда, когда сервер сказал, что записи
 * больше нет.
 */
export function removeRecent(id: number): void {
  if (!activeStorageKey) return;
  const next = recent.value.filter((r) => !(r.id === id && (r.kind ?? 'record') === 'record'));
  if (next.length === recent.value.length) return;
  recent.value = next;
  persist(activeStorageKey, next);
}
