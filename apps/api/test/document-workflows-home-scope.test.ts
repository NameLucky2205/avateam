import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createRecord, recordReadScopeSql, type Viewer } from '../src/records.js';
import { hiddenProjectRecordIds } from '../src/dev/project-access.js';
import { workflowHome as workflowHomeInAccount } from '../src/document-workflows/home.js';
import { testActorId } from './task-fixture.js';
import { withTestAccount } from './account-context.js';

const workflowHome = withTestAccount(workflowHomeInAccount);

/**
 * Жучок №221 на живой базе: входной экран ускорен (закрытые проекты — списком
 * один раз, клиенты — одной распаковкой data, договор 1С — только показанным
 * счетам), а отбирать и отдавать он обязан то же самое.
 */
const MARK = `DWSCOPE${Date.now()}`;
const SOURCE = `test-${MARK}`;
const SLOW = { timeout: 60000 };

let owner: Viewer;
let acc = 0;
let party = 0;
let openDeal = 0;
let hiddenDeal = 0;
let privateProject = 0;
let stranger = 0;

beforeAll(async () => {
  const actor = await testActorId();
  acc = await accountId();
  owner = { userId: actor, role: 'owner', isStaff: true };
  // Закрытый проект чужого владельца: скрыт от зрителя, и его сделка — тоже.
  // Владелец обязателен (0121, project_access_closed_owner): без него вставка
  // падала в CI 19.10.2026.
  stranger = Number((await pool.query(
    `INSERT INTO users (account_id, login, name, role) VALUES ($1,$2,'Чужой владелец','member') RETURNING id`,
    [acc, `${MARK}-stranger`])).rows[0].id);
  privateProject = Number((await pool.query(`INSERT INTO records (account_id, object_type_id, title, author_id)
      SELECT $1, id, $2, $3 FROM object_types WHERE account_id=$1 AND key='project' LIMIT 1 RETURNING id`,
  [acc, `${MARK} закрытый проект`, actor])).rows[0].id);
  await pool.query('INSERT INTO project_access(project_id, account_id, owner_id, mode) VALUES ($1,$2,$3,$4)', [privateProject, acc, stranger, 'private']);
  // ИНН числом и адрес DaData — как в перенесённых карточках.
  party = (await createRecord({ objectTypeKey: 'counterparty', title: `${MARK} ООО Якутск`, data: {}, assigneeIds: [] }, actor)).id;
  await pool.query('UPDATE records SET data = data || $2::jsonb WHERE id=$1', [party, JSON.stringify({
    inn: 1435000001, actual_address: '677000, г Якутск, ул Ленина, д 1',
    _dadata: { suggestion: { data: { address: { data: { city: 'Якутск', region_with_type: 'Респ Саха /Якутия/', geo_lat: '62.03', geo_lon: '129.73' } } } } },
  })]);
  openDeal = (await createRecord({ objectTypeKey: 'deal', title: `${MARK} открытая`, counterpartyId: party, data: { next_action: 'Проверить документы' }, assigneeIds: [actor] }, actor)).id;
  hiddenDeal = (await createRecord({ objectTypeKey: 'deal', title: `${MARK} в закрытом проекте`, counterpartyId: party, data: { next_action: 'Проверить документы' }, assigneeIds: [actor] }, actor)).id;
  await pool.query('UPDATE records SET project_id=$2 WHERE id=$1', [hiddenDeal, privateProject]);
  const doc = (kind: string, key: string, contract: string | null, record: number | null, amount: number) => pool.query(
    `INSERT INTO document_workflow_external_documents
      (account_id,provider,source_key,kind,external_id,external_contract_id,record_id,counterparty_id,number,issued_at,due_at,currency,amount,paid_amount,state,payload)
     VALUES ($1,'onec',$2,$3,$4,$5,$6,$7,$8,CURRENT_DATE,CURRENT_DATE+30,'RUB',$9,0,'posted','{}')`,
    [acc, SOURCE, kind, `${MARK}-${key}`, contract, record, party, `${MARK}-${key}`, amount]);
  await doc('contract', 'k1', null, null, 0);
  await doc('invoice', 'i1', `${MARK}-k1`, openDeal, 500);
});

afterAll(async () => {
  try {
    await pool.query('DELETE FROM document_workflow_external_documents WHERE source_key=$1', [SOURCE]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [[openDeal, hiddenDeal]]);
    await pool.query('DELETE FROM project_access WHERE project_id=$1', [privateProject]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [[party, privateProject]]);
    await pool.query('DELETE FROM users WHERE id=$1', [stranger]);
  } catch {
    /* ignore cleanup failure */
  }
});

describe('закрытые проекты — списком заранее', () => {
  it('список скрытых тот же, что отсекает обход в запросе', SLOW, async () => {
    const hidden = await hiddenProjectRecordIds(owner.userId);
    expect(hidden).toEqual(expect.arrayContaining([privateProject, hiddenDeal]));
    expect(hidden).not.toContain(openDeal);
    const ids = [openDeal, hiddenDeal, privateProject, party];
    const visible = async (opts?: { hiddenIds: number[] }) => {
      const params: unknown[] = [ids];
      const scope = recordReadScopeSql(owner, params, opts);
      return (await pool.query(`SELECT r.id FROM records r WHERE r.id=ANY($1::bigint[]) ${scope} ORDER BY r.id`, params)).rows.map(row => Number(row.id));
    };
    expect(await visible({ hiddenIds: hidden })).toEqual(await visible());
    expect(await visible()).toEqual([party, openDeal].sort((a, b) => a - b));
  });
});

describe('входной экран после ускорения', () => {
  it('сделка закрытого проекта не видна; клиент и договор 1С — как раньше', SLOW, async () => {
    const home = await workflowHome(owner, 'all');
    const ids = home.cases.map(item => item.id);
    expect(ids).toContain(openDeal);
    expect(ids).not.toContain(hiddenDeal);
    expect(home.parties.find(item => item.id === party)).toEqual({ id: party, title: `${MARK} ООО Якутск`, inn: '1435000001',
      city: 'Якутск', region: expect.any(String), lat: 62.03, lon: 129.73 });
    expect(home.invoices.find(item => item.number === `${MARK}-i1`)?.onecContract).toMatchObject({ number: `${MARK}-k1` });
    // Порядок выдачи не зависит от плана запроса.
    // Чужие тесты параллельно создают/удаляют свои счета: порядок сравниваем
    // на собственных данных, не на двух версиях всей базы.
    const ours = (items: typeof home.invoices) => items.filter(item => item.number.startsWith(MARK)).map(item => item.id);
    expect(ours((await workflowHome(owner, 'all')).invoices)).toEqual(ours(home.invoices));
  });
});
