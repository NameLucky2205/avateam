/**
 * Операторы линии обращений и их нагрузка.
 *
 * Линия — бот, через который пришло обращение. Операторы линии — люди из
 * настроек бота («Операторы линии»); если там никого нет или все ушли — участники
 * команды обращения. Их уведомляют о новом обращении, из них выбирает
 * автораспределение. Агенты ИИ и внешние учётки операторами не бывают.
 */
import type { Db } from '../db.js';
import { RECORD_OPEN_SQL } from '../record-open.js';
import type { OperatorLoad } from './distribution.js';

/**
 * Живой сотрудник-человек: не агент ИИ, не внешняя учётка и не учётка-группа
 * (отделы из Планфикса выбираются в людях, но взять обращение не могут).
 */
export const OPERATOR_SQL = `u.status = 'active' AND u.kind = 'staff' AND u.is_staff AND u.type = 'user'`;
const STAFF_SQL = `u.account_id = $1 AND ${OPERATOR_SQL}`;

// data.botId пишет приём, но поле data правится через API: мусор в нём не
// должен ронять приём сообщения ошибкой приведения типа.
const BOT_ID_SQL = `CASE WHEN r.data->>'botId' ~ '^[0-9]{1,18}$' THEN (r.data->>'botId')::bigint END`;

async function ids(db: Db, sql: string, params: unknown[]): Promise<number[]> {
  return (await db.query(sql, params)).rows.map((row: { id: number | string }) => Number(row.id));
}

/** Операторы линии обращения: из настроек бота, иначе — команда обращения. */
export async function lineOperators(db: Db, acc: number, recordId: number): Promise<number[]> {
  const fromBot = await ids(db, `
    SELECT u.id FROM records r
      JOIN channel_bots b ON b.id = ${BOT_ID_SQL} AND b.account_id = r.account_id
      JOIN users u ON u.id = ANY(b.assignee_ids)
     WHERE r.id = $2 AND r.account_id = $1 AND ${STAFF_SQL}
     ORDER BY u.id`, [acc, recordId]);
  if (fromBot.length) return fromBot;
  return ids(db, `
    SELECT u.id FROM records r
      JOIN team_members tm ON tm.team_id = r.team_id
      JOIN users u ON u.id = tm.user_id
     WHERE r.id = $2 AND r.account_id = $1 AND ${STAFF_SQL}
     ORDER BY u.id`, [acc, recordId]);
}

/** Исполнители записи (роль assignee). */
export async function assigneeIdsOf(db: Db, recordId: number): Promise<number[]> {
  return ids(db, `SELECT user_id AS id FROM record_assignees WHERE record_id = $1 AND role = 'assignee' ORDER BY user_id`,
    [recordId]);
}

/**
 * Записи о назначении из бэкфиллов и импорта Planfix: их created_at — момент
 * миграции, а не реального назначения оператору (как в overview-asof.ts).
 */
const RESTORED_ASSIGNMENT_SQL = `(a.payload ? 'backfill' OR a.payload ? 'migration' OR COALESCE(a.payload->>'source', '') = 'planfix')`;

/**
 * Запрос дневной и текущей нагрузки операторов по обращениям (GitLab #566):
 *  - момент получения обращения оператором — время последнего реального
 *    назначения этого оператора в record_actions (учитывает переназначения
 *    сегодня и взятые сегодня импортированные обращения Planfix без taken_at),
 *    а при отсутствии записи в ленте — откат к created_at / taken_at;
 *  - признак «открыто» — единый RECORD_OPEN_SQL (исключает закрытые обращения
 *    Planfix без системного статуса и дубли).
 */
export const OPERATOR_LOADS_SQL = `WITH day AS (SELECT (date_trunc('day', now() AT TIME ZONE $4) AT TIME ZONE $4) AS start),
          got AS (
            SELECT x.user_id,
                   COALESCE(
                     aa.assigned_at,
                     GREATEST(
                       r.created_at,
                       CASE
                         WHEN r.taken_by IS NULL OR r.taken_by = x.user_id
                           THEN COALESCE(r.taken_at, r.created_at)
                         ELSE r.created_at
                       END
                     )
                   ) AS at,
                   ${RECORD_OPEN_SQL} AS open
              FROM record_assignees x
              JOIN records r ON r.id = x.record_id
              LEFT JOIN statuses s ON s.id = r.status_id
              LEFT JOIN LATERAL (
                SELECT a.created_at AS assigned_at
                  FROM record_actions a
                 WHERE a.record_id = r.id
                   AND a.type = 'system'
                   AND a.payload->>'kind' = 'assignee'
                   AND a.payload->>'action' = 'added'
                   AND a.payload->>'role' = 'assignee'
                   AND a.payload->>'userId' = x.user_id::text
                   AND NOT ${RESTORED_ASSIGNMENT_SQL}
                 ORDER BY a.created_at DESC, a.id DESC
                 LIMIT 1
              ) aa ON true
             WHERE x.role = 'assignee' AND x.user_id = ANY($2::bigint[])
               AND r.account_id = $1 AND r.object_type_id = $3
               AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL)
     SELECT o.uid AS "userId",
            count(g.user_id) FILTER (WHERE g.at >= (SELECT start FROM day))::int AS today,
            count(g.user_id) FILTER (WHERE g.open)::int AS open,
            max(g.at) AS "lastAssignedAt"
       FROM unnest($2::bigint[]) AS o(uid)
       LEFT JOIN got g ON g.user_id = o.uid
      GROUP BY o.uid`;

/**
 * Нагрузка операторов по обращениям: сколько получено сегодня (по поясу
 * организации), сколько открыто сейчас и когда досталось последнее.
 *
 * «Получено» — момент назначения оператору: последняя запись о назначении из
 * ленты (включая сегодняшние переназначения и взятые обращения Planfix), а при
 * её отсутствии — создание обращения или первое взятие этим оператором.
 */
export async function operatorLoads(
  db: Db, acc: number, userIds: number[], ticketTypeId: number, timeZone: string
): Promise<OperatorLoad[]> {
  if (!userIds.length) return [];
  const rows = (await db.query(
    OPERATOR_LOADS_SQL,
    [acc, userIds, ticketTypeId, timeZone]
  )).rows as { userId: number | string; today: number; open: number; lastAssignedAt: Date | null }[];
  return rows.map((row) => ({
    userId: Number(row.userId),
    today: row.today,
    open: row.open,
    lastAssignedAt: row.lastAssignedAt ? new Date(row.lastAssignedAt).toISOString() : null,
  }));
}
