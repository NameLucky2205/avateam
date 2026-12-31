import type pg from 'pg';
import { emit } from '../events.js';

/*
 * Срок из спринта — следом за поясом организации (жучок №214, QA 19.10.2026).
 *
 * Было: срок из спринта ставится на 23:59 последнего дня в поясе организации
 * (sprint-due.ts). На боевом пояс организации остался умолчанием Etc/UTC, и
 * карточки доски 175 (спринт 01–31.10.2026) получили 31.10 23:59 UTC — в
 * Якутске это уже 01.11 08:59. Когда владелец выставит пояс, новые постановки
 * пойдут правильно, а поставленные раньше так и остались бы «01.11 08:59».
 * Стало: смена пояса организации пересчитывает такие сроки на конец спринта в
 * новом поясе. Та же выборка — в миграции 0196 (для пояса, выставленного до
 * выкладки).
 *
 * Трогаем только то, что точно поставил спринт, а не человек:
 *   - задача (task) на доске с датой окончания, не удалена, не завершена;
 *   - срок равен концу спринта ЭТОЙ доски в прежнем поясе;
 *   - последняя правка срока в ленте — «взят из спринта» этой же доски
 *     (field_change, source = 'sprint', boardId) и поставила ровно этот срок.
 * Срок, совпавший с концом спринта случайно (поставлен руками), не трогаем:
 * последняя правка у него — человека. Пересчёт пишется в ленту той же
 * пометкой «из спринта», поэтому следующий пересчёт его снова узнает.
 * Повторный вызов ничего не меняет: пересчитанный срок уже не равен концу
 * спринта в прежнем поясе.
 */

export interface ReanchoredDue {
  recordId: number;
  boardId: number;
  oldDue: string;
  newDue: string;
}

/**
 * Пересчитать сроки из спринта с пояса fromTz на toTz. Пояса проверяет
 * вызывающий (isValidTimezone); одинаковые — ничего не делаем.
 */
export async function reanchorSprintDues(
  c: pg.PoolClient,
  args: { accountId: number; fromTz: string; toTz: string; actorId: number | null },
): Promise<ReanchoredDue[]> {
  if (args.fromTz === args.toTz) return [];
  const changed = (await c.query(
    `WITH candidate_records AS (
       SELECT DISTINCT r.id AS record_id, r.due_at AS old_due
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
         LEFT JOIN statuses s ON s.id = r.status_id
         JOIN record_locations l ON l.record_id = r.id AND l.account_id = r.account_id
         JOIN boards b ON b.id = l.board_id AND b.account_id = r.account_id AND b.ends_on IS NOT NULL
        WHERE r.account_id = $1
          AND r.deleted_at IS NULL
          AND s.active IS DISTINCT FROM FALSE
          AND r.due_at = (b.ends_on + time '23:59') AT TIME ZONE $2
     ),
     last_due AS (
       SELECT cr.record_id, cr.old_due,
              (last.ch->>'boardId')::bigint AS board_id
         FROM candidate_records cr
         JOIN LATERAL (
           SELECT ch
             FROM record_actions a
            CROSS JOIN LATERAL jsonb_array_elements(a.payload->'changes') ch
            WHERE a.record_id = cr.record_id AND a.type = 'field_change' AND ch->>'key' = 'dueAt'
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT 1
         ) last ON last.ch->>'source' = 'sprint'
               AND last.ch->>'boardId' ~ '^[0-9]+$'
               AND (last.ch->>'new')::timestamptz = cr.old_due
     ),
     marked AS (
       SELECT DISTINCT ON (ld.record_id)
              ld.record_id, b.id AS board_id, b.name AS board_name, ld.old_due,
              (b.ends_on + time '23:59') AT TIME ZONE $3 AS new_due
         FROM last_due ld
         JOIN record_locations l ON l.record_id = ld.record_id AND l.board_id = ld.board_id AND l.account_id = $1
         JOIN boards b ON b.id = l.board_id AND b.account_id = $1 AND b.ends_on IS NOT NULL
        WHERE ld.old_due = (b.ends_on + time '23:59') AT TIME ZONE $2
          AND (b.ends_on + time '23:59') AT TIME ZONE $3 <> ld.old_due
        ORDER BY ld.record_id, l.is_primary DESC, b.id
     )
     UPDATE records r
        SET due_at = m.new_due, updated_at = now()
       FROM marked m
      WHERE r.id = m.record_id
     RETURNING r.id AS "recordId", m.board_id AS "boardId", m.board_name AS "boardName",
               m.old_due AS "oldDue", m.new_due AS "newDue"`,
    [args.accountId, args.fromTz, args.toTz]
  )).rows as Array<{ recordId: number; boardId: number; boardName: string; oldDue: Date; newDue: Date }>;

  const out: ReanchoredDue[] = [];
  for (const row of changed) {
    const change = {
      key: 'dueAt',
      label: 'Срок',
      old: new Date(row.oldDue).toISOString(),
      new: new Date(row.newDue).toISOString(),
      note: `взят из спринта «${row.boardName}», пересчитан в поясе организации ${args.toTz}`,
      source: 'sprint',
      boardId: Number(row.boardId),
    };
    await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, payload) VALUES ($1, $2, 'field_change', $3)`,
      [row.recordId, args.actorId, JSON.stringify({ changes: [change] })]
    );
    await emit(c, {
      accountId: args.accountId, aggregateType: 'record', aggregateId: Number(row.recordId), type: 'record.updated',
      payload: { changed: ['dueAt'] }, actorId: args.actorId,
    });
    out.push({ recordId: Number(row.recordId), boardId: Number(row.boardId), oldDue: change.old, newDue: change.new });
  }
  return out;
}
