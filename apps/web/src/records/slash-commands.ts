// Команды через «/» в редакторе комментария — блочный ввод в духе Notion.
//
// Здесь только список команд и их отбор по набранному тексту: чистые функции,
// проверяемые тестами. Само превращение блока делает редактор — команда лишь
// называет, что выполнить.

import { i18n, t } from '@/i18n';

/** Что делает команда с текущим блоком. */
export type SlashAction =
  | 'heading' | 'subheading'
  | 'bulletList' | 'orderedList' | 'taskList'
  | 'quote' | 'codeBlock' | 'divider'
  | 'table' | 'callout' | 'details';

export interface SlashCommand {
  action: SlashAction;
  title: string;
  hint: string;
  /** Синонимы для поиска: набирают и по-русски, и латиницей. */
  keywords: readonly string[];
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  {
    action: 'heading', title: i18n('Заголовок'), hint: i18n('крупный заголовок'),
    // i18n-ignore — поисковые ключевые слова для RU и EN
    keywords: ['заголовок', 'h1', 'heading', 'title'],
  },
  {
    action: 'subheading', title: i18n('Подзаголовок'), hint: i18n('заголовок помельче'),
    // i18n-ignore — поисковые ключевые слова для RU и EN
    keywords: ['подзаголовок', 'h2', 'subheading'],
  },
  {
    action: 'taskList', title: i18n('Чек-лист'), hint: i18n('список с галочками'),
    // i18n-ignore — поисковые ключевые слова для RU и EN
    keywords: ['чек', 'галочк', 'задачи', 'todo', 'task', 'check'],
  },
  {
    action: 'bulletList', title: i18n('Список'), hint: i18n('маркированный список'),
    // i18n-ignore — поисковые ключевые слова для RU и EN
    keywords: ['список', 'маркированный', 'bullet', 'ul'],
  },
  {
    action: 'orderedList', title: i18n('Нумерованный список'), hint: i18n('список по порядку'),
    // i18n-ignore — поисковые ключевые слова для RU и EN
    keywords: ['нумерованный', 'порядок', 'ordered', 'ol', '1'],
  },
  {
    action: 'quote', title: i18n('Цитата'), hint: i18n('выделенная врезка'),
    // i18n-ignore — поисковые ключевые слова для RU и EN
    keywords: ['цитата', 'quote', 'врезка'],
  },
  {
    action: 'codeBlock', title: i18n('Код'), hint: i18n('блок кода'),
    // i18n-ignore — поисковые ключевые слова для RU и EN
    keywords: ['код', 'code', 'pre'],
  },
  {
    action: 'divider', title: i18n('Разделитель'), hint: i18n('горизонтальная черта'),
    // i18n-ignore — поисковые ключевые слова для RU и EN
    keywords: ['разделитель', 'черта', 'линия', 'divider', 'hr'],
  },
  {
    action: 'table', title: i18n('Таблица'), hint: i18n('3 на 3 со строкой-шапкой'),
    // i18n-ignore — поисковые ключевые слова для RU и EN
    keywords: ['таблица', 'table', 'сетка'],
  },
  {
    action: 'callout', title: i18n('Выноска'), hint: i18n('врезка «внимание»'),
    // i18n-ignore — поисковые ключевые слова для RU и EN
    keywords: ['выноска', 'врезка', 'внимание', 'callout', 'заметка'],
  },
  {
    action: 'details', title: i18n('Сворачиваемый блок'), hint: i18n('заголовок и скрытый текст'),
    // i18n-ignore — поисковые ключевые слова для RU и EN
    keywords: ['свернуть', 'сворачиваемый', 'спойлер', 'details', 'toggle', 'скрыть'],
  },
];

/**
 * Отбор команд по набранному после «/» тексту.
 *
 * Ищем и по названию, и по синонимам: человек наберёт «чек», «todo» или
 * «галочки» — и должен попасть в одну и ту же команду. Пустой запрос показывает
 * всё, иначе меню исчезало бы сразу после «/».
 */
export function matchCommands(query: string): SlashCommand[] {
  const needle = query.trim().toLowerCase();
  const translated = SLASH_COMMANDS.map((c) => ({ ...c, title: t(c.title), hint: t(c.hint) }));
  if (!needle) return translated;

  return translated.filter((c, i) =>
    c.title.toLowerCase().includes(needle)
    || SLASH_COMMANDS[i]!.title.toLowerCase().includes(needle)
    || c.keywords.some((k) => k.toLowerCase().startsWith(needle) || needle.startsWith(k.toLowerCase())),
  );
}
