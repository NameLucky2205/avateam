import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, tx } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { onecReconciliation, saveOnecBalances } from '../src/integrations/onec-balances.js';

/**
 * Сверка долга с 1С на живой базе: документы 1С в ERP (счета, оплаты) против
 * снимка остатков регистра «Расчёты с покупателями».
 * ИНН A: счёт 1000, оплата 400 → ERP 600; 1С долг 800, аванс −200 → 600: совпало.
 * ИНН B: счёт 500 (черновик не считается) → ERP 500; в 1С акта нет → 0: разница 500.
 * ИНН C: в ERP нет документов, в 1С аванс −3000 → разница 3000.
 */
const SLOW = { timeout: 60000 };
const MARK = `ONECBAL${Date.now()}`;
const SOURCE = `test-${MARK}`;
const tail = String(Date.now()).slice(-8);
const [INN_A, INN_B, INN_C] = [`76${tail}`, `77${tail}`, `78${tail}`];
let acc = 0;

async function doc(key: string, kind: 'invoice' | 'payment', inn: string, amount: number, state = 'posted'): Promise<void> {
  await pool.query(
    `INSERT INTO document_workflow_external_documents
       (account_id, provider, source_key, kind, external_id, number, currency, amount, state, payload)
     VALUES ($1, 'onec', $2, $3, $4, $5, 'RUB', $6, $7, $8)`,
    [acc, SOURCE, kind, `${MARK}-${key}`, key, amount, state, JSON.stringify({ counterpartyInn: inn })]);
}

beforeAll(async () => {
  acc = await accountId();
  await doc('ia', 'invoice', INN_A, 1000);
  await doc('pa', 'payment', INN_A, 400);
  await doc('ib', 'invoice', INN_B, 500);
  await doc('ib-draft', 'invoice', INN_B, 9999, 'draft');
  await tx(db => saveOnecBalances(db, acc, SOURCE, [
    { inn: INN_A, debt: 800, advance: -200 }, { inn: INN_C, debt: 0, advance: -3000 },
  ], '2026-10-14T10:00:00.000Z'));
});

afterAll(async () => {
  await pool.query('DELETE FROM document_workflow_external_documents WHERE source_key = $1', [SOURCE]);
  await pool.query('DELETE FROM onec_party_balances WHERE source_key = $1', [SOURCE]);
}, 60000);

describe('Сверка с 1С (живая база)', () => {
  it('совпавший клиент не в списке; черновик не долг; аванс без счетов — расхождение', SLOW, async () => {
    const result = await onecReconciliation(acc, SOURCE);
    expect(result.syncedAt).toBe('2026-10-14T10:00:00.000Z');
    expect(result.matched).toBe(1);
    expect(result.rows.map(row => [row.inn, row.erpDebt, row.onecBalance, row.difference])).toEqual([
      [INN_C, 0, -3000, 3000],
      [INN_B, 500, 0, 500],
    ]);
  });

  it('новый снимок заменяет прежний целиком', SLOW, async () => {
    await tx(db => saveOnecBalances(db, acc, SOURCE, [{ inn: INN_B, debt: 500, advance: 0 }], '2026-10-14T11:00:00.000Z'));
    const result = await onecReconciliation(acc, SOURCE);
    // A теперь без остатка в 1С (600 против 0), C исчез из 1С и документов нет, B совпал.
    expect(result.rows.map(row => [row.inn, row.difference])).toEqual([[INN_A, 600]]);
  });
});
