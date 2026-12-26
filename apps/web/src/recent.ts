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

const STORAGE_KEY = 'avateam.recent';
const MAX_RECENT = 10;

/** Прочитать и провалидировать список из localStorage (никогда не кидает). */
function readFromStorage(): RecentItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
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

export const recent = ref<RecentItem[]>(readFromStorage());

function persist(items: RecentItem[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // localStorage может быть недоступен (приватный режим / квота) — молча игнорируем.
  }
}

/** Добавить запись в начало списка: дедуп по id, обрезка до MAX_RECENT, запись в storage. */
export function addRecent(
  item: { id: number; title: string; typeKey: string; typeName?: string; kind?: 'record' | 'wiki' }
): void {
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
  persist(next);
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
  const next = recent.value.filter((r) => !(r.id === id && (r.kind ?? 'record') === 'record'));
  if (next.length === recent.value.length) return;
  recent.value = next;
  persist(next);
}
