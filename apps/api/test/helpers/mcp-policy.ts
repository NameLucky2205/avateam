import { pool, runWithAccount } from '../../src/db.js';

// Параллельные наборы используют общий тестовый аккаунт. Добавляем только
// собственную временную учётку, без смены режима и прав других участников.
export async function testMemberMcpAccess(acc: number, userId: number, grant: boolean): Promise<void> {
  if (!acc || !userId) return;
  await runWithAccount(acc, () => pool.query(grant
    ? `INSERT INTO mcp_access_policy(account_id, user_ids) VALUES ($1, ARRAY[$2::bigint])
       ON CONFLICT (account_id) DO UPDATE SET user_ids=array_append(mcp_access_policy.user_ids, $2::bigint)`
    : `UPDATE mcp_access_policy SET user_ids=array_remove(user_ids, $2::bigint) WHERE account_id=$1`,
    [acc, userId]));
}
