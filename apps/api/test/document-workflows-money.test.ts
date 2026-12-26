import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createRecord, type Viewer } from '../src/records.js';
import { caseDetail } from '../src/document-workflows/model.js';
import { workflowHome as workflowHomeInAccount } from '../src/document-workflows/home.js';
import { testActorId } from './task-fixture.js';
import { withTestAccount } from './account-context.js';

const workflowHome = withTestAccount(workflowHomeInAccount);

/**
 * Деньги Документооборота на живой базе. Правила разнесения проверены без базы
 * (src/document-workflows/*.test.ts); здесь — что SQL правда так отбирает строки:
 * строка поступления со ссылкой на счёт чужого договора не идёт в пул своего,
 * ссылка на удалённый в 1С счёт деньги не теряет, черновик не считается долгом,
 * план берётся из поля «Сумма», контакты клиента приходят одним запросом.
 *
 * Клиент с двумя сделками (договоры 1С «ca» и «cb»):
 *   a1 — счёт договора ca на 100, оплачен строкой p, проведённой по договору cb;
 *   b1 — счёт договора cb на 100; b2 — черновик на 50 со сроком раньше b1;
 *   bx — счёт договора cb, удалённый в 1С; строка q (30) ссылается на него;
 *   c1 — счёт клиента без карточки в ERP.
 * По договору cb пришло 130: 100 строкой p (засчитана счёту a1) и 30 строкой q.
 * Счёту b1 достаются только 30 — раньше ему доставались и 100 строки p.
 */
const MARK = `DWMONEY${Date.now()}`;
const SOURCE = `test-${MARK}`;
const SLOW = { timeout: 60000 };

let owner: Viewer;
let party = 0;
let dealA = 0;
let dealB = 0;
let contact = 0;

interface Doc { kind: 'invoice' | 'payment'; key: string; contract: string; record: 'A' | 'B' | null; amount: number; paid?: number; state?: string; due?: string; ref?: string }
const DOCS: Doc[] = [
  { kind: 'invoice', key: 'a1', contract: 'ca', record: 'A', amount: 100, paid: 100, due: '2026-09-01' },
  { kind: 'invoice', key: 'b1', contract: 'cb', record: 'B', amount: 100, paid: 0, due: '2026-09-01' },
  { kind: 'invoice', key: 'b2', contract: 'cb', record: 'B', amount: 50, paid: 0, due: '2026-08-15', state: 'draft' },
  { kind: 'invoice', key: 'bx', contract: 'cb', record: 'B', amount: 30, paid: 30, due: '2026-08-10', state: 'not_in_latest_sync' },
  { kind: 'invoice', key: 'c1', contract: 'cc', record: null, amount: 70, paid: 0, due: '2026-09-01' },
  { kind: 'payment', key: 'p:1', contract: 'cb', record: 'B', amount: 100, ref: 'a1' },
  { kind: 'payment', key: 'q:1', contract: 'cb', record: 'B', amount: 30, ref: 'bx' },
];

async function insertDoc(doc: Doc): Promise<void> {
  const record = doc.record === 'A' ? dealA : doc.record === 'B' ? dealB : null;
  await pool.query(`INSERT INTO document_workflow_external_documents
      (account_id,provider,source_key,kind,external_id,external_contract_id,record_id,counterparty_id,number,issued_at,due_at,currency,amount,paid_amount,state,payload)
    VALUES ($1,'onec',$2,$3,$4,$5,$6,$7,$8,'2026-08-01',$9,'RUB',$10,$11,$12,$13)`,
  [await accountId(), SOURCE, doc.kind, `${MARK}-${doc.key}`, doc.contract, record, party, doc.key, doc.due ?? null,
    doc.amount, doc.paid ?? null, doc.state ?? 'posted', JSON.stringify(doc.ref ? { invoiceRef: `${MARK}-${doc.ref}` } : {})]);
}

