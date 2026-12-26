import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { addAssignee, checkRecordCreate, createRecord, getRecord, setStatus, updateRecord, type Viewer } from '../src/records.js';
import { canAccessProject } from '../src/dev/project-access.js';
import { workflowHome } from '../src/document-workflows/home.js';
import { assertAdmin } from '../src/workflows/model.js';
import { listNotifications, notificationDigest, notify } from '../src/notifications.js';
import { testActorId } from './task-fixture.js';

// Выполняется только в CI с изолированной avateam_test; локальную БД не поднимаем.
const SLOW = { timeout: 60000 };
const mark = `ROLEBOUNDARY${Date.now()}`;
let account = 0;
let roleId = 0;
let userId = 0;
let projectId = 0;
let invoiceId = 0;
let memberId = 0;
let typeId = 0;
let notificationRecordId = 0;
let hiddenTypeId = 0;
let hiddenRecordId = 0;
let linkedRecordId = 0;
let owner: Viewer;
let profiled: Viewer;

beforeAll(async () => {
  account = await accountId();
  owner = { userId: await testActorId(), role: 'owner', isStaff: true };
  roleId = Number((await pool.query("INSERT INTO permission_roles(account_id,key,name) VALUES($1,$2,$2) RETURNING id", [account, mark])).rows[0].id);
  userId = Number((await pool.query(`INSERT INTO users(account_id,login,name,role,permission_role_id)
    VALUES($1,$2,$2,'admin',$3) RETURNING id`, [account, mark, roleId])).rows[0].id);
  profiled = { userId, role: 'admin', isStaff: true };
  projectId = Number((await pool.query(`INSERT INTO records(account_id,object_type_id,title,author_id)
    SELECT $1,id,$2,$3 FROM object_types WHERE account_id=$1 AND key='project' RETURNING id`, [account, mark, owner.userId])).rows[0].id);
  invoiceId = Number((await pool.query(`INSERT INTO document_workflow_external_documents
    (account_id,provider,source_key,kind,external_id,number,issued_at,due_at,currency,amount,paid_amount,state,payload)
    VALUES($1,'onec',$2,'invoice',$2,$2,CURRENT_DATE,CURRENT_DATE+1,'RUB',1000,0,'posted',$3::jsonb) RETURNING id`,
  [account, mark, JSON.stringify({ counterpartyName: mark, counterpartyInn: '1234567890' })])).rows[0].id);
  typeId = Number((await pool.query("INSERT INTO object_types(account_id,key,name,base) VALUES($1,$2,$2,'task') RETURNING id", [account, mark.toLowerCase()])).rows[0].id);
  await pool.query(`INSERT INTO permission_role_rules(account_id,permission_role_id,object_type_id,can_view,row_scope)
    VALUES($1,$2,$3,true,'all')`, [account, roleId, typeId]);
  memberId = Number((await pool.query(`INSERT INTO users(account_id,login,name,role,permission_role_id)
    VALUES($1,$2,$2,'member',$3) RETURNING id`, [account, mark + '-member', roleId])).rows[0].id);
  notificationRecordId = Number((await pool.query(`INSERT INTO records(account_id,object_type_id,title,author_id)
    VALUES($1,$2,$3,$4) RETURNING id`, [account, typeId, mark + '-hidden', owner.userId])).rows[0].id);
  await pool.query(`INSERT INTO object_permissions(account_id,object_type_id,role,can_view,can_create,can_edit,can_delete,row_scope)
    VALUES($1,$2,'member',false,false,false,false,'all')`, [account, typeId]);
  await notify(account, memberId, 'comment', mark + '-hidden', notificationRecordId);
  await notify(account, memberId, 'system', mark + '-service');
  hiddenTypeId = Number((await pool.query("INSERT INTO object_types(account_id,key,name,base) VALUES($1,$2,$2,'task') RETURNING id", [account, mark.toLowerCase() + '-denied'])).rows[0].id);
  hiddenRecordId = Number((await pool.query(`INSERT INTO records(account_id,object_type_id,title,author_id)
    VALUES($1,$2,$3,$4) RETURNING id`, [account, hiddenTypeId, mark + '-secret-title', owner.userId])).rows[0].id);
  linkedRecordId = Number((await pool.query(`INSERT INTO records(account_id,object_type_id,title,author_id,counterparty_id,project_id,parent_id,contact_id)
    VALUES($1,$2,$3,$4,$5,$5,$5,$5) RETURNING id`, [account, typeId, mark + '-source', userId, hiddenRecordId])).rows[0].id);
});

afterAll(async () => {
  await pool.query('DELETE FROM document_workflow_external_documents WHERE id=$1', [invoiceId]);
  await pool.query('DELETE FROM notifications WHERE user_id=$1', [memberId]);
  await pool.query('DELETE FROM records WHERE id=$1', [linkedRecordId]);
  await pool.query('DELETE FROM records WHERE id=$1', [hiddenRecordId]);
  await pool.query('DELETE FROM object_types WHERE id=$1', [hiddenTypeId]);
  await pool.query('DELETE FROM records WHERE id=$1', [notificationRecordId]);
  await pool.query('DELETE FROM users WHERE id=$1', [memberId]);
  await pool.query('DELETE FROM object_types WHERE id=$1', [typeId]);
  await pool.query('DELETE FROM records WHERE id=$1', [projectId]);
  await pool.query('DELETE FROM users WHERE id=$1', [userId]);
  await pool.query('DELETE FROM permission_roles WHERE id=$1', [roleId]);
});

