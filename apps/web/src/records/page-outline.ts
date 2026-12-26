/*
 * Содержание страницы по её заголовкам (жучок №246).
 *
 * В длинной статье вики раздел искали прокруткой. Содержание собирается из
 * заголовков документа редактора и в сам документ не пишется: ProseMirror не
 * хранит якоря у заголовков (page-export.ts), а вставленный в текст список
 * устаревал бы при первой же правке. Переход — по позиции заголовка.
 */
export interface HeadingRef { level: number; text: string; pos: number }
export interface OutlineItem { text: string; pos: number; indent: number }

const MAX_TITLE = 80;
/** Одного заголовка для содержания мало: переходить некуда. */
const MIN_ITEMS = 2;

export function buildOutline(headings: readonly HeadingRef[]): OutlineItem[] {
  const named = headings
    .map((h) => ({ ...h, text: h.text.replace(/\s+/g, ' ').trim() }))
    .filter((h) => h.text.length > 0);
  if (named.length < MIN_ITEMS) return [];
  const top = Math.min(...named.map((h) => h.level));
  return named.map((h) => ({
    text: h.text.length > MAX_TITLE ? `${h.text.slice(0, MAX_TITLE).trimEnd()}…` : h.text,
    pos: h.pos,
    indent: h.level - top,
  }));
}
