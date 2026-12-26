import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createRecord, type Viewer } from '../src/records.js';
import { caseDetail } from '../src/document-workflows/model.js';
import { createContractFromOnec, linkOnecContract, unlinkOnecContract } from '../src/document-workflows/onec-links.js';
import { linkOnecContracts } from '../src/integrations/onec-matching.js';
import { propagateContractLinks } from '../src/integrations/onec-documents.js';
import { applyOnecParties, previewOnecParties } from '../src/integrations/onec-parties.js';
import { testActorId } from './task-fixture.js';
import { validInnFrom } from './inn-fixture.js';

/**
 * Связь договоров 1С со сделками и договорами ERP на живой базе.
 *
 * Клиент А (ИНН_А) со сделкой D и договором ERP C, дочерним к D (номер «…-1»).
 * Договоры 1С: X «…-1» — совпадает с C по номеру и ИНН; Y «…-2» — карточки нет;
 * W «…-3» — из него заводим договор ERP; Z — клиента нет в ERP; DUP — у ИНН две
 * карточки. Счета: ix (X, 100), iy (Y, 50), iz (Z, 70); оплата px (X, 40).
 *
 * Синхронизация здесь — linkOnecContracts + propagateContractLinks, ровно то,
 * что делает saveOnecSnapshot после записи выгрузки.
 */
const MARK = `ONECLINK${Date.now()}`;
const SOURCE = `test-${MARK}`;
const SLOW = { timeout: 60000 };
const tail = String(Date.now()).slice(-7);
const INN_A = validInnFrom(`71${tail}`);
const INN_NEW = validInnFrom(`72${tail}`);
const INN_DUP = validInnFrom(`73${tail}`);
const recent = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10);

let owner: Viewer;
let watcher: Viewer;
let acc = 0;
let partyA = 0;
let dealD = 0;
let contractC = 0;
let createdContract = 0;
const dupParties: number[] = [];
const doc = new Map<string, number>();

async function insertDoc(key: string, kind: 'contract' | 'invoice' | 'payment', contract: string | null, inn: string, extra: Record<string, unknown> = {}): Promise<void> {
  const row = await pool.query(`INSERT INTO document_workflow_external_documents
      (account_id,provider,source_key,kind,external_id,external_contract_id,number,issued_at,currency,amount,state,payload)
    VALUES ($1,'onec',$2,$3,$4,$5,$6,$7,'RUB',$8,'posted',$9) RETURNING id`,
  [acc, SOURCE, kind, `${MARK}-${key}`, contract ? `${MARK}-${contract}` : null, String(extra.number ?? key),
    extra.issuedAt ?? recent, extra.amount ?? null, JSON.stringify({ counterpartyInn: inn, ...(extra.payload as object ?? {}) })]);
  doc.set(key, Number(row.rows[0].id));
}

async function sync(): Promise<void> {
  await linkOnecContracts(pool, acc, SOURCE);
  await propagateContractLinks(pool, acc, SOURCE);
}

async function recordOf(key: string): Promise<number | null> {
  const row = (await pool.query('SELECT record_id FROM document_workflow_external_documents WHERE id=$1', [doc.get(key)])).rows[0];
  return row?.record_id == null ? null : Number(row.record_id);
}

beforeAll(async () => {
  acc = await accountId();
  const actor = await testActorId();
  owner = { userId: actor, role: 'owner', isStaff: true };
  partyA = (await createRecord({ objectTypeKey: 'counterparty', title: `${MARK} Клиент А`, data: { inn: INN_A }, assigneeIds: [] }, actor)).id;
  for (const n of [1, 2]) dupParties.push((await createRecord({ objectTypeKey: 'counterparty', title: `${MARK} Дубль ${n}`, data: { inn: INN_DUP }, assigneeIds: [] }, actor)).id);
  dealD = (await createRecord({ objectTypeKey: 'deal', title: `${MARK} сделка`, counterpartyId: partyA, data: { next_action: 'Проверить документы' }, assigneeIds: [actor] }, actor)).id;
  contractC = (await createRecord({ objectTypeKey: 'contract', title: `${MARK} договор`, counterpartyId: partyA, parentId: dealD,
    data: { number: `${MARK}-1` }, assigneeIds: [actor] }, actor)).id;
  const watcherId = Number((await pool.query(`INSERT INTO users (account_id, login, name, surname, role, kind, status, password_hash)
    VALUES ($1,$2,'Наблюдатель','Сделки','member','staff','active','x') RETURNING id`, [acc, `${MARK}-watcher`.toLowerCase()])).rows[0].id);
  watcher = { userId: watcherId, role: 'member', isStaff: true };
  await pool.query(`INSERT INTO record_assignees (record_id,user_id,role) VALUES ($1,$2,'auditor')`, [dealD, watcherId]);
  // Клиента наблюдатель видит (иначе отказ был бы «не найден», а проверяем права правки).
  await pool.query(`INSERT INTO record_assignees (record_id,user_id,role) VALUES ($1,$2,'auditor')`, [partyA, watcherId]);

  await insertDoc('X', 'contract', null, INN_A, { number: `${MARK}-1` });
  await insertDoc('Y', 'contract', null, INN_A, { number: `${MARK}-2` });
  await insertDoc('W', 'contract', null, INN_A, { number: `${MARK}-3`, issuedAt: '2019-02-25', amount: 777 });
  await insertDoc('Z', 'contract', null, INN_NEW, { payload: { counterpartyName: `${MARK} Новый клиент`, counterpartyKpp: '770001001' } });
  await insertDoc('DUP', 'contract', null, INN_DUP, { payload: { counterpartyName: `${MARK} Дубль` } });
  await insertDoc('ix', 'invoice', 'X', INN_A, { amount: 100 });
  await insertDoc('iy', 'invoice', 'Y', INN_A, { amount: 50 });
  await insertDoc('iz', 'invoice', 'Z', INN_NEW, { amount: 70, payload: { counterpartyName: `${MARK} Новый клиент` } });
  await insertDoc('px', 'payment', 'X', INN_A, { amount: 40 });
  await sync();
});

