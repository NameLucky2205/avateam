// Эмодзи для редактора.
//
// Готовое расширение тянет полный набор с изображениями и поиском по-английски;
// нам нужен короткий понятный список, который вставляется как обычный символ.
// Названия русские — по ним и ищут.

export interface EmojiItem { char: string; name: string }

export const EMOJI: ReadonlyArray<EmojiItem> = [
  { char: '✅', name: 'готово' }, { char: '❌', name: 'нет' },
  { char: '⚠️', name: 'внимание' }, { char: '❗', name: 'важно' },
  { char: '❓', name: 'вопрос' }, { char: '📌', name: 'закрепить' },
  { char: '📅', name: 'дата' }, { char: '⏰', name: 'срок' },
  { char: '💰', name: 'деньги' }, { char: '📄', name: 'документ' },
  { char: '📎', name: 'вложение' }, { char: '✉️', name: 'письмо' },
  { char: '📞', name: 'звонок' }, { char: '🤝', name: 'договор' },
  { char: '🔥', name: 'срочно' }, { char: '👍', name: 'хорошо' },
  { char: '👎', name: 'плохо' }, { char: '💡', name: 'идея' },
  { char: '🚀', name: 'запуск' }, { char: '🐞', name: 'ошибка' },
];

/** Отбор по русскому названию. Пустой запрос показывает весь набор. */
export function matchEmoji(query: string): EmojiItem[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...EMOJI];
  return EMOJI.filter((e) => e.name.includes(needle));
}
