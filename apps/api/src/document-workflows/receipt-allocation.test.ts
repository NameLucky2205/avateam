import { expect, it, vi } from 'vitest';
import { pool } from '../db.js';
import { paymentsForCases } from './case-payments.js';
import { invoicesOf, paidByInvoice } from './model.js';

it('не считает авансом оплату стороннего счёта по договору или прямой ссылке', async () => {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query(`CREATE TEMP TABLE document_workflow_external_documents
      (LIKE public.document_workflow_external_documents INCLUDING DEFAULTS) ON COMMIT DROP`);
    await db.query(`INSERT INTO document_workflow_external_documents
        (id,account_id,provider,source_key,kind,external_id,external_contract_id,amount,paid_amount,currency,due_at,state,record_id)
      VALUES
        (1,1,'onec','s','invoice','first','c',100,0,'RUB','2026-01-05','posted',NULL),
        (2,1,'onec','s','invoice','last','c',100,0,'RUB','2026-01-06','posted',3),
        (3,1,'onec','s','payment','p','c',130.15,NULL,'RUB',NULL,'posted',3),
        (4,1,'onec','s','payment','advance','a',77.22,NULL,'RUB',NULL,'posted',5),
        (5,1,'onec','s','invoice','draft','a',100,0,'RUB','2026-01-01','draft',NULL),
        (6,1,'onec','other','invoice','other','a',100,0,'RUB','2026-01-01','posted',NULL)`);
    vi.spyOn(pool, 'query').mockImplementation((sql, params) => db.query(sql, params));
    const own = (await db.query('SELECT * FROM document_workflow_external_documents WHERE id=2')).rows;
    expect(await paidByInvoice(own)).toEqual(new Map([[2, 30.15]]));
    const initial = await paymentsForCases([2, 3, 5]);
    expect(initial([3])).toEqual({ count: 1, currencies: ['RUB'], received: null });
    expect(initial([2, 3]).received).toBeNull();
    expect(initial([5]).received).toBe(77.22);

    await db.query('UPDATE document_workflow_external_documents SET record_id=4 WHERE id=1');
    const split = await paymentsForCases([2, 3, 4]);
    expect(split([2, 3]).received).toBeNull();
    expect(split([2, 3, 4]).received).toBe(130.15);

    await db.query(`UPDATE document_workflow_external_documents
      SET payload='{"invoiceRef":"first"}', external_contract_id='different' WHERE id=3`);
    const explicit = await paymentsForCases([3, 4]);
    expect(explicit([3]).received).toBeNull();
    expect(explicit([3, 4]).received).toBe(130.15);
  } finally {
    vi.restoreAllMocks();
    try { await db.query('ROLLBACK'); } finally { db.release(); }
  }
});

it('разносит поступление по всем счетам договора один раз независимо от состава выдачи', async () => {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query(`CREATE TEMP TABLE document_workflow_external_documents
      (LIKE public.document_workflow_external_documents INCLUDING DEFAULTS) ON COMMIT DROP`);
    await db.query(`INSERT INTO document_workflow_external_documents
        (id,account_id,provider,source_key,kind,external_id,external_contract_id,amount,paid_amount,currency,due_at,state,payload)
      VALUES
        (1,1,'onec','s','invoice','first','c',100,20,'RUB','2026-01-05','posted','{}'),
        (2,1,'onec','s','invoice','last','c',100,0,'RUB','2026-01-06','posted','{}'),
        (3,1,'onec','s','payment','split:1','c',20,NULL,'RUB',NULL,'posted','{"invoiceRef":"first"}'),
        (4,1,'onec','s','payment','split:2','c',110.15,NULL,'RUB',NULL,'posted','{}'),
        (5,1,'onec','s','invoice','draft','c',50,0,'RUB','2026-01-01','draft','{}')`);
    vi.spyOn(pool, 'query').mockImplementation((sql, params) => db.query(sql, params));
    const rows = (await db.query("SELECT * FROM document_workflow_external_documents WHERE kind='invoice' ORDER BY id")).rows;
    expect(await paidByInvoice(rows)).toEqual(new Map([[1, 100], [2, 30.15]]));
    const last = [rows[1]!];
    expect(await paidByInvoice(last)).toEqual(new Map([[2, 30.15]]));

    // В карточке клиента есть только второй счёт. Данные первого в ответ
    // не попадают, хотя его доля оплаты влияет на остаток по второму.
    await db.query("UPDATE document_workflow_external_documents SET counterparty_id=42 WHERE id=2");
    const client = await invoicesOf([], 42, { userId: 81, role: 'admin', isStaff: true });
    expect(client).toMatchObject([{ externalId: 'last', paidAmount: 30.15, match: 'client' }]);

    // У другого провайдера и другой базы совпали внешние ключи. Ни оплата,
    // ни более ранний счёт не должны участвовать в распределении.
    await db.query(`INSERT INTO document_workflow_external_documents
        (id,account_id,provider,source_key,kind,external_id,external_contract_id,amount,currency,due_at,state)
      VALUES
        (6,1,'other','s','payment','foreign','c',40,'RUB',NULL,'posted'),
        (7,1,'other','s','invoice','foreign','c',25,'RUB','2026-01-01','posted'),
        (8,1,'onec','other','invoice','foreign','c',10,'RUB','2026-01-01','posted')`);
    expect(await paidByInvoice(last)).toEqual(new Map([[2, 30.15]]));

    await db.query("UPDATE document_workflow_external_documents SET currency='USD' WHERE id=1");
    expect(await paidByInvoice(last)).toEqual(new Map([[2, 0]]));
    await db.query("UPDATE document_workflow_external_documents SET currency='RUB', state='cancelled' WHERE id=1");
    expect(await paidByInvoice(last)).toEqual(new Map([[2, 100]]));
  } finally {
    vi.restoreAllMocks();
    try { await db.query('ROLLBACK'); } finally { db.release(); }
  }
});
