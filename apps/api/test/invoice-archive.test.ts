import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createRecord, type Viewer } from '../src/records.js';
import { caseDetail } from '../src/document-workflows/model.js';
import { workflowHome as workflowHomeInAccount } from '../src/document-workflows/home.js';
import { archiveUnpaidInvoices as archiveInAccount, archivedOnecInvoiceRefs } from '../src/document-workflows/invoice-archive.js';
import { testActorId } from './task-fixture.js';
import { withTestAccount } from './account-context.js';

const workflowHome = withTestAccount(workflowHomeInAccount);
const archiveUnpaidInvoices = withTestAccount(archiveInAccount);

/**
 * Архив неоплаченных счетов на живой базе. Счета сделки выставлены в 2000 году,
 * а отсечка — 01.01.2001: так архивация не заденет счета других тестов,
 * идущих в ту же базу параллельно.
 *   old — 2000 год, не оплачен: в архив;
 *   part — 2000 год, оплачен на 40 из 100: в архив;
 *   paid — 2000 год, оплачен целиком: остаётся (история, не долг);
 *   fresh — 2001 год, не оплачен: остаётся.
 */
const MARK = `INVARCH${Date.now()}`;
const SOURCE = `test-${MARK}`;
const BEFORE = '2001-01-01';
const SLOW = { timeout: 60000 };

let owner: Viewer;
let party = 0;
let deal = 0;

const DOCS = [
  { key: 'old', issued: '2000-03-01', amount: 100, paid: 0 },
  { key: 'part', issued: '2000-05-01', amount: 100, paid: 40 },
  { key: 'paid', issued: '2000-06-01', amount: 100, paid: 100 },
  { key: 'fresh', issued: '2001-02-01', amount: 100, paid: 0 },
];

beforeAll(async () => {
  const actor = await testActorId();
  owner = { userId: actor, role: 'owner', isStaff: true };
  party = (await createRecord({ objectTypeKey: 'counterparty', title: `${MARK} ООО Юг`, data: {}, assigneeIds: [] }, actor)).id;
  deal = (await createRecord({ objectTypeKey: 'deal', title: `${MARK} сделка`, counterpartyId: party,
    data: { next_action: 'Проверить документы' }, assigneeIds: [actor] }, actor)).id;
  for (const doc of DOCS) {
    await pool.query(`INSERT INTO document_workflow_external_documents
        (account_id,provider,source_key,kind,external_id,external_contract_id,record_id,counterparty_id,number,issued_at,due_at,currency,amount,paid_amount,state)
      VALUES ($1,'onec',$2,'invoice',$3,'c1',$4,$5,$6,$7::date,$7::date + 5,'RUB',$8,$9,'posted')`,
    [await accountId(), SOURCE, `${MARK}-${doc.key}`, deal, party, doc.key, doc.issued, doc.amount, doc.paid]);
  }
});

afterAll(async () => {
  try {
    await pool.query('DELETE FROM document_workflow_external_documents WHERE source_key=$1', [SOURCE]);
    await pool.query('DELETE FROM records WHERE id=$1', [deal]);
    await pool.query('DELETE FROM records WHERE id=$1', [party]);
  } catch {
    /* ignore cleanup failure */
  }
});

const numbersOf = (list: Array<{ number: string }>) => list.map(item => item.number).filter(n => DOCS.some(d => d.key === n)).sort();

describe('архив неоплаченных счетов на живой базе', () => {
  it('предпросмотр считает, но ничего не помечает', SLOW, async () => {
    const preview = await archiveUnpaidInvoices(owner, BEFORE, false, 'тест');
    expect(preview).toMatchObject({ applied: false, archived: 0 });
    expect(preview.count).toBeGreaterThanOrEqual(2);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM document_workflow_external_documents WHERE source_key=$1 AND archived_at IS NOT NULL', [SOURCE]);
    expect(rows[0].n).toBe(0);
  });

  it('помечает неоплаченные и частично оплаченные до даты, оплаченный и свежий не трогает', SLOW, async () => {
    const result = await archiveUnpaidInvoices(owner, BEFORE, true, 'тест: не оплачен до 2001');
    expect(result.applied).toBe(true);
    const { rows } = await pool.query(`SELECT number,archived_by,archive_reason FROM document_workflow_external_documents
      WHERE source_key=$1 AND archived_at IS NOT NULL ORDER BY number`, [SOURCE]);
    expect(rows.map(r => r.number)).toEqual(['old', 'part']);
    expect(rows[0]).toMatchObject({ archived_by: owner.userId, archive_reason: 'тест: не оплачен до 2001' });
  });

  it('архивных нет во входном экране и в долге сделки', SLOW, async () => {
    const home = await workflowHome(owner, 'all');
    expect(numbersOf(home.invoices)).toEqual(['fresh']);
    expect(home.cases.find(item => item.id === deal)).toMatchObject({ invoiced: 200, debt: 100, invoiceCount: 2 });
  });

  it('архивных нет в окне сделки', SLOW, async () => {
    const detail = await caseDetail(deal, owner);
    expect(numbersOf(detail.invoices)).toEqual(['fresh', 'paid']);
  });

  it('повторный вызов ничего не меняет', SLOW, async () => {
    const again = await archiveUnpaidInvoices(owner, BEFORE, true, 'тест');
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM document_workflow_external_documents WHERE source_key=$1 AND archived_at IS NOT NULL', [SOURCE]);
    expect(rows[0].n).toBe(2);
    expect(again.archived).toBe(0);
  });

  it('ссылки архивных счетов уходят платёжному календарю', SLOW, async () => {
    const refs = await withTestAccount(archivedOnecInvoiceRefs)(await accountId());
    expect(refs.has(`${MARK}-old`.toLowerCase())).toBe(true);
    expect(refs.has(`${MARK}-fresh`.toLowerCase())).toBe(false);
  });

  it('пометка не даётся договору или платежу', SLOW, async () => {
    await expect(pool.query(`INSERT INTO document_workflow_external_documents
        (account_id,provider,source_key,kind,external_id,state,archived_at) VALUES ($1,'onec',$2,'payment',$3,'posted',now())`,
    [await accountId(), SOURCE, `${MARK}-pay`])).rejects.toThrow(/archive_invoice_only/);
  });
});
