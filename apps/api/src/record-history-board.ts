import { pool } from './db.js';

/**
 * Переносы карточки по доскам — в «Историю» записи.
 *
 * Перенос на доске пишется в ленту (dev/boards.ts: column_move, board_remove),
 * но «История» их не отдавала, а лента карточки задачи на доске собирается
 * именно из «Истории»: два «перенёс карточку» из прогона B были в базе и не
 * были видны (GitLab #105). Название доски и колонки — на момент чтения:
 * переименованная колонка покажется новым именем, удалённая — «колонка удалена».
 */
export const BOARD_HISTORY_KINDS = ['column_move', 'board_remove'] as const;
export type BoardHistoryKind = (typeof BOARD_HISTORY_KINDS)[number];

export function isBoardHistoryKind(kind: unknown): kind is BoardHistoryKind {
  return (BOARD_HISTORY_KINDS as readonly unknown[]).includes(kind);
}

export interface BoardNames {
  boards: ReadonlyMap<number, string>;
  columns: ReadonlyMap<number, string>;
}

function idOf(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Строка истории: «перенёс карточку: «Тест доска» › «В работе»». */
export function boardHistoryText(kind: BoardHistoryKind, payload: Record<string, unknown>, names: BoardNames): string {
  const boardId = idOf(payload.boardId);
  const board = boardId != null ? names.boards.get(boardId) : undefined;
  const boardPart = board ? `«${board}»` : 'доска удалена';
  if (kind === 'board_remove') return `убрал карточку с доски ${boardPart}`;
  const columnId = idOf(payload.columnId);
  const column = columnId != null ? names.columns.get(columnId) : undefined;
  return `перенёс карточку: ${boardPart} › ${column ? `«${column}»` : 'колонка удалена'}`;
}

/** Имена досок и колонок из payload одним запросом на каждую таблицу. */
export async function loadBoardNames(payloads: ReadonlyArray<Record<string, unknown>>): Promise<BoardNames> {
  const boardIds = [...new Set(payloads.map((p) => idOf(p.boardId)).filter((v): v is number => v != null))];
  const columnIds = [...new Set(payloads.map((p) => idOf(p.columnId)).filter((v): v is number => v != null))];
  const [boards, columns] = await Promise.all([
    boardIds.length
      ? pool.query('SELECT id, name FROM boards WHERE id = ANY($1::bigint[])', [boardIds])
      : Promise.resolve({ rows: [] }),
    columnIds.length
      ? pool.query('SELECT id, name FROM board_columns WHERE id = ANY($1::bigint[])', [columnIds])
      : Promise.resolve({ rows: [] }),
  ]);
  const toMap = (rows: Array<{ id: number | string; name: string }>): Map<number, string> =>
    new Map(rows.map((r) => [Number(r.id), r.name]));
  return { boards: toMap(boards.rows as never), columns: toMap(columns.rows as never) };
}
