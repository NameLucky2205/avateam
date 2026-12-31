import { t as tr } from '@avateam/shared';
import type { Role } from '../auth/sessions.js';
import { pool, tx } from '../db.js';
import { auditPermissionChange } from '../permission-context.js';
import { displayNameSql } from '../user-name.js';
import { keyToolCatalog, validateKeyTools } from './key-policy.js';
import { toolCategories } from './data-categories.js';
import { MCP_ROLE_SQL } from './access-role.js';

export interface McpAccessPolicy {
  version: number;
  mode: 'all' | 'selected' | 'off';
  userIds: number[];
  teamIds: number[];
  deniedUserIds: number[];
  allowedTools: string[];
  blockedCategories: string[];
}

interface PolicyRow extends Pick<McpAccessPolicy, 'mode' | 'version' | 'blockedCategories'> {
  userIds: (number | string)[];
  teamIds: (number | string)[];
  deniedUserIds: (number | string)[];
  allowedTools: string[] | null;
}

const policyColumns = `version, mode, user_ids AS "userIds", team_ids AS "teamIds",
  denied_user_ids AS "deniedUserIds", allowed_tools AS "allowedTools", blocked_categories AS "blockedCategories"`;

const allTools = () => keyToolCatalog().map(t => t.name);

function policyOf(row?: PolicyRow): McpAccessPolicy {
  if (!row) {
    return { version: 0, mode: 'selected', userIds: [], teamIds: [], deniedUserIds: [],
      allowedTools: allTools(), blockedCategories: [] };
  }
  // Парсер PostgreSQL для bigint[] не использует настройку скалярного bigint.
  return {
    ...row, userIds: row.userIds.map(Number), teamIds: row.teamIds.map(Number),
    deniedUserIds: row.deniedUserIds.map(Number), allowedTools: row.allowedTools ?? allTools(),
  };
}

/** Проверяем заново при каждом запросе, включая уже выпущенные ключи.
 * Режим действует для участников. Ограничения инструментов общие для всех ролей.
 * Здесь важна роль владельца в компании, а не пониженная роль ключа.
 */
export async function resolveMcpAccess(acc: number, userId: number) {
  const { rows } = await pool.query<{
    enabled: boolean; allowedTools: string[] | null; blockedCategories: string[] | null;
  }>(
    `SELECT (${MCP_ROLE_SQL} IN ('owner','admin') OR (
        ${MCP_ROLE_SQL}='member' AND NOT (u.id = ANY(p.denied_user_ids)) AND (
          p.mode='all' OR (p.mode='selected' AND (
            u.id = ANY(p.user_ids) OR EXISTS (
              SELECT 1 FROM team_members m JOIN teams t ON t.id=m.team_id
               WHERE m.user_id=u.id AND t.account_id=u.account_id AND t.id = ANY(p.team_ids)
            )
          ))
        )
      )) IS TRUE AS enabled, p.allowed_tools AS "allowedTools", p.blocked_categories AS "blockedCategories"
       FROM users u LEFT JOIN mcp_access_policy p ON p.account_id=u.account_id
      WHERE u.account_id=$1 AND u.id=$2 AND u.status='active' AND u.is_staff AND u.type='user'`,
    [acc, userId],
  );
  const row = rows[0];
  if (!row?.enabled) return { enabled: false, allowedTools: [] as string[], blockedCategories: [] as string[] };
  return { enabled: true, allowedTools: row.allowedTools ?? allTools(), blockedCategories: row.blockedCategories ?? [] };
}

