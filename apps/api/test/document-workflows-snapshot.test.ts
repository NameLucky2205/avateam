import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bypassQuery, runWithAccount } from '../src/db.js';
import { workflowHome, workflowHomeSnapshot } from '../src/document-workflows/home.js';
import { queryWorkflowHome } from '../src/document-workflows/home-query.js';
import { workflowHomeQuerySchema } from '@avateam/shared';

const SLOW = { timeout: 60_000 };
const marker = `workflow-page-${randomUUID()}`;
let tenantId = 0;
let ownerId = 0;
let statusSetId = 0;
let statusId = 0;
let typeId = 0;
let caseIds: number[] = [];
const owner = () => ({ userId: ownerId, role: 'owner' as const, isStaff: true });
const full = () => runWithAccount(tenantId, () => workflowHomeSnapshot(owner(), 'all'));
const legacy = () => runWithAccount(tenantId, () => workflowHome(owner(), 'all'));

beforeAll(async () => {
  tenantId = Number((await bypassQuery('INSERT INTO accounts(name) VALUES ($1) RETURNING id', [marker])).rows[0]!.id);
  ownerId = Number((await bypassQuery(
    `INSERT INTO users(account_id,login,name,role,kind) VALUES ($1,$2,'Pagination owner','owner','staff') RETURNING id`,
    [tenantId, marker],
  )).rows[0]!.id);
  statusSetId = Number((await bypassQuery('INSERT INTO status_sets(account_id,name) VALUES ($1,$2) RETURNING id', [tenantId, marker])).rows[0]!.id);
  statusId = Number((await bypassQuery(
    `INSERT INTO statuses(status_set_id,key,name,active) VALUES ($1,'active','Active',true) RETURNING id`, [statusSetId],
  )).rows[0]!.id);
  typeId = Number((await bypassQuery(
    `INSERT INTO object_types(account_id,key,name,base,status_set_id) VALUES ($1,'contract','Contract','task',$2) RETURNING id`,
    [tenantId, statusSetId],
  )).rows[0]!.id);
  caseIds = (await bypassQuery(
    `INSERT INTO records(account_id,object_type_id,title,status_id,author_id,created_at,updated_at)
     SELECT $1,$2,$3::text||n::text,$4,$5,'2030-01-01'::timestamptz,'2030-01-01'::timestamptz
       FROM generate_series(1,2501) n RETURNING id`, [tenantId, typeId, marker, statusId, ownerId],
  )).rows.map(row => Number(row.id)).sort((a, b) => a - b);
}, 60_000);

afterAll(async () => {
  if (!tenantId) return;
  await bypassQuery('DELETE FROM document_workflow_external_documents WHERE account_id=$1', [tenantId]);
  await bypassQuery('DELETE FROM records WHERE account_id=$1', [tenantId]);
  await bypassQuery('DELETE FROM object_types WHERE account_id=$1', [tenantId]);
  if (statusSetId) await bypassQuery('DELETE FROM status_sets WHERE id=$1', [statusSetId]);
  await bypassQuery('DELETE FROM users WHERE account_id=$1', [tenantId]);
  await bypassQuery('DELETE FROM accounts WHERE id=$1', [tenantId]);
}, 60_000);

