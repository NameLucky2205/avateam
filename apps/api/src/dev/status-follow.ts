import type pg from 'pg';
import { columnStagesOf } from './deploy-scheme-rules.js';

/**
 * Карточки задачи едут следом за её статусом — только на досках, где это
 * включено («Автоматизация доски», boards.move_on_status).
 *
 * Единственное место, где смена статуса двигает карточки. Раньше запрос жил
 * внутри records.ts, а сценарии (scenarios/operations.ts) меняли статус мимо
 * него: на доске с включённым автопереносом карточка после сценария оставалась
 * в старой колонке. Теперь оба пути зовут эту функцию, и выключенный тумблер
 * соблюдается одинаково (жучок №217, QA 19.10.2026).
 *
 * Правила (подробности — в records.ts, setStatusInTransaction):
 * - двигаем размещение на КАЖДОЙ доске, где у записи есть карточка и колонка
 *   с этим статусом, — но только если доска разрешает (move_on_status);
 * - закрытые спринты и архивные доски не трогаем — они только для чтения;
 * - карточку в колонке с тем же статусом не трогаем: на досках из переноса
 *   один статус стоит у нескольких колонок, и человек сам выбрал из них;
 * - иначе — в первую подходящую колонку по порядку;
 * - у закрытого статуса своей колонки нет (отменённая задача, а колонки
 *   «Отменено» на доске нет) — в колонку завершения: этап «отменено» для
 *   отменённой, иначе этап «готово». Карточку, которая уже стоит в колонке
 *   завершения, не трогаем. Было: такая карточка оставалась в «Бэклоге» с
 *   подписью «Отменена» и считалась нагрузкой (GitLab #15 и #27, доска 5,
 *   #59827); финальные статусы уходят в «Готово» — как предлагал #27.
 * - byStage (события кода у проекта со схемой выкладки, GitLab #384): колонка без
 *   статуса подходит по своему значению — «Ревью» со значением «проверка» ничем не
 *   хуже колонки со статусом, а карточку, уже стоящую в такой, не трогаем.
 *
 * Пишем прямо в размещение, без вызова переноса: тот сам меняет статус, и
 * получилось бы кольцо. Возвращает число передвинутых карточек.
 */
export async function followStatusOnBoards(
  c: Pick<pg.PoolClient, 'query'>, recordId: number, statusKey: string, actorId: number | null = null, byStage = false,
): Promise<number> {
  const stages = byStage ? columnStagesOf(statusKey) : [];
  const moved = await c.query(
    `WITH st AS (
       -- Статус уже записан (setStatusInTransaction, сценарий), поэтому
       -- «закрыт ли он» берём у самой записи.
       SELECT s.active = false AS closed FROM records r JOIN statuses s ON s.id = r.status_id WHERE r.id = $1
     )
     UPDATE record_locations l
        SET column_id = col.id
       FROM board_columns cur
       JOIN boards b ON b.id = cur.board_id AND b.move_on_status AND b.closed_at IS NULL AND b.archived_at IS NULL
       JOIN LATERAL (
         SELECT c2.id, c2.status_key IS NOT DISTINCT FROM $2::text OR (c2.status_key IS NULL AND c2.stage = $3::text) AS exact FROM board_columns c2
          WHERE c2.board_id = cur.board_id
            AND (c2.status_key = $2::text
                 OR (c2.status_key IS NULL AND c2.stage = $3::text)
                 OR (c2.stage IN ('done', 'cancelled') AND COALESCE((SELECT closed FROM st), false)
                     AND NOT EXISTS (SELECT 1 FROM board_columns own
                                      WHERE own.board_id = cur.board_id AND own.status_key = $2::text)))
          ORDER BY c2.status_key IS NOT DISTINCT FROM $2::text DESC,
                   c2.stage = CASE WHEN $2::text = 'cancelled' THEN 'cancelled' ELSE 'done' END DESC,
                   c2.position, c2.id
          LIMIT 1
       ) col ON true
      WHERE l.record_id = $1
        AND cur.id = l.column_id
        AND cur.status_key IS DISTINCT FROM $2::text
        AND NOT (cur.status_key IS NULL AND cur.stage = ANY($4::text[]))
        AND col.id <> l.column_id
        AND (col.exact OR cur.stage NOT IN ('done', 'cancelled'))
      RETURNING l.record_id AS "recordId",l.board_id AS "boardId",l.column_id AS "columnId",cur.id AS "fromColumnId"`,
    [recordId, statusKey, stages[0] ?? null, stages]
  );
  for (const row of moved.rows as Array<{ recordId: number; boardId: number; columnId: number; fromColumnId: number }>) {
    await c.query(`INSERT INTO record_actions(record_id,author_id,type,text,payload)
      VALUES($1,$2,'system',NULL,$3::jsonb)`, [row.recordId, actorId,
      JSON.stringify({ kind: 'column_move', source: 'status_follow', boardId: row.boardId,
        columnId: row.columnId, fromColumnId: row.fromColumnId })]);
  }
  return moved.rowCount ?? 0;
}