describe('именованная роль на альтернативных путях чтения', () => {
  it('прямые операции создания, правки, статуса и исполнителя учитывают ограничивающую роль', SLOW, async () => {
    await runWithAccount(account, async () => {
      const type = (await pool.query('SELECT key FROM object_types WHERE id=$1', [typeId])).rows[0].key;
      const before = (await pool.query('SELECT title,status_id FROM records WHERE id=$1', [linkedRecordId])).rows[0];
      await expect(checkRecordCreate({ objectTypeKey: type, title: mark }, userId)).rejects.toMatchObject({ status: 403 });
      await expect(createRecord({ objectTypeKey: type, title: mark }, userId)).rejects.toMatchObject({ status: 403 });
      await expect(updateRecord(linkedRecordId, { title: 'forbidden' }, userId)).rejects.toMatchObject({ status: 403 });
      await expect(setStatus(linkedRecordId, 'new', userId)).rejects.toMatchObject({ status: 403 });
      await expect(addAssignee(linkedRecordId, owner.userId, 'assignee', userId)).rejects.toMatchObject({ status: 403 });
      expect((await pool.query('SELECT title,status_id FROM records WHERE id=$1', [linkedRecordId])).rows[0]).toEqual(before);
    });
  });

  it('закрывает прямой доступ к проекту и конструктору без HTTP-контекста прав', SLOW, async () => {
    await runWithAccount(account, async () => {
      expect(await canAccessProject(projectId, profiled)).toBe(false);
      await expect(assertAdmin(profiled)).rejects.toMatchObject({ status: 403 });
      expect(await canAccessProject(projectId, owner)).toBe(true);
    });
  });

  it('не возвращает непривязанный счёт ограниченному администратору, сохраняя его владельцу', SLOW, async () => {
    await runWithAccount(account, async () => {
      expect((await workflowHome(profiled, 'all')).invoices.some(invoice => invoice.id === invoiceId)).toBe(false);
      expect((await workflowHome(owner, 'all')).invoices.some(invoice => invoice.id === invoiceId)).toBe(true);
    });
  });

  it('уведомления пересекают базовый запрет и own с разрешающей именованной ролью, сохраняя служебные сообщения', SLOW, async () => {
    await runWithAccount(account, async () => {
      const before = await listNotifications(memberId);
      expect(before.items.map(item => item.text)).toEqual([mark + '-service']);
      expect(before.unread).toBe(1);
      expect((await notificationDigest(memberId)).total).toBe(1);
      await pool.query("UPDATE object_permissions SET can_view=true,row_scope='own' WHERE object_type_id=$1 AND role='member'", [typeId]);
      expect((await listNotifications(memberId)).items.map(item => item.text)).toEqual([mark + '-service']);
      await pool.query('UPDATE records SET author_id=$2 WHERE id=$1', [notificationRecordId, memberId]);
      expect((await listNotifications(memberId)).items.map(item => item.text)).toContain(mark + '-hidden');
      expect((await notificationDigest(memberId)).total).toBe(2);
    });
  });

  it('базовый запрет просмотра администратора сильнее разрешения дополнительной роли, владелец сохраняет доступ', SLOW, async () => {
    await runWithAccount(account, async () => {
      await pool.query(`INSERT INTO object_permissions(account_id,object_type_id,role,can_view,can_create,can_edit,can_delete,row_scope)
        VALUES($1,$2,'admin',false,false,false,false,'all')`, [account, typeId]);
      try {
        expect(await getRecord(notificationRecordId, profiled)).toBeNull();
        expect((await getRecord(notificationRecordId, owner))?.id).toBe(notificationRecordId);
      } finally { await pool.query("DELETE FROM object_permissions WHERE object_type_id=$1 AND role='admin'", [typeId]); }
    });
  });

  it('маскирует все подписи запрещённых связанных записей, сохраняя ID для обратного сохранения карточки', SLOW, async () => {
    await runWithAccount(account, async () => {
      expect(await getRecord(hiddenRecordId, profiled)).toBeNull();
      expect(await getRecord(linkedRecordId, profiled)).toMatchObject({
        counterpartyId: hiddenRecordId, projectId: hiddenRecordId, parentId: hiddenRecordId, contactId: hiddenRecordId,
        counterpartyName: null, projectName: null, parentTitle: null, contactName: null,
      });
      expect(await getRecord(linkedRecordId, owner)).toMatchObject({
        counterpartyName: mark + '-secret-title', projectName: mark + '-secret-title', parentTitle: mark + '-secret-title', contactName: mark + '-secret-title',
      });
    });
  });
});
