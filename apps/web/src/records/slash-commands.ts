// Команды через «/» в редакторе комментария — блочный ввод в духе Notion.
//
// Здесь только список команд и их отбор по набранному тексту: чистые функции,
// проверяемые тестами. Само превращение блока делает редактор — команда лишь
// называет, что выполнить.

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
  { action: 'heading', title: 'Заголовок', hint: 'крупный заголовок', keywords: ['заголовок', 'h1', 'heading', 'title'] },
  { action: 'subheading', title: 'Подзаголовок', hint: 'заголовок помельче', keywords: ['подзаголовок', 'h2', 'subheading'] },
  { action: 'taskList', title: 'Чек-лист', hint: 'список с галочками', keywords: ['чек', 'галочк', 'задачи', 'todo', 'task', 'check'] },
  { action: 'bulletList', title: 'Список', hint: 'маркированный список', keywords: ['список', 'маркированный', 'bullet', 'ul'] },
  { action: 'orderedList', title: 'Нумерованный список', hint: 'список по порядку', keywords: ['нумерованный', 'порядок', 'ordered', 'ol', '1'] },
  { action: 'quote', title: 'Цитата', hint: 'выделенная врезка', keywords: ['цитата', 'quote', 'врезка'] },
  { action: 'codeBlock', title: 'Код', hint: 'блок кода', keywords: ['код', 'code', 'pre'] },
  { action: 'divider', title: 'Разделитель', hint: 'горизонтальная черта', keywords: ['разделитель', 'черта', 'линия', 'divider', 'hr'] },
  { action: 'table', title: 'Таблица', hint: '3 на 3 со строкой-шапкой', keywords: ['таблица', 'table', 'сетка'] },
  { action: 'callout', title: 'Выноска', hint: 'врезка «внимание»', keywords: ['выноска', 'врезка', 'внимание', 'callout', 'заметка'] },
  { action: 'details', title: 'Сворачиваемый блок', hint: 'заголовок и скрытый текст', keywords: ['свернуть', 'сворачиваемый', 'спойлер', 'details', 'toggle', 'скрыть'] },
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
  if (!needle) return [...SLASH_COMMANDS];

  return SLASH_COMMANDS.filter((c) =>
    c.title.toLowerCase().includes(needle)
    || c.keywords.some((k) => k.toLowerCase().startsWith(needle) || needle.startsWith(k.toLowerCase())),
  );
}