afterAll(async () => {
  try {
    await pool.query('DELETE FROM document_workflow_external_documents WHERE source_key=$1', [SOURCE]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [[createdContract, contractC].filter(Boolean)]);
    await pool.query('DELETE FROM records WHERE id=$1', [dealD]);
    await pool.query(`DELETE FROM records WHERE data->>'inn' = ANY($1::text[])`, [[INN_A, INN_NEW, INN_DUP]]);
    await pool.query('DELETE FROM users WHERE id=$1', [watcher.userId]);
  } catch {
    /* уборка не должна ронять прогон */
  }
});

describe('договор 1С: автоматическая и ручная привязка', () => {
  it('синхронизация связывает договор 1С с договором ERP по номеру и ИНН, счёт и оплата идут за ним', SLOW, async () => {
    expect(await recordOf('X')).toBe(contractC);
    expect(await recordOf('ix')).toBe(contractC);
    expect(await recordOf('px')).toBe(contractC);
  });

  it('ручная привязка к сделке переживает синхронизацию; счёт следует за ней сразу', SLOW, async () => {
    await linkOnecContract(doc.get('Y')!, dealD, owner);
    expect(await recordOf('iy')).toBe(dealD);
    await sync();
    expect(await recordOf('Y')).toBe(dealD);
    expect(await recordOf('iy')).toBe(dealD);
    const row = (await pool.query('SELECT manual_record_id,manual_linked_by FROM document_workflow_external_documents WHERE id=$1', [doc.get('Y')])).rows[0];
    expect([Number(row.manual_record_id), Number(row.manual_linked_by)]).toEqual([dealD, owner.userId]);
  });

  it('«Отвязать» снимает и автоматическую связь, и синхронизация её не возвращает', SLOW, async () => {
    await unlinkOnecContract(doc.get('X')!, owner);
    await sync();
    expect(await recordOf('X')).toBeNull();
    expect(await recordOf('ix')).toBeNull();
    await linkOnecContract(doc.get('X')!, contractC, owner);
    await sync();
    expect(await recordOf('ix')).toBe(contractC);
  });

  it('наблюдатель сделки привязывать не вправе', SLOW, async () => {
    await expect(linkOnecContract(doc.get('W')!, dealD, watcher)).rejects.toMatchObject({ status: 403 });
    await expect(unlinkOnecContract(doc.get('Y')!, watcher)).rejects.toMatchObject({ status: 403 });
  });

  it('увести договор 1С из чужой сделки в свою нельзя: нужна правка той, к которой он привязан', SLOW, async () => {
    const own = (await createRecord({ objectTypeKey: 'deal', title: `${MARK} своя сделка`, counterpartyId: partyA, data: { next_action: 'Проверить документы' },
      assigneeIds: [watcher.userId] }, watcher.userId)).id;
    try {
      await expect(linkOnecContract(doc.get('Y')!, own, watcher)).rejects.toMatchObject({ status: 403 });
      expect(await recordOf('Y')).toBe(dealD);
    } finally {
      await pool.query('DELETE FROM records WHERE id=$1', [own]);
    }
  });

  it('отвязать договор, который и так ни к чему не привязан, нельзя — это выключило бы автосопоставление', SLOW, async () => {
    await expect(unlinkOnecContract(doc.get('Z')!, owner)).rejects.toMatchObject({ status: 409 });
  });

  it('договор другого клиента к сделке не привязывается', SLOW, async () => {
    await expect(linkOnecContract(doc.get('Z')!, dealD, owner)).rejects.toMatchObject({ status: 400 });
  });

  // Аудит 16.10.2026, M5: договор 1С без клиента в ERP раскрывался участнику по id.
  it('договор 1С без клиента в ERP участнику не виден: ни завести карточку, ни привязать, ни отвязать', SLOW, async () => {
    const own = (await createRecord({ objectTypeKey: 'deal', title: `${MARK} своя сделка участника`, counterpartyId: partyA, data: { next_action: 'Проверить документы' },
      assigneeIds: [watcher.userId] }, watcher.userId)).id;
    try {
      await expect(createContractFromOnec(doc.get('Z')!, watcher)).rejects.toMatchObject({ status: 404 });
      await expect(linkOnecContract(doc.get('Z')!, own, watcher)).rejects.toMatchObject({ status: 404 });
      await expect(linkOnecContract(doc.get('DUP')!, own, watcher)).rejects.toMatchObject({ status: 404 });
      // 404, а не 409 «и так не привязан»: ответ не должен подтверждать, что такой договор есть.
      await expect(unlinkOnecContract(doc.get('DUP')!, watcher)).rejects.toMatchObject({ status: 404 });
      expect(await recordOf('Z')).toBeNull();
      expect((await pool.query(`SELECT count(*)::int AS n FROM records WHERE deleted_at IS NULL AND author_id=$1 AND title LIKE 'Договор%'`,
        [watcher.userId])).rows[0].n).toBe(0);
    } finally {
      await pool.query('DELETE FROM records WHERE id=$1', [own]);
    }
  });
});