beforeAll(async () => {
  const actor = await testActorId();
  owner = { userId: actor, role: 'owner', isStaff: true };
  party = (await createRecord({ objectTypeKey: 'counterparty', title: `${MARK} ООО Север`, data: {}, assigneeIds: [] }, actor)).id;
  dealA = (await createRecord({ objectTypeKey: 'deal', title: `${MARK} сделка А`, counterpartyId: party, data: { next_action: 'Проверить документы' }, assigneeIds: [actor] }, actor)).id;
  dealB = (await createRecord({ objectTypeKey: 'deal', title: `${MARK} сделка Б`, counterpartyId: party, data: { next_action: 'Проверить документы' }, assigneeIds: [actor] }, actor)).id;
  contact = (await createRecord({ objectTypeKey: 'contact', title: `${MARK} Анна`, counterpartyId: party, data: {}, assigneeIds: [] }, actor)).id;
  // Поля пишем мимо формы: сумма строкой из цифр и телефон числом — так бывает в перенесённых карточках.
  await pool.query('UPDATE records SET data = data || $2::jsonb WHERE id=$1', [dealB, JSON.stringify({ amount: '250000' })]);
  await pool.query('UPDATE records SET data = data || $2::jsonb WHERE id=$1', [contact, JSON.stringify({ email: 'anna@example.test', phone: 79000000001 })]);
  for (const doc of DOCS) await insertDoc(doc);
});

afterAll(async () => {
  try {
    await pool.query('DELETE FROM document_workflow_external_documents WHERE source_key=$1', [SOURCE]);
    // Сделки и контакт ссылаются на контрагента, а counterparty_id не каскадит.
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [[dealA, dealB, contact]]);
    await pool.query('DELETE FROM records WHERE id=$1', [party]);
  } catch {
    /* ignore cleanup failure */
  }
});

describe('Документооборот на живой базе: окно сделки', () => {
  it('счёт b1 получает только деньги договора без ссылки; черновик не выставлен', SLOW, async () => {
    const detail = await caseDetail(dealB, owner);
    const byNumber = new Map(detail.invoices.map(inv => [inv.number, inv]));
    expect(byNumber.get('b1')).toMatchObject({ match: 'contract', paidAmount: 30 });
    expect(byNumber.get('b2')).toMatchObject({ match: 'contract', state: 'draft', paidAmount: 0 });
    expect(byNumber.get('a1')).toMatchObject({ match: 'client', paidAmount: 100 });
    expect(byNumber.get('c1')).toMatchObject({ match: 'client' });
    expect(detail.record).toMatchObject({ amount: 250_000, invoicedAmount: 100 });
  });

  it('контакты клиента приходят с почтой; телефон не строкой — не телефон', SLOW, async () => {
    const detail = await caseDetail(dealB, owner);
    expect(detail.party?.id).toBe(party);
    expect(detail.contacts).toEqual([{ id: contact, title: `${MARK} Анна`, email: 'anna@example.test', phone: null }]);
    expect(Number.isInteger(detail.capabilities.templates)).toBe(true);
    expect(detail.capabilities.canEditTemplates).toBe(true);
  });
});

describe('Документооборот на живой базе: входной экран', () => {
  it('долг и план карточек считаются так же, как в окне сделки', SLOW, async () => {
    const home = await workflowHome(owner, 'all');
    expect(home.cases.find(item => item.id === dealB)).toMatchObject({ amount: 250_000, amountFromField: true, invoiced: 100, debt: 70, invoiceCount: 1 });
    expect(home.cases.find(item => item.id === dealA)).toMatchObject({ invoiced: 100, debt: 0 });
    expect(home.invoices.filter(item => item.caseId === dealB).map(item => [item.number, item.paid])).toEqual([['b1', 30]]);
  });
});

