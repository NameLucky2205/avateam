import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createRecord, updateRecord, type Viewer } from '../src/records.js';
import { caseDetail, patchCase } from '../src/document-workflows/model.js';
import { workflowHome as workflowHomeInAccount } from '../src/document-workflows/home.js';
import { advanceCollection as advanceInAccount, collectionCase as collectionInAccount } from '../src/crm/collections.js';
import { testActorId } from './task-fixture.js';
import { withTestAccount } from './account-context.js';

const workflowHome = withTestAccount(workflowHomeInAccount);
const advanceCollection = withTestAccount(advanceInAccount);
const collectionCase = withTestAccount(collectionInAccount);

/**
 * Срок оплаты счёта на живой базе (задача #60690, миграция 0144).
 *
 * Клиент с двумя договорами ERP: «Д10» с полем «Срок оплаты счёта» = 10 рабочих
 * дней и «Д0» без значения в поле. Счета 1С без «Оплата до» выставлены в
 * понедельник 02.06.2025 и не оплачены — значит, просрочены при любой дате прогона:
 *   k10 — по договору Д10 → 02.06 + 10 раб. дн. (12–13.06 — праздник и перенос) = 18.06.2025;
 *   k5  — по договору Д0 → по умолчанию + 5 раб. дн. = 09.06.2025;
 *   kx  — по договору Д10, но с явным «Оплата до» 2099-12-31 из 1С → он главный;
 *   kc  — счёт клиента без договора в ERP → по умолчанию 09.06.2025.
 */
const MARK = `INVDUE${Date.now()}`;
const SOURCE = `test-${MARK}`;
const SLOW = { timeout: 60000 };
const ISSUED = '2025-06-02';

let owner: Viewer;
let actor = 0;
let party = 0;
let contract10 = 0;
let contract0 = 0;

async function insertInvoice(key: string, record: number | null, due: string | null): Promise<void> {
  await pool.query(`INSERT INTO document_workflow_external_documents
      (account_id,provider,source_key,kind,external_id,external_contract_id,record_id,counterparty_id,number,issued_at,due_at,currency,amount,paid_amount,state,payload)
    VALUES ($1,'onec',$2,'invoice',$3,$4,$5,$6,$7,$8,$9,'RUB',1000,0,'posted','{}')`,
  [await accountId(), SOURCE, `${MARK}-${key}`, `${MARK}-c-${record ?? 'none'}`, record, party, key, ISSUED, due]);
}

beforeAll(async () => {
  actor = await testActorId();
  owner = { userId: actor, role: 'owner', isStaff: true };
  party = (await createRecord({ objectTypeKey: 'counterparty', title: `${MARK} ООО Юг`, data: {}, assigneeIds: [] }, actor)).id;
  contract10 = (await createRecord({ objectTypeKey: 'contract', title: `${MARK} Д10`, counterpartyId: party,
    data: { number: `${MARK}-10`, payment_days: 10 }, assigneeIds: [actor] }, actor)).id;
  contract0 = (await createRecord({ objectTypeKey: 'contract', title: `${MARK} Д0`, counterpartyId: party,
    data: { number: `${MARK}-0` }, assigneeIds: [actor] }, actor)).id;
  await insertInvoice('k10', contract10, null);
  await insertInvoice('k5', contract0, null);
  await insertInvoice('kx', contract10, '2099-12-31');
  await insertInvoice('kc', null, null);
});

it('правка примечания сохраняет календарные даты в форме и базе', SLOW, async () => {
  let detail = await patchCase(contract0, owner, { revision: 0, plannedDueAt: '2026-01-10', actualCompletedAt: '2026-01-11' });
  for (const notes of ['первое', 'второе', 'третье']) {
    detail = await patchCase(contract0, owner, { revision: detail.workflow.revision, notes });
    expect(detail.workflow).toMatchObject({ notes, plannedDueAt: '2026-01-10', actualCompletedAt: '2026-01-11' });
  }
  expect((await pool.query('SELECT planned_due_at::text AS plan, actual_completed_at::text AS fact FROM document_workflow_cases WHERE record_id=$1',
    [contract0])).rows[0]).toEqual({ plan: '2026-01-10', fact: '2026-01-11' });
});

afterAll(async () => {
  try {
    await pool.query('DELETE FROM records WHERE parent_id=$1', [contract10]);
    await pool.query('DELETE FROM document_workflow_external_documents WHERE source_key=$1', [SOURCE]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [[contract10, contract0]]);
    await pool.query('DELETE FROM records WHERE id=$1', [party]);
  } catch {
    /* ignore cleanup failure */
  }
});