describe('окно сделки: деньги договоров 1С', () => {
  it('свой договор 1С и договор связанного договора ERP — каждый счёт по разу', SLOW, async () => {
    const detail = await caseDetail(dealD, owner);
    const own = detail.invoices.filter(item => item.match === 'contract');
    expect(own.map(item => item.number).sort()).toEqual(['ix', 'iy']);
    expect(detail.record.invoicedAmount).toBe(150);
    expect(detail.record.paidAmount).toBe(40);
    expect(detail.payments.map(item => item.amount)).toEqual([40]);
    expect(detail.contracts.map(item => item.id)).toEqual([contractC]);
    const linked = detail.onecContracts.filter(item => item.caseId != null);
    expect(linked.map(item => [item.number, item.link]).sort()).toEqual([[`${MARK}-1`, 'manual'], [`${MARK}-2`, 'manual']]);
  });
});

describe('договор ERP из договора 1С', () => {
  it('берёт номер, дату, клиента по ИНН и сумму и сразу привязан вручную', SLOW, async () => {
    createdContract = (await createContractFromOnec(doc.get('W')!, owner)).recordId;
    const record = (await pool.query('SELECT title,counterparty_id,data FROM records WHERE id=$1', [createdContract])).rows[0];
    expect(record.title).toBe(`Договор № ${MARK}-3 от 25.02.2019`);
    expect(Number(record.counterparty_id)).toBe(partyA);
    expect(record.data).toMatchObject({ number: `${MARK}-3`, amount: 777 });
    await sync();
    expect(await recordOf('W')).toBe(createdContract);
  });
});

describe('«Завести клиентов из 1С»', () => {
  it('предпросмотр: новый ИНН — к заведению, дубль ИНН — отдельно, известный — не трогает', SLOW, async () => {
    const preview = await previewOnecParties(owner, 12);
    expect(preview.create.find(item => item.inn === INN_NEW)).toMatchObject({ title: `${MARK} Новый клиент`, kpp: '770001001', invoices: 1 });
    expect(preview.create.some(item => item.inn === INN_A || item.inn === INN_DUP)).toBe(false);
    expect(preview.duplicates.find(item => item.inn === INN_DUP)).toMatchObject({ cards: 2 });
  });

  it('сотрудник без прав администратора клиентов не заводит', SLOW, async () => {
    await expect(applyOnecParties(watcher, 12, [INN_NEW])).rejects.toMatchObject({ status: 403 });
  });

  it('применение заводит только подтверждённые ИНН, повторный запуск ничего не дублирует', SLOW, async () => {
    const first = await applyOnecParties(owner, 12, [INN_NEW, INN_DUP]);
    expect(first.created).toBe(1);
    const second = await applyOnecParties(owner, 12, [INN_NEW]);
    expect(second.created).toBe(0);
    const cards = (await pool.query(`SELECT id,title,data FROM records WHERE deleted_at IS NULL AND data->>'inn'=$1`, [INN_NEW])).rows;
    expect(cards).toHaveLength(1);
    expect(cards[0].data).toMatchObject({ inn: INN_NEW, kpp: '770001001' });
    expect((await pool.query(`SELECT count(*)::int AS n FROM records WHERE deleted_at IS NULL AND data->>'inn'=$1`, [INN_DUP])).rows[0].n).toBe(2);
    await sync();
    const z = (await pool.query('SELECT counterparty_id FROM document_workflow_external_documents WHERE id=$1', [doc.get('Z')])).rows[0];
    expect(Number(z.counterparty_id)).toBe(Number(cards[0].id));
  });
});
