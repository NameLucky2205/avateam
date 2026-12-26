// Эмодзи для редактора.
//
// Готовое расширение тянет полный набор с изображениями и поиском по-английски;
// нам нужен короткий понятный список, который вставляется как обычный символ.
// Названия русские — по ним и ищут.

import { i18n, t } from '@/i18n';

export interface EmojiItem { char: string; name: string }

export const EMOJI: ReadonlyArray<EmojiItem> = [
  { char: '✅', name: i18n('готово') }, { char: '❌', name: i18n('нет') },
  { char: '⚠️', name: i18n('внимание') }, { char: '❗', name: i18n('важно') },
  { char: '❓', name: i18n('вопрос') }, { char: '📌', name: i18n('закрепить') },
  { char: '📅', name: i18n('дата') }, { char: '⏰', name: i18n('срок') },
  { char: '💰', name: i18n('деньги') }, { char: '📄', name: i18n('документ') },
  { char: '📎', name: i18n('вложение') }, { char: '✉️', name: i18n('письмо') },
  { char: '📞', name: i18n('звонок') }, { char: '🤝', name: i18n('договор') },
  { char: '🔥', name: i18n('срочно') }, { char: '👍', name: i18n('хорошо') },
  { char: '👎', name: i18n('плохо') }, { char: '💡', name: i18n('идея') },
  { char: '🚀', name: i18n('запуск') }, { char: '🐞', name: i18n('ошибка') },
];

/** Отбор по названию. Пустой запрос показывает весь набор. */
export function matchEmoji(query: string): EmojiItem[] {
  const needle = query.trim().toLowerCase();
  const translated = EMOJI.map((e) => ({ char: e.char, name: t(e.name) }));
  if (!needle) return translated;
  return translated.filter((e, i) => e.name.toLowerCase().includes(needle) || EMOJI[i]!.name.includes(needle));
}