// Аудит 16.10.2026, M1: «Получено» в окне сделки было тремя разными суммами.
describe('Документооборот на живой базе: «получено» везде одно', () => {
  it('не показывает свободным авансом платёж, отнесённый на счёт другой сделки', SLOW, async () => {
    const detail = await caseDetail(dealB, owner);
    // В выписке сохраняются обе строки. Судить о свободном авансе только по счетам B нельзя.
    expect(detail.payments).toHaveLength(2);
    expect(detail.payments).toContainEqual(expect.objectContaining({ amount: 100, invoiceNumber: 'a1' }));
    expect(detail.record).toMatchObject({ paidAmount: 30, unallocatedAmount: null });
    const home = await workflowHome(owner, 'all');
    expect(home.cases.find(item => item.id === dealB)).toMatchObject({ paid: 30, debt: 70, unallocated: null });
    expect(home.cases.find(item => item.id === dealA)).toMatchObject({ paid: 100, unallocated: null });
  });

  it('показывает подтверждённый аванс в карточке и реестре при оплате своего договора', SLOW, async () => {
    const changeRef = (payload: object) => pool.query(`UPDATE document_workflow_external_documents
      SET payload=$1 WHERE source_key=$2 AND kind='payment' AND external_id=$3`,
    [JSON.stringify(payload), SOURCE, `${MARK}-p:1`]);
    try {
      // Без ссылки на a1 обе строки (130 ₽) относятся к cb. Выставлен только b1 на 100 ₽.
      await changeRef({});
      const detail = await caseDetail(dealB, owner);
      expect(detail.record).toMatchObject({ paidAmount: 100, unallocatedAmount: 30 });
      const home = await workflowHome(owner, 'all');
      expect(home.cases.find(item => item.id === dealB)).toMatchObject({ paid: 100, debt: 0, unallocated: 30 });
    } finally {
      await changeRef({ invoiceRef: `${MARK}-a1` });
    }
  });
});

async function insertRaw(key: string, values: { counterparty: number | null; issued: string; amount: number; paid: number; payload?: object }): Promise<void> {
  await pool.query(`INSERT INTO document_workflow_external_documents
      (account_id,provider,source_key,kind,external_id,external_contract_id,record_id,counterparty_id,number,issued_at,due_at,currency,amount,paid_amount,state,payload)
    VALUES ($1,'onec',$2,'invoice',$3,'cz',NULL,$4,$5,$6,$6,'RUB',$7,$8,'posted',$9)`,
  [await accountId(), SOURCE, `${MARK}-${key}`, values.counterparty, key, values.issued, values.amount, values.paid, JSON.stringify(values.payload ?? {})]);
}

// Аудит 16.10.2026, M4: предел 50 стоял до отбора неоплаченных.
describe('Документооборот на живой базе: долг клиента по другим договорам', () => {
  it('старый неоплаченный счёт клиента не теряется за 50 свежими оплаченными', SLOW, async () => {
    await insertRaw('old-open', { counterparty: party, issued: '2020-01-15', amount: 500, paid: 0 });
    for (let n = 0; n < 55; n += 1) {
      await insertRaw(`paid-${n}`, { counterparty: party, issued: `2026-0${1 + (n % 9)}-${String(10 + (n % 18)).padStart(2, '0')}`, amount: 10, paid: 10 });
    }
    const detail = await caseDetail(dealB, owner);
    const client = detail.invoices.filter(inv => inv.match === 'client');
    expect(client.some(inv => inv.number === 'old-open')).toBe(true);
    // 50 последних счетов клиента и сверх них — только неоплаченный old-open, а не все 58.
    expect(client).toHaveLength(51);
  });
});

// Аудит 16.10.2026, H3: счета 1С без клиента в ERP не видел никто.
describe('Документооборот на живой базе: счета без клиента в ERP', () => {
  it('администратор видит их с ИНН и названием из выгрузки', SLOW, async () => {
    await insertRaw('orphan', { counterparty: null, issued: new Date().toISOString().slice(0, 10), amount: 900, paid: 0,
      payload: { counterpartyInn: '7700000001', counterpartyName: `${MARK} Нет в ERP` } });
    const home = await workflowHome(owner, 'all');
    expect(home.invoices.find(item => item.number === 'orphan')).toMatchObject({
      caseId: null, partyId: null, onecParty: { inn: '7700000001', name: `${MARK} Нет в ERP` } });
  });
});