it('списание и отмена возвращают исходную задачу без повтора и без нового требования оплаты', SLOW, async () => {
  const view = await collectionCase(contract10, owner);
  const id = view.invoices.find(invoice => invoice.number === 'k10')!.id;
  const reminder = await advanceCollection(contract10, id, owner, { revision: 0, action: 'reminder', assigneeId: actor, dueAt: '2031-01-03' });
  const taskId = reminder.invoices.find(invoice => invoice.id === id)!.collection.taskId;
  expect(taskId).toBeTruthy();
  expect(reminder.letter?.subject).toContain('k10');
  const writtenOff = await advanceCollection(contract10, id, owner, { revision: 1, action: 'writeoff', reason: 'Проверка' });
  expect(writtenOff.letter).toBeNull();
  expect(writtenOff.invoices.find(invoice => invoice.id === id)).toMatchObject({ remaining: 0, canCollect: false, collection: { stage: 'written_off', taskId: null } });
  const undo = { revision: 2, action: 'restore' as const, reason: 'Отмена' };
  const restored = await advanceCollection(contract10, id, owner, undo);
  expect(restored.letter).toBeNull();
  expect(restored.invoices.find(invoice => invoice.id === id)).toMatchObject({ remaining: 1000, canCollect: true, collection: { stage: 'reminder', taskId } });
  await expect(advanceCollection(contract10, id, owner, undo)).rejects.toMatchObject({ status: 409 });
  expect((await pool.query('SELECT id FROM records WHERE parent_id=$1', [contract10])).rows).toEqual([{ id: taskId }]);
});

it('в день оплаты взыскание и напоминание ещё недоступны', SLOW, async () => {
  const today = (await collectionCase(contract10, owner)).today;
  await insertInvoice('today', contract10, today);
  const invoice = (await collectionCase(contract10, owner)).invoices.find(inv => inv.number === 'today')!;
  expect(invoice).toMatchObject({ dueAt: today, age: 0, canCollect: false });
  await expect(advanceCollection(contract10, invoice.id, owner, { action: 'reminder', revision: 0, assigneeId: actor, dueAt: today })).rejects.toMatchObject({ status: 400 });
});

describe('срок оплаты счёта: окно договора', () => {
  it('без «Оплата до» срок — дата счёта + рабочие дни договора, явный из 1С главный', SLOW, async () => {
    const detail = await caseDetail(contract10, owner);
    const byNumber = new Map(detail.invoices.map(inv => [inv.number, inv]));
    expect(byNumber.get('k10')).toMatchObject({ match: 'contract', dueAt: '2025-06-18', dueSource: 'contract', dueDays: 10 });
    expect(byNumber.get('kx')).toMatchObject({ match: 'contract', dueAt: '2099-12-31', dueSource: 'onec', dueDays: null });
    // Счёт клиента без договора ERP — по умолчанию, 5 рабочих дней.
    expect(byNumber.get('kc')).toMatchObject({ match: 'client', dueAt: '2025-06-09', dueSource: 'default', dueDays: 5 });
  });

  it('договор без значения в поле — по умолчанию 5 рабочих дней', SLOW, async () => {
    const detail = await caseDetail(contract0, owner);
    expect(detail.invoices.find(inv => inv.number === 'k5')).toMatchObject({ dueAt: '2025-06-09', dueSource: 'default', dueDays: 5 });
  });

  it('правка поля в карточке договора сразу меняет срок его счетов', SLOW, async () => {
    await updateRecord(contract0, { data: { payment_days: 3 } }, actor);
    const detail = await caseDetail(contract0, owner);
    expect(detail.invoices.find(inv => inv.number === 'k5')).toMatchObject({ dueAt: '2025-06-05', dueSource: 'contract', dueDays: 3 });
    await updateRecord(contract0, { data: { payment_days: null } }, actor);
  });

  it('дробь и отрицательное число в поле отвергаются сервером', SLOW, async () => {
    await expect(updateRecord(contract10, { data: { payment_days: 2.5 } }, actor)).rejects.toMatchObject({ status: 400 });
    await expect(updateRecord(contract10, { data: { payment_days: -1 } }, actor)).rejects.toMatchObject({ status: 400 });
  });
});

describe('срок оплаты счёта: просрочка во входном экране', () => {
  it('неоплаченные счета без «Оплата до» получают срок и становятся просроченными', SLOW, async () => {
    const today = new Date().toISOString().slice(0, 10);
    const home = await workflowHome(owner, 'all');
    const mine = home.invoices.filter(inv => ['k10', 'k5', 'kx', 'kc'].includes(inv.number) && (inv.partyId === party || inv.caseId != null));
    const byNumber = new Map(mine.map(inv => [inv.number, inv]));
    expect(byNumber.get('k10')).toMatchObject({ dueAt: '2025-06-18', dueSource: 'contract', dueDays: 10, paid: 0 });
    expect(byNumber.get('k5')).toMatchObject({ dueAt: '2025-06-09', dueSource: 'default' });
    expect(byNumber.get('kx')).toMatchObject({ dueAt: '2099-12-31', dueSource: 'onec' });
    // Просрочка на экране — dueAt раньше сегодняшнего при неоплаченном остатке.
    const overdue = mine.filter(inv => inv.dueAt != null && inv.dueAt < today && (inv.paid ?? 0) < (inv.amount ?? 0)).map(inv => inv.number).sort();
    expect(overdue).toEqual(expect.arrayContaining(['k10', 'k5']));
    expect(overdue).not.toContain('kx');
  });
});
