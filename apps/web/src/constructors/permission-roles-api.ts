import { req } from '../http';

export interface NamedPermissionRule {
  objectTypeId: number; canView: boolean; canCreate: boolean; canEdit: boolean; canDelete: boolean; rowScope: 'all' | 'own' | 'team';
}
export interface NamedPermissionRole { id: number; key?: string; name: string; kind: 'custom' | 'agent'; active: boolean; rules: NamedPermissionRule[] }
export interface PermissionRoleUser { id: number; name: string; login: string; role: string; kind: string; permissionRoleId: number | null }
export interface PermissionAuditItem { id: number; event: string; target: string; actorName: string | null; createdAt: string; before: unknown; after: unknown }
export const permissionRolesApi = {
  list: () => req<NamedPermissionRole[]>('/api/permission-roles'),
  create: (name: string, kind: NamedPermissionRole['kind']) => req<NamedPermissionRole>('/api/permission-roles', { method: 'POST', body: JSON.stringify({ name, kind }) }),
  save: (role: NamedPermissionRole) => req<{ ok: true }>('/api/permission-roles/' + role.id, { method: 'PUT',
    body: JSON.stringify({
      name: role.name,
      active: role.active,
      rules: role.rules.map(({ objectTypeId, canView, canCreate, canEdit, canDelete, rowScope }) => ({
        objectTypeId, canView, canCreate, canEdit, canDelete, rowScope,
      })),
    }) }),
  users: () => req<PermissionRoleUser[]>('/api/permission-role-users'),
  assign: (userId: number, roleId: number | null) => req<{ ok: true }>('/api/permission-role-users/' + userId, { method: 'PUT', body: JSON.stringify({ roleId }) }),
  audit: () => req<PermissionAuditItem[]>('/api/permission-audit?limit=50'),
};
