// Иконка статьи вики: набор эмодзи, палитра и показ картинки из хранилища.
//
// Иконка нужна не для красоты: дерево базы знаний — это сотни строк одинаковым
// шрифтом, и глаз цепляется за значок раньше, чем читает название. Поэтому виды
// ровно три и все дешёвые: эмодзи (символ, ничего не грузится), цвет (кружок с
// первой буквой) и картинка из нашего хранилища (логотип проекта).
import { api, type WikiIcon } from '../api';
import { i18n } from '@/i18n';

export interface EmojiChoice { char: string; name: string }

/**
 * Набор для документов: проекты, разделы, состояния. Список короткий
 * намеренно — выбирают иконку за секунду, а полный набор Unicode превращает
 * выбор в поиск.
 */
export const WIKI_EMOJI: ReadonlyArray<EmojiChoice> = [
  { char: '📘', name: i18n('документ') }, { char: '📗', name: i18n('инструкция') },
  { char: '📕', name: i18n('регламент') }, { char: '📙', name: i18n('справочник') },
  { char: '📂', name: i18n('раздел') }, { char: '🗂️', name: i18n('архив') },
  { char: '📋', name: i18n('план') }, { char: '📝', name: i18n('заметка') },
  { char: '📊', name: i18n('отчёт') }, { char: '📈', name: i18n('рост') },
  { char: '🧾', name: i18n('счёт') }, { char: '🤝', name: i18n('договор') },
  { char: '⚖️', name: i18n('право') }, { char: '🔐', name: i18n('доступы') },
  { char: '🛡️', name: i18n('безопасность') }, { char: '🐞', name: i18n('ошибки') },
  { char: '🚀', name: i18n('запуск') }, { char: '🧪', name: i18n('тесты') },
  { char: '⚙️', name: i18n('настройка') }, { char: '🖥️', name: i18n('сервер') },
  { char: '🧩', name: i18n('модуль') }, { char: '🔌', name: i18n('интеграция') },
  { char: '📦', name: i18n('релиз') }, { char: '🗺️', name: i18n('дорожная карта') },
  { char: '🎯', name: i18n('цель') }, { char: '💡', name: i18n('идея') },
  { char: '👥', name: i18n('команда') }, { char: '🏢', name: i18n('компания') },
  { char: '📞', name: i18n('связь') }, { char: '✉️', name: i18n('почта') },
  { char: '💰', name: i18n('финансы') }, { char: '🧠', name: i18n('знания') },
  { char: '🔍', name: i18n('анализ') }, { char: '🏗️', name: i18n('архитектура') },
  { char: '📐', name: i18n('проектирование') }, { char: '🎨', name: i18n('дизайн') },
  { char: '🔔', name: i18n('важное') }, { char: '⭐', name: i18n('избранное') },
  { char: '✅', name: i18n('готово') }, { char: '⏳', name: i18n('в работе') },
];

/** Палитра кружков — та же пастель, что у аватарок людей и тегов. */
export const ICON_COLORS: readonly string[] = [
  '#EF7171', '#F0A35E', '#EBC855', '#93CE48', '#4FC1A6',
  '#5AB9E8', '#6C78F4', '#AABBF5', '#B250FF', '#FF6AA9',
  '#8C9AAE', '#4A5568',
];

/** Первая буква названия для цветного кружка. Пусто — точка, а не пустой круг. */
export function iconLetter(title: string): string {
  const ch = title.trim()[0];
  return ch ? ch.toUpperCase() : '•';
}

/**
 * Картинка отдаётся под обычной аутентификацией, а <img src> уходит без
 * заголовка Authorization — та же беда, что у картинок страницы и вложений.
 * Поэтому содержимое забираем запросом и держим blob на всё время сессии:
 * иконки крошечные, а дерево перерисовывается постоянно.
 */
const blobs = new Map<string, string>();
const pending = new Map<string, Promise<string | null>>();

export function cachedIconUrl(key: string): string | null {
  return blobs.get(key) ?? null;
}

export async function loadIconUrl(key: string): Promise<string | null> {
  const ready = blobs.get(key);
  if (ready) return ready;
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;

  const task = (async () => {
    try {
      const url = URL.createObjectURL(await api.fileBlob(key));
      blobs.set(key, url);
      return url;
    } catch {
      // Картинка недоступна (удалена, нет прав) — иконки просто не будет.
      return null;
    } finally {
      pending.delete(key);
    }
  })();
  pending.set(key, task);
  return task;
}

/** Ключи картинок, которые стоит подтянуть заранее: всё дерево одним заходом. */
export function iconKeysToLoad(icons: ReadonlyArray<WikiIcon | null>): string[] {
  const out = new Set<string>();
  for (const icon of icons) {
    if (icon?.kind === 'image' && !blobs.has(icon.key)) out.add(icon.key);
  }
  return [...out];
}
