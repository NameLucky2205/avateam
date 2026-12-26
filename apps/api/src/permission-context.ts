import { AsyncLocalStorage } from 'node:async_hooks';
import { currentAccountId, pool, type Db } from './db.js';
import { accountId } from './metamodel.js';

export type PermissionRoleScope = 'all' | 'own' | 'team';
export interface PermissionRoleRule {
  objectTypeId: number; canView: boolean; canCreate: boolean; canEdit: boolean; canDelete: boolean; rowScope: PermissionRoleScope;
}
interface PermissionContext { userId: number; accountId: number; roleId: number | null; rules: ReadonlyMap<number, PermissionRoleRule> }
const context = new AsyncLocalStorage<PermissionContext>();

/** Вызывать ВНУТРИ runWithAccount; HTTP и MCP используют один ограничивающий слой. */
export async function runWithPermissionRole<T>(userId: number, fn: () => T | Promise<T>, db: Db = pool): Promise<T> {
  const account = currentAccountId();
  if (!account) throw Object.assign(new Error('Не определён аккаунт для проверки прав'), { status: 403 });
  const row = (await db.query<{ roleId: number | null; active: boolean | null; status: string }>(
    `SELECT u.permission_role_id AS "roleId",p.active,u.status FROM users u
       LEFT JOIN permission_roles p ON p.id=u.permission_role_id AND p.account_id=u.account_id
      WHERE u.account_id=$1 AND u.id=$2`, [account, userId],
  )).rows[0];
  if (!row || row.status !== 'active') throw Object.assign(new Error('Пользователь недоступен'), { status: 403 });
  const rules = new Map<number, PermissionRoleRule>();
  if (row.roleId != null && row.active) {
    const rows = (await db.query<PermissionRoleRule>(
      `SELECT object_type_id AS "objectTypeId",can_view AS "canView",can_create AS "canCreate",
              can_edit AS "canEdit",can_delete AS "canDelete",row_scope AS "rowScope"
         FROM permission_role_rules WHERE account_id=$1 AND permission_role_id=$2`, [account, row.roleId],
    )).rows;
    for (const rule of rows) rules.set(rule.objectTypeId, rule);
  }
  // Назначенная, но выключенная роль даёт пустую матрицу: отказ, а не базовые права.
  return context.run({ userId, accountId: account, roleId: row.roleId, rules }, fn);
}

/** Фоновые действия от человека обязаны явно установить контекст его роли. */
export async function runWithActorPermissions<T>(userId: number, fn: () => T | Promise<T>): Promise<T> {
  const current = context.getStore();
  if (current?.userId === userId && current.accountId === currentAccountId()) return fn();
  return runWithPermissionRole(userId, fn);
}

export function currentPermissionActor(): number | null {
  const current = context.getStore();
  return current?.accountId === currentAccountId() ? current?.userId ?? null : null;
}
export function hasPermissionRole(): boolean { return context.getStore()?.roleId != null; }
export function permissionRoleAllows(objectTypeId: number, action: 'view' | 'create' | 'edit' | 'delete'): boolean {
  const current = context.getStore();
  if (!current || current.roleId == null) return true;
  if (current.accountId !== currentAccountId()) return false;
  const rule = current.rules.get(objectTypeId);
  if (!rule || !rule.canView) return false;
  return action === 'view' ? rule.canView : action === 'create' ? rule.canCreate : action === 'edit' ? rule.canEdit : rule.canDelete;
}
export function permissionRoleScope(objectTypeId: number): PermissionRoleScope | 'none' {
  const current = context.getStore();
  if (!current || current.roleId == null) return 'all';
  if (current.accountId !== currentAccountId()) return 'none';
  const rule = current.rules.get(objectTypeId);
  return rule?.canView ? rule.rowScope : 'none';
}

/** Ограничение для агрегатов и поиска сразу по нескольким типам записей. */
export function customPermissionReadSql(viewer: { userId: number }, params: unknown[]): string {
  const current = context.getStore();
  if (!current || current.roleId == null) return '';
  if (current.accountId !== currentAccountId() || current.userId !== viewer.userId) return ' AND FALSE';
  const clauses: string[] = [];
  for (const scope of ['all', 'own', 'team'] as const) {
    const ids = [...current.rules.values()].filter((rule) => rule.canView && rule.rowScope === scope).map((rule) => rule.objectTypeId);
    if (!ids.length) continue;
    params.push(ids);
    const typeFilter = 'r.object_type_id=ANY($' + params.length + '::bigint[])';
    if (scope === 'all') { clauses.push('(' + typeFilter + ')'); continue; }
    params.push(viewer.userId);
    const user = '$' + params.length;
    const scopeFilter = scope === 'own' ? '(r.author_id=' + user + ' OR EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id=r.id AND ra.user_id=' + user + '))'
      : 'r.team_id IN (SELECT team_id FROM team_members WHERE user_id=' + user + ')';
    clauses.push('(' + typeFilter + ' AND ' + scopeFilter + ')');
  }
  return clauses.length ? ' AND (' + clauses.join(' OR ') + ')' : ' AND FALSE';
}

/** Аудит без секретов: вызывающий передаёт только разрешённые поля настроек. */
export async function auditPermissionChange(event: string, target: string, before: unknown, after: unknown, db: Db = pool): Promise<void> {
  await db.query(`INSERT INTO permission_audit(account_id,actor_id,event,target,before_value,after_value)
    VALUES($1,$2,$3,$4,$5,$6)`, [await accountId(), currentPermissionActor(), event, target,
    before === undefined ? null : JSON.stringify(before), after === undefined ? null : JSON.stringify(after)]);
}
