/**
 * Как показать текст комментария в ленте сделки, не растягивая её по высоте.
 *
 * Импорт из Planfix превращал HTML в текст: каждая ячейка таблицы становилась
 * абзацем через пустую строку, а граница строк таблицы — серией пустых строк,
 * в которых остались пробелы отступов. Такой текст собираем обратно в таблицу;
 * остальное показываем абзацами, а длинное сворачиваем.
 */
export interface FeedTable {
  /** Колонок в самой широкой строке; короткие строки (итоги) прижаты вправо. */
  width: number;
  rows: string[][];
  /** Колонка числовая — выравнивается по правому краю. */
  right: boolean[];
}

/** Строк текста, после которых комментарий сворачивается. */
const MAX_LINES = 10;
/** Строк таблицы, после которых она сворачивается. */
const MAX_TABLE_ROWS = 8;
/** Примерно столько знаков помещается в строку пузыря шириной 600px. */
const CHARS_PER_LINE = 90;
/** Ячейка длиннее — это уже абзац письма, а не таблица. */
const MAX_CELL = 200;

const NUMBER = /^[-+−]?\d[\d\s.,]*%?$/;
/** Две и больше пустых строки подряд, среди них — строка из одних пробелов. */
const ROW_BREAK = /\n(?:[ \t]*\n)*[ \t]+\n(?:[ \t]*\n)*/;
const CELL_BREAK = /\n[ \t]*\n/;

function plain(raw: string): string {
  return raw.replace(/\r\n?/g, '\n').replace(/ /g, ' ')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, ' ')
    // Длинная серия пустых строк делает ROW_BREAK квадратичным: 50 тысяч — секунды.
    .replace(/\n{3,}/g, '\n\n');
}

function cellsOf(row: string): string[] | null {
  const cells = row.split(CELL_BREAK).map(cell => cell.trim()).filter(Boolean);
  return cells.every(cell => !cell.includes('\n') && cell.length <= MAX_CELL) ? cells : null;
}

/** Таблица из импортированного текста или null, если это обычный текст. */
export function feedTable(raw: string | null | undefined): FeedTable | null {
  if (!raw) return null;
  const parts = plain(raw).split(ROW_BREAK).map(cellsOf);
  if (parts.some(cells => cells === null)) return null;
  const rows = (parts as string[][]).filter(cells => cells.length > 0);
  const width = rows.reduce((max, cells) => Math.max(max, cells.length), 0);
  const full = rows.filter(cells => cells.length === width);
  if (width < 3 || full.length < 2) return null;
  const body = full.slice(1);
  const right = Array.from({ length: width }, (_, col) => body.every(cells => NUMBER.test(cells[col] ?? '')));
  // Счёт и спецификация всегда с числами; ровные абзацы без чисел — переписка.
  return right.some(Boolean) ? { width, rows, right } : null;
}

/** Абзацы без пустых строк между ними; переносы внутри абзаца остаются. */
export function paragraphs(text: string): string[] {
  return text.split(/\n[ \t]*\n/).map(block => block.trim()).filter(Boolean);
}

/** Комментарий выше примерно десяти строк показываем свёрнутым. */
export function isLongText(text: string, table: FeedTable | null): boolean {
  if (table) return table.rows.length > MAX_TABLE_ROWS;
  const lines = paragraphs(text).reduce((sum, block) => sum + block.split('\n')
    .reduce((count, line) => count + Math.max(1, Math.ceil(line.length / CHARS_PER_LINE)), 0), 0);
  return lines > MAX_LINES;
}
