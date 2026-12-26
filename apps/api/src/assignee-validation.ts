/** Проверка полного списка до первой записи: API, создание и MCP одинаковы. */
import { pool } from './db.js';
import type { AssigneeRole } from './record-roles.js';
import { t } from '@avateam/shared';

/**
 * Служебная учётка из миграции 0193. Вид после миграции меняется, поэтому
 * сверяем только устойчивые признаки. Выражение для запросов к одной таблице users.
 */
export const CAN_BE_ASSIGNEE_SQL = `NOT (
  login = 'agent' AND lower(btrim(COALESCE(email, ''))) = 'agent@avateam.local' AND type = 'user'
)`;

export async function assertAssignableUsers(
  accountId: number, userIds: readonly number[],
  { role = 'assignee', current = [] }: { role?: AssigneeRole; current?: readonly number[] } = {},
): Promise<void> {
  const ids = [...new Set(userIds)];
  if (!ids.length) return;
  const { rows } = await pool.query<{ id: string | number; status: string; canBeAssignee: boolean }>(
    `SELECT id, status, ${CAN_BE_ASSIGNEE_SQL} AS "canBeAssignee"
       FROM users WHERE account_id=$1 AND id = ANY($2::bigint[])`, [accountId, ids]
  );
  const found = new Map(rows.map((row) => [Number(row.id), row.status]));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) throw Object.assign(new Error(t('Сотрудник не найден: {v0}', { v0: missing.join(', ') })), { status: 400 });
  const blocked = ids.filter((id) => found.get(id) === 'blocked');
  if (blocked.length) throw Object.assign(new Error(t('Сотрудник заблокирован — назначить нельзя: {v0}', { v0: blocked.join(', ') })), { status: 400 });
  if (role === 'assignee' && rows.some((row) => row.canBeAssignee === false && !current.includes(Number(row.id)))) {
    throw Object.assign(new Error('Служебную учётную запись нельзя назначить исполнителем'), { status: 400 });
  }
}