export async function mcpAdminOverview(acc: number, role: Role) {
  const [stored, users, teams, keys] = await Promise.all([
    pool.query<PolicyRow>(`SELECT ${policyColumns} FROM mcp_access_policy WHERE account_id=$1`, [acc]),
    pool.query<{ id: number; name: string; role: Role; isStaff: boolean; active: boolean }>(
      `SELECT u.id, ${displayNameSql('u')} AS name, ${MCP_ROLE_SQL} AS role, u.is_staff AS "isStaff", u.status='active' AS active
         FROM users u WHERE u.account_id=$1 AND u.type='user'
           AND (u.is_staff OR EXISTS (
             SELECT 1 FROM api_keys k WHERE k.user_id=u.id AND k.account_id=u.account_id
           ))
        ORDER BY name,u.id`, [acc],
    ),
    pool.query<{ id: number; name: string }>('SELECT id, name FROM teams WHERE account_id=$1 ORDER BY name,id', [acc]),
    pool.query(
      `SELECT k.id,k.name,k.user_id AS "userId",k.created_at AS "createdAt",k.last_used_at AS "lastUsedAt",
              k.expires_at AS "expiresAt",k.role_limit AS "roleLimit",k.allowed_tools AS "allowedTools",
              ($2='owner' OR u.role<>'owner') AS "canRevoke"
         FROM api_keys k JOIN users u ON u.id=k.user_id AND u.account_id=k.account_id
        WHERE k.account_id=$1 ORDER BY k.id DESC`, [acc, role],
    ),
  ]);
  const policy = policyOf(stored.rows[0]);
  // Удалённые команды и учётки больше нельзя выбрать или отправить на сохранение.
  const members = new Set(users.rows.filter(u => u.isStaff && u.role === 'member').map(u => u.id));
  const teamIds = new Set(teams.rows.map(t => t.id));
  const tools = keyToolCatalog().map(entry => ({
    ...entry,
    groupName: tr(entry.groupName),
    description: tr(entry.description),
    categories: toolCategories(entry.name),
  }));
  const names = new Set(tools.map(t => t.name));
  return {
    policy: {
      ...policy,
      userIds: policy.userIds.filter(id => members.has(id)),
      deniedUserIds: policy.deniedUserIds.filter(id => members.has(id)),
      teamIds: policy.teamIds.filter(id => teamIds.has(id)),
      allowedTools: policy.allowedTools.filter(name => names.has(name)),
    },
    users: users.rows, teams: teams.rows, keys: keys.rows, tools,
  };
}

function reject(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

export async function saveMcpPolicy(acc: number, input: McpAccessPolicy): Promise<McpAccessPolicy> {
  const allowedTools = validateKeyTools(input.allowedTools);
  return tx(async db => {
    // Блокировка защищает и самое первое сохранение настроек двумя администраторами.
    await db.query('INSERT INTO mcp_access_policy(account_id) VALUES ($1) ON CONFLICT DO NOTHING', [acc]);
    const old = (await db.query<PolicyRow>(
      `SELECT ${policyColumns} FROM mcp_access_policy WHERE account_id=$1 FOR UPDATE`, [acc],
    )).rows[0];
    if (!old || old.version !== input.version) {
      reject(409, 'Настройки MCP уже изменились. Обновите страницу и повторите сохранение.');
    }
    const ids = [...new Set([...input.userIds, ...input.deniedUserIds])];
    const users = await db.query<{ id: number; active: boolean }>(
      `SELECT id, status='active' AS active FROM users u WHERE account_id=$1 AND id=ANY($2::bigint[])
         AND ${MCP_ROLE_SQL}='member' AND is_staff AND type='user' FOR SHARE`, [acc, ids],
    );
    const teams = await db.query(
      'SELECT id FROM teams WHERE account_id=$1 AND id=ANY($2::bigint[]) FOR SHARE', [acc, input.teamIds],
    );
    const prior = new Set(old.userIds.map(Number));
    const requested = new Set(input.userIds);
    if (users.rows.length !== ids.length ||
        users.rows.some(u => !u.active && !prior.has(u.id) && requested.has(u.id))) {
      reject(400, 'Выберите сотрудников из списка участников компании.');
    }
    if (teams.rows.length !== new Set(input.teamIds).size) {
      reject(400, 'Выберите отделы из списка компании.');
    }
    const result = await db.query<PolicyRow>(
      `UPDATE mcp_access_policy SET version=version+1, mode=$2, user_ids=$3, team_ids=$4,
          denied_user_ids=$5, allowed_tools=$6, blocked_categories=$7
        WHERE account_id=$1 RETURNING ${policyColumns}`,
      [acc, input.mode, [...requested], [...new Set(input.teamIds)], [...new Set(input.deniedUserIds)],
        allowedTools, [...new Set(input.blockedCategories)]],
    );
    const updated = policyOf(result.rows[0]!);
    await auditPermissionChange('mcp.policy.changed', 'mcp:access', policyOf(old), updated, db);
    return updated;
  });
}

/** Ключ владельца может отозвать только владелец, даже при прямом вызове API. */
export async function revokeManagedMcpKey(acc: number, role: Role, keyId: number): Promise<void> {
  await tx(async db => {
    const key = (await db.query<{ userId: number; role: Role }>(
      `SELECT k.user_id AS "userId",u.role
         FROM api_keys k JOIN users u ON u.id=k.user_id AND u.account_id=k.account_id
        WHERE k.account_id=$1 AND k.id=$2 FOR UPDATE OF k FOR SHARE OF u`, [acc, keyId],
    )).rows[0];
    if (!key) reject(404, 'Ключ не найден');
    if (key.role === 'owner' && role !== 'owner') reject(403, 'Ключ владельца может отозвать только владелец');
    await db.query('DELETE FROM api_keys WHERE account_id=$1 AND id=$2', [acc, keyId]);
    await auditPermissionChange('mcp.key.revoked', 'api-key:' + keyId, { userId: key.userId }, null, db);
  });
}