describe('complete workflow projection (PostgreSQL)', () => {
  it('keeps all 2501 cases while the legacy endpoint remains capped at 2500', async () => {
    const limited = await legacy();
    const snapshot = await full();
    expect(limited.cases).toHaveLength(2500);
    expect(limited.cases.some(item => item.id === caseIds[0])).toBe(false);
    expect(limited.truncated.contract).toBe(1);
    expect(snapshot.cases).toHaveLength(2501);
    expect(snapshot.cases.some(item => item.id === caseIds[0])).toBe(true);
    expect(snapshot.stages.contract[0]?.count).toBe(2501);
    expect(snapshot).not.toHaveProperty('truncated');
    const page = await runWithAccount(tenantId, () => queryWorkflowHome(owner(), workflowHomeQuerySchema.parse({
      scope: 'all', today: '2030-01-01', limit: 1,
    })));
    expect(page.rows).toHaveLength(1);
    expect(page.total).toBe(2501);
    expect(page.stages.contract[0]?.count).toBe(2501);
  }, SLOW.timeout);

  it('keeps all 4001 eligible invoices and computes the case amount before display limits', async () => {
    const newestCase = caseIds.at(-1)!;
    await bypassQuery(
      `INSERT INTO document_workflow_external_documents
        (account_id,provider,source_key,kind,external_id,record_id,number,issued_at,due_at,currency,amount,paid_amount,state)
       SELECT $1,'onec',$2,'invoice','bulk-'||n,$3,'Invoice '||n,CURRENT_DATE,CURRENT_DATE+30,'RUB',1,0,'posted'
         FROM generate_series(1,4001) n`, [tenantId, marker, newestCase],
    );
    const limited = await legacy();
    const snapshot = await full();
    expect(limited.invoices).toHaveLength(4000);
    expect(snapshot.invoices).toHaveLength(4001);
    expect(new Set(snapshot.invoices.map(item => item.id)).size).toBe(4001);
    expect(snapshot.cases.find(item => item.id === newestCase)).toMatchObject({ invoiced: 4001, paid: 0, debt: 4001, invoiceCount: 4001 });
    expect(limited.cases.find(item => item.id === newestCase)).toMatchObject({ invoiced: 4001, paid: 0, debt: 4001, invoiceCount: 4001 });
    const page = await runWithAccount(tenantId, () => queryWorkflowHome(owner(), workflowHomeQuerySchema.parse({
      scope: 'all', tab: 'invoices', today: new Date().toISOString().slice(0, 10), limit: 1,
    })));
    expect(page.rows).toHaveLength(1);
    expect(page.total).toBe(4001);
    expect(page.footTotals.debt).toBe(4001);
  }, SLOW.timeout);

  it('preserves full contract allocation, writeoffs, unissued exclusion and closed-owner flags', async () => {
    const newestCase = caseIds.at(-1)!;
    const rows = (await bypassQuery(
      `INSERT INTO document_workflow_external_documents
        (account_id,provider,source_key,kind,external_id,external_contract_id,record_id,number,issued_at,due_at,currency,amount,paid_amount,state)
       VALUES
        ($1,'onec',$2,'invoice','money-a','money-contract',$3,'Money A',CURRENT_DATE,'2020-01-01','RUB',100,0,'posted'),
        ($1,'onec',$2,'invoice','money-b','money-contract',$3,'Money B',CURRENT_DATE,'2020-01-02','RUB',100,0,'posted'),
        ($1,'onec',$2,'invoice','money-draft','money-contract',$3,'Draft',CURRENT_DATE,'2019-01-01','RUB',50,0,'draft'),
        ($1,'onec',$2,'payment','money-paid','money-contract',$3,'Payment',CURRENT_DATE,NULL,'RUB',150,NULL,'posted')
       RETURNING id,external_id`, [tenantId, marker, newestCase],
    )).rows;
    const second = Number(rows.find(row => row.external_id === 'money-b')!.id);
    await bypassQuery(
      `INSERT INTO crm_collections(account_id,invoice_id,record_id,stage,writeoff_amount) VALUES ($1,$2,$3,'written_off',20)`,
      [tenantId, second, newestCase],
    );
    await bypassQuery('UPDATE statuses SET active=false WHERE id=$1', [statusId]);
    const snapshot = await full();
    expect(snapshot.invoices.find(item => item.number === 'Money A')).toMatchObject({ paid: 100, ownerClosed: true });
    expect(snapshot.invoices.find(item => item.number === 'Money B')).toMatchObject({ paid: 50, writtenOffAmount: 20, ownerClosed: true });
    expect(snapshot.invoices.some(item => item.number === 'Draft')).toBe(false);
    expect(snapshot.cases.find(item => item.id === newestCase)).toMatchObject({ invoiced: 4201, debt: 4031, paid: 150, invoiceCount: 4003 });
  }, SLOW.timeout);

  it('still restricts mine to assigned cases and rejects all for a member', async () => {
    const member = { userId: ownerId, role: 'member' as const, isStaff: true };
    await expect(runWithAccount(tenantId, () => workflowHomeSnapshot(member, 'all'))).rejects.toMatchObject({ status: 403 });
    const mine = await runWithAccount(tenantId, () => workflowHomeSnapshot(owner(), 'mine'));
    expect(mine.cases).toEqual([]);
    expect(mine.invoices).toEqual([]);
  }, SLOW.timeout);
});
