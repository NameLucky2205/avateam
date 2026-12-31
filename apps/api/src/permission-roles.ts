import { randomUUID } from 'node:crypto';
import express, { type RequestHandler } from 'express';
import { z } from 'zod';
import { boundedArray } from './security/bounded-array.js';
import { pool, tx } from './db.js';
import { accountId } from './metamodel.js';
import { auditPermissionChange, hasPermissionRole } from './permission-context.js';
import { t } from '@avateam/shared';

const ruleSchema = z.object({ objectTypeId: z.number().int().positive(), canView: z.boolean(), canCreate: z.boolean(),
  canEdit: z.boolean(), canDelete: z.boolean(), rowScope: z.enum(['all','own','team']),
  roleId: z.number().int().positive().optional() }).strict().transform(({ roleId: _roleId, ...rule }) => rule);
const createSchema = z.object({ name: z.string().trim().min(1).max(100), kind: z.enum(['custom','agent']).default('custom') }).strict();
const updateSchema = z.object({ name: z.string().trim().min(1).max(100), active: z.boolean(), rules: boundedArray(ruleSchema, 1000) }).strict();
const idSchema = z.coerce.number().int().positive();
const assignmentSchema = z.object({ roleId: z.number().int().positive().nullable() }).strict();
const wrap = (handler: RequestHandler): RequestHandler => (req, res, next) => { Promise.resolve(handler(req, res, next)).catch(next); };

/** Ограниченный администратор не может снять собственное ограничение. */
export const requirePermissionAdministration: RequestHandler = (req, res, next) => {
  if (!req.auth) { res.status(401).json({ error: t('Требуется вход') }); return; }
  if (req.auth.role !== 'owner' && (req.auth.role !== 'admin' || hasPermissionRole())) {
    res.status(403).json({ error: t('Настраивать роли может владелец или администратор без дополнительного ограничения') }); return;
  }
  next();
};

export const permissionRolesRouter: express.Router = express.Router();
permissionRolesRouter.use(['/permission-roles', '/permission-role-users', '/permission-audit'], requirePermissionAdministration);

permissionRolesRouter.get('/permission-roles', wrap(async (_req, res) => {
  const acc = await accountId();
  await pool.query(`INSERT INTO permission_roles(account_id,key,name,kind) VALUES($1,'ai-agent','ИИ-агент','agent') ON CONFLICT(account_id,key) DO NOTHING`, [acc]);
  const roles = (await pool.query(`SELECT id,name,kind,active FROM permission_roles WHERE account_id=$1 ORDER BY name,id`, [acc])).rows;
  const rules = (await pool.query(`SELECT permission_role_id AS "roleId",object_type_id AS "objectTypeId",can_view AS "canView",
    can_create AS "canCreate",can_edit AS "canEdit",can_delete AS "canDelete",row_scope AS "rowScope"
    FROM permission_role_rules WHERE account_id=$1`, [acc])).rows;
  res.json(roles.map((role) => ({
    ...role,
    rules: rules.filter((rule) => rule.roleId === role.id).map(({ roleId: _roleId, ...rule }) => rule),
  })));
}));

permissionRolesRouter.post('/permission-roles', wrap(async (req, res) => {
  const input = createSchema.parse(req.body);
  const acc = await accountId();
  const role = await tx(async (client) => {
    const created = (await client.query(`INSERT INTO permission_roles(account_id,key,name,kind) VALUES($1,$2,$3,$4) RETURNING id,name,kind,active`,
      [acc, randomUUID(), input.name, input.kind])).rows[0];
    await auditPermissionChange('role_create', 'permission-role:' + created.id, null, created, client);
    return created;
  });
  res.status(201).json({ ...role, rules: [] });
}));

