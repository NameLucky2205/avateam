/*
 * Все доски, на которых лежит запись, — для карточки задачи.
 *
 * Было: карточка знала одно размещение — первичное (RECORD_SELECT, LATERAL loc
 * с LIMIT 1). Задача, стоящая сразу на «Релиз версии 3.3.0 - Dogma» и на
 * «Релиз версии X.X.X», открытая с доски X.X.X, показывала в «Доска и колонка»
 * Dogma: человек смотрел на одну доску, а карточка утверждала другую.
 * Стало: сервер отдаёт все размещения массивом, а карточка выбирает то, что
 * относится к открытой доске, и подсказывает, где ещё лежит задача.
 * Почему: жучок №79 (задача №60672, 16.10.2026).
 *
 * Архивные доски не отдаём — их нет в списке досок, и выбрать их в карточке
 * нельзя. Доски закрытых для человека проектов — тоже: имя приватной доски
 * само по себе сведения.
 */
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { projectVisibilitySql } from './project-access.js';

export interface RecordLocation {
  boardId: number;
  boardName: string;
  columnId: number;
  columnName: string | null;
  /** Первичное размещение — то, которым управляется статус записи. */
  isPrimary: boolean;
  projectName: string | null;
}

/** Размещения записи: первичное первым, дальше по номеру доски — порядок как у RECORD_SELECT. */
export async function recordLocations(recordId: number, viewer?: { userId: number }): Promise<RecordLocation[]> {
  const params: unknown[] = [recordId, await accountId()];
  let visibility = '';
  if (viewer) {
    params.push(viewer.userId);
    visibility = `AND ${projectVisibilitySql('b.project_id', `$${params.length}`)}`;
  }
  const rows = (await pool.query(
    `SELECT l.board_id AS "boardId", b.name AS "boardName",
            l.column_id AS "columnId", c.name AS "columnName",
            l.is_primary AS "isPrimary", p.title AS "projectName"
       FROM record_locations l
       JOIN boards b ON b.id = l.board_id AND b.account_id = $2 AND b.archived_at IS NULL
       LEFT JOIN board_columns c ON c.id = l.column_id
       LEFT JOIN records p ON p.id = b.project_id AND p.account_id = b.account_id
      WHERE l.record_id = $1 ${visibility}
      ORDER BY l.is_primary DESC, l.board_id`,
    params
  )).rows as Array<Record<string, unknown>>;
  return rows.map(toLocation);
}

function toLocation(r: Record<string, unknown>): RecordLocation {
  return {
    boardId: Number(r.boardId),
    boardName: String(r.boardName),
    columnId: Number(r.columnId),
    columnName: r.columnName == null ? null : String(r.columnName),
    isPrimary: r.isPrimary === true,
    projectName: r.projectName == null ? null : String(r.projectName),
  };
}
