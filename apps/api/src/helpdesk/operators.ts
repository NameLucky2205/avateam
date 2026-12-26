/**
 * Операторы линии обращений и их нагрузка.
 *
 * Линия — бот, через который пришло обращение. Операторы линии — люди из
 * настроек бота («Операторы линии»); если там никого нет или все ушли — участники
 * команды обращения. Их уведомляют о новом обращении, из них выбирает
 * автораспределение. Агенты ИИ и внешние учётки операторами не бывают.
 */
import type { Db } from '../db.js';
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
 * Нагрузка операторов по обращениям: сколько получено сегодня (по поясу
 * организации), сколько открыто сейчас и когда досталось последнее.
 *
 * «Получено» — момент назначения: у взятого из очереди это taken_at, у
 * распределённого автоматически — создание обращения.
 */
export async function operatorLoads(
  db: Db, acc: number, userIds: number[], ticketTypeId: number, timeZone: string
): Promise<OperatorLoad[]> {
  const rows = (await db.query(
    `WITH day AS (SELECT (date_trunc('day', now() AT TIME ZONE $4) AT TIME ZONE $4) AS start),
          got AS (
            SELECT x.user_id, GREATEST(r.created_at, COALESCE(r.taken_at, r.created_at)) AS at,
                   (r.status_id IS NULL OR s.active) AS open
              FROM record_assignees x
              JOIN records r ON r.id = x.record_id
              LEFT JOIN statuses s ON s.id = r.status_id
             WHERE x.role = 'assignee' AND x.user_id = ANY($2::bigint[])
               AND r.account_id = $1 AND r.object_type_id = $3 AND r.deleted_at IS NULL)
     SELECT o.uid AS "userId",
            count(g.user_id) FILTER (WHERE g.at >= (SELECT start FROM day))::int AS today,
            count(g.user_id) FILTER (WHERE g.open)::int AS open,
            max(g.at) AS "lastAssignedAt"
       FROM unnest($2::bigint[]) AS o(uid)
       LEFT JOIN got g ON g.user_id = o.uid
      GROUP BY o.uid`,
    [acc, userIds, ticketTypeId, timeZone]
  )).rows as { userId: number | string; today: number; open: number; lastAssignedAt: Date | null }[];
  return rows.map((row) => ({
    userId: Number(row.userId),
    today: row.today,
    open: row.open,
    lastAssignedAt: row.lastAssignedAt ? new Date(row.lastAssignedAt).toISOString() : null,
  }));
}
