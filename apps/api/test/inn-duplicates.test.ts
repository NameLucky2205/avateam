import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createRecord, type Viewer } from '../src/records.js';
import { listInnDuplicates, mergeInnDuplicates } from '../src/document-workflows/inn-duplicates.js';
import { testActorId } from './task-fixture.js';
import { validInnFrom } from './inn-fixture.js';

/**
 * Дубли клиентов по ИНН на живой базе: две карточки одной организации, у
 * дубля — сделка, документ 1С и КПП, которого нет у основной. После
 * объединения всё это у основной, дубль в Корзине.
 */
const SLOW = { timeout: 60000 };
const MARK = `INNDUP${Date.now()}`;
const INN = validInnFrom(`74${String(Date.now()).slice(-7)}`);
const OTHER_INN = validInnFrom(`75${String(Date.now()).slice(-7)}`);

let owner: Viewer;
let member: Viewer;
let acc = 0;
let main = 0;
let dup = 0;
let other = 0;
let deal = 0;
let docId = 0;

beforeAll(async () => {
  acc = await accountId();
  const actor = await testActorId();
  owner = { userId: actor, role: 'owner', isStaff: true };
  member = { userId: actor, role: 'member', isStaff: true };
  const party = async (title: string, data: Record<string, unknown>) =>
    Number((await createRecord({ objectTypeKey: 'counterparty', title: `${MARK} ${title}`, data, assigneeIds: [] }, actor)).id);
  main = await party('A0999 ГБУ «Тестовая ЦРБ»', { inn: INN });
  dup = await party('Государственное бюджетное учреждение «Тестовая ЦРБ»', { inn: ` ${INN} `, kpp: '140301001', address: 'Якутск' });
  other = await party('Другой клиент', { inn: OTHER_INN });
  deal = Number((await createRecord({ objectTypeKey: 'deal', title: `${MARK} сделка`, counterpartyId: dup, data: { next_action: 'Проверить документы' }, assigneeIds: [actor] }, actor)).id);
  docId = Number((await pool.query(
    `INSERT INTO document_workflow_external_documents
       (account_id, provider, source_key, kind, external_id, number, currency, amount, state, payload, counterparty_id)
     VALUES ($1, 'onec', $2, 'invoice', $3, '1', 'RUB', 100, 'posted', $4, $5) RETURNING id`,
    [acc, `test-${MARK}`, `${MARK}-i1`, JSON.stringify({ counterpartyInn: INN }), dup]
  )).rows[0].id);
});

afterAll(async () => {
  await pool.query('DELETE FROM document_workflow_external_documents WHERE id = $1', [docId]);
  await pool.query('DELETE FROM records WHERE id = $1', [deal]);
  await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [[main, dup, other]]);
}, 60000);

describe('Дубли клиентов по ИНН (живая база)', () => {
  it('группа видна администратору: ИНН без пробелов, основная — со ссылками', SLOW, async () => {
    const group = (await listInnDuplicates(owner)).find(item => item.inn === INN);
    expect(group?.cards.map(card => card.id).sort()).toEqual([main, dup].sort());
    expect(group?.suggestedTargetId).toBe(dup);
  });

  it('участнику — 403', SLOW, async () => {
    await expect(listInnDuplicates(member)).rejects.toMatchObject({ status: 403 });
  });

  it('карточку чужого ИНН не слить, даже если прислать её в запросе', SLOW, async () => {
    const result = await mergeInnDuplicates(owner, [{ targetId: main, sourceIds: [other] }]);
    expect(result.merged).toBe(0);
    expect(result.failed).toHaveLength(1);
    const alive = (await pool.query('SELECT deleted_at FROM records WHERE id = $1', [other])).rows[0];
    expect(alive.deleted_at).toBeNull();
  });

  it('объединение: сделка, документ 1С и КПП переезжают к основной, дубль в Корзине', SLOW, async () => {
    const result = await mergeInnDuplicates(owner, [{ targetId: main, sourceIds: [dup] }]);
    expect(result).toMatchObject({ merged: 1, failed: [] });
    expect(result.groups.some(item => item.inn === INN)).toBe(false);

    const dealRow = (await pool.query('SELECT counterparty_id FROM records WHERE id = $1', [deal])).rows[0];
    expect(Number(dealRow.counterparty_id)).toBe(main);
    const docRow = (await pool.query('SELECT counterparty_id FROM document_workflow_external_documents WHERE id = $1', [docId])).rows[0];
    expect(Number(docRow.counterparty_id)).toBe(main);

    const mainRow = (await pool.query('SELECT title, data FROM records WHERE id = $1', [main])).rows[0];
    expect(mainRow.title).toContain('A0999');
    expect(mainRow.data).toMatchObject({ inn: INN, kpp: '140301001', address: 'Якутск' });
    const dupRow = (await pool.query(`SELECT deleted_at, data->>'_mergedInto' AS into FROM records WHERE id = $1`, [dup])).rows[0];
    expect(dupRow.deleted_at).not.toBeNull();
    expect(Number(dupRow.into)).toBe(main);
  });
});
