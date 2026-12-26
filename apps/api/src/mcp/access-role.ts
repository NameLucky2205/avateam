import type { Role } from '../auth/sessions.js';

// Та же граница управления, что у requireRole('owner','admin'). Дополнительная
// роль переводит администратора в режим участника для личного доступа к MCP.
export function mcpRole(role: Role, permissionRoleId?: number | null): Role {
  return role === 'admin' && permissionRoleId != null ? 'member' : role;
}

// Во всех выборках таблица пользователей имеет псевдоним u.
export const MCP_ROLE_SQL =
  "CASE WHEN u.role='admin' AND u.permission_role_id IS NOT NULL THEN 'member' ELSE u.role END";
