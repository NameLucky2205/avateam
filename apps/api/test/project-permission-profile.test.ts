import { afterAll, beforeAll, expect, it } from 'vitest';
import { bypassQuery, pool, runWithAccount } from '../src/db.js';
import { canAccessProject } from '../src/dev/project-access.js';
import type { Viewer } from '../src/records.js';

const SLOW = { timeout: 60000 };
const marker = `PROJECT-PROFILE-${Date.now()}`;
let account = 0;
let project = 0;
let typeId = 0;
let roleId = 0;
let ownerId = 0;
let adminId = 0;
let admin: Viewer;
let owner: Viewer;

beforeAll(async () => {
  account = Number((await bypassQuery('INSERT INTO accounts(name) VALUES($1) RETURNING id', [marker])).rows[0].id);
  await runWithAccount(account, async () => {
    roleId = Number((await pool.query("INSERT INTO permission_roles(account_id,key,name) VALUES($1,$2,$2) RETURNING id", [account, marker])).rows[0].id);
    ownerId = Number((await pool.query("INSERT INTO users(account_id,login,name,role) VALUES($1,$2,$2,'owner') RETURNING id", [account, marker + '-owner'])).rows[0].id);
    adminId = Number((await pool.query("INSERT INTO users(account_id,login,name,role,permission_role_id) VALUES($1,$2,$2,'admin',$3) RETURNING id", [account, marker + '-admin', roleId])).rows[0].id);
    owner = { userId: ownerId, role: 'owner', isStaff: true };
    admin = { userId: adminId, role: 'admin', isStaff: true };
    typeId = Number((await pool.query("INSERT INTO object_types(account_id,key,name,base) VALUES($1,'project',$2,'task') RETURNING id", [account, marker])).rows[0].id);
    project = Number((await pool.query('INSERT INTO records(account_id,object_type_id,title,author_id) VALUES($1,$2,$3,$4) RETURNING id', [account, typeId, marker, ownerId])).rows[0].id);
    await pool.query("INSERT INTO permission_role_rules(account_id,permission_role_id,object_type_id,can_view,row_scope) VALUES($1,$2,$3,true,'all')", [account, roleId, typeId]);
    await pool.query("INSERT INTO object_permissions(account_id,object_type_id,role,can_view,can_create,can_edit,can_delete,row_scope) VALUES($1,$2,'admin',false,false,false,false,'all')", [account, typeId]);
  });
}, SLOW.timeout);

afterAll(async () => {
  if (!account) return;
  await runWithAccount(account, async () => {
    if (project) await pool.query('DELETE FROM records WHERE account_id=$1 AND id=$2', [account, project]);
    // Сначала удаляем точные fixture-users: account и role не каскадируют эти FK.
    const userIds = [ownerId, adminId].filter(id => id > 0);
    if (userIds.length) await pool.query('DELETE FROM users WHERE account_id=$1 AND id=ANY($2::bigint[])', [account, userIds]);
    if (typeId) await pool.query('DELETE FROM object_types WHERE account_id=$1 AND id=$2', [account, typeId]);
    if (roleId) await pool.query('DELETE FROM permission_roles WHERE account_id=$1 AND id=$2', [account, roleId]);
  });
  await bypassQuery('DELETE FROM accounts WHERE id=$1', [account]);
}, SLOW.timeout);

it('прямой доступ проекта пересекает профиль с базовым can_view администратора в отдельном tenant', SLOW, async () => {
  await runWithAccount(account, async () => {
    expect(await canAccessProject(project, admin)).toBe(false);
    expect(await canAccessProject(project, owner)).toBe(true);
    await pool.query("UPDATE object_permissions SET can_view=true WHERE account_id=$1 AND object_type_id=$2 AND role='admin'", [account, typeId]);
    expect(await canAccessProject(project, admin)).toBe(true);
  });
});