permissionRolesRouter.put('/permission-roles/:id', wrap(async (req, res) => {
  const id = idSchema.parse(req.params.id);
  const input = updateSchema.parse(req.body);
  const acc = await accountId();
  if (new Set(input.rules.map((rule) => rule.objectTypeId)).size !== input.rules.length) throw Object.assign(new Error('Тип объекта повторяется в матрице'), { status: 400 });
  await tx(async (client) => {
    const before = (await client.query('SELECT id,name,kind,active FROM permission_roles WHERE account_id=$1 AND id=$2 FOR UPDATE', [acc, id])).rows[0];
    if (!before) throw Object.assign(new Error('Роль не найдена'), { status: 404 });
    const known = (await client.query<{ id: number }>('SELECT id FROM object_types WHERE account_id=$1 AND id=ANY($2::bigint[])',
      [acc, input.rules.map((rule) => rule.objectTypeId)])).rows;
    if (known.length !== input.rules.length) throw Object.assign(new Error('В матрице есть неизвестный тип объекта'), { status: 400 });
    const oldRules = (await client.query('SELECT * FROM permission_role_rules WHERE account_id=$1 AND permission_role_id=$2', [acc, id])).rows;
    await client.query('UPDATE permission_roles SET name=$3,active=$4 WHERE account_id=$1 AND id=$2', [acc, id, input.name, input.active]);
    await client.query('DELETE FROM permission_role_rules WHERE account_id=$1 AND permission_role_id=$2', [acc, id]);
    for (const rule of input.rules) {
      await client.query(`INSERT INTO permission_role_rules(account_id,permission_role_id,object_type_id,can_view,can_create,can_edit,can_delete,row_scope)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [acc, id, rule.objectTypeId, rule.canView, rule.canView && rule.canCreate,
        rule.canView && rule.canEdit, rule.canView && rule.canDelete, rule.rowScope]);
    }
    await auditPermissionChange('role_update', 'permission-role:' + id, { ...before, rules: oldRules }, input, client);
  });
  res.json({ ok: true });
}));

permissionRolesRouter.get('/permission-role-users', wrap(async (_req, res) => {
  res.json((await pool.query(`SELECT id,name,login,role,kind,permission_role_id AS "permissionRoleId"
    FROM users WHERE account_id=$1 ORDER BY name,id`, [await accountId()])).rows);
}));
permissionRolesRouter.put('/permission-role-users/:id', wrap(async (req, res) => {
  const id = idSchema.parse(req.params.id);
  const { roleId } = assignmentSchema.parse(req.body);
  const acc = await accountId();
  await tx(async (client) => {
    const user = (await client.query<{ role: string; kind: string; permissionRoleId: number | null }>(
      'SELECT role,kind,permission_role_id AS "permissionRoleId" FROM users WHERE account_id=$1 AND id=$2 FOR UPDATE', [acc, id])).rows[0];
    if (!user) throw Object.assign(new Error('Пользователь не найден'), { status: 404 });
    if (user.role === 'owner') throw Object.assign(new Error('Владелец сохраняет полный доступ; дополнительная роль ему не назначается'), { status: 400 });
    if (roleId !== null) {
      const role = (await client.query<{ kind: string }>('SELECT kind FROM permission_roles WHERE account_id=$1 AND id=$2 AND active', [acc, roleId])).rows[0];
      if (!role) throw Object.assign(new Error('Активная роль не найдена'), { status: 400 });
      if (role.kind === 'agent' && user.kind !== 'agent') throw Object.assign(new Error('Роль ИИ-агента назначается учётной записи вида «агент»'), { status: 400 });
    }
    await client.query('UPDATE users SET permission_role_id=$3 WHERE account_id=$1 AND id=$2', [acc, id, roleId]);
    await auditPermissionChange('role_assignment', 'user:' + id, { roleId: user.permissionRoleId }, { roleId }, client);
  });
  res.json({ ok: true });
}));

permissionRolesRouter.get('/permission-audit', wrap(async (req, res) => {
  const limit = z.coerce.number().int().min(1).max(200).default(50).parse(req.query.limit);
  res.json((await pool.query(`SELECT a.id,a.event,a.target,a.before_value AS "before",a.after_value AS "after",
    a.created_at AS "createdAt",u.name AS "actorName" FROM permission_audit a LEFT JOIN users u ON u.id=a.actor_id AND u.account_id=a.account_id
    WHERE a.account_id=$1 ORDER BY a.created_at DESC,a.id DESC LIMIT $2`, [await accountId(), limit])).rows);
}));
