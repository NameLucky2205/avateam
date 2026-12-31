import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { recordDependents } from '../src/record-dependents.js';
import type { Viewer } from '../src/records.js';
import { testActorId } from './task-fixture.js';

/**
 * GitLab #103: контрагент со сделкой и контактом ставился «На удаление» с
 * текстом «Затронет: только эта запись». Подтверждение должно знать, что на
 * запись ссылается, — и не называть того, что человек не видит.
 */
const SLOW = { timeout: 60000 };
const MARK = `DEPS-${Date.now()}`;
const recordIds: number[] = [];
const typeIds: number[] = [];

let owner: Viewer;
let company = 0;
let deal = 0;
let contact = 0;
let ticket = 0;
let child = 0;
let linked = 0;
let trashed = 0;

async function makeType(suffix: string, name: string): Promise<number> {
  const id = Number((await pool.query(
    `INSERT INTO object_types (account_id, key, name, base) VALUES ($1,$2,$3,'task') RETURNING id`,
    [await accountId(), `${MARK}_${suffix}`, name])).rows[0].id);
  typeIds.push(id);
  return id;
}

async function makeRecord(typeId: number, title: string, over: { counterpartyId?: number; contactId?: number; parentId?: number } = {}): Promise<number> {
  const id = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id, counterparty_id, contact_id, parent_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [await accountId(), typeId, `${MARK} ${title}`, owner.userId, over.counterpartyId ?? null, over.contactId ?? null, over.parentId ?? null])).rows[0].id);
  recordIds.push(id);
  return id;
}

beforeAll(async () => {
  owner = { userId: await testActorId(), role: 'owner', isStaff: true };
  const companyType = await makeType('co', `${MARK} Контрагент`);
  const dealType = await makeType('deal', `${MARK} Сделка`);
  const contactType = await makeType('contact', `${MARK} Контакт`);
  const ticketType = await makeType('ticket', `${MARK} Обращение`);
  company = await makeRecord(companyType, 'ООО Ромашка');
  deal = await makeRecord(dealType, 'сделка', { counterpartyId: company });
  contact = await makeRecord(contactType, 'Иван', { counterpartyId: company });
  ticket = await makeRecord(ticketType, 'обращение клиента', { contactId: contact });
  child = await makeRecord(dealType, 'дочерняя', { parentId: company });
  linked = await makeRecord(dealType, 'связанная');
  trashed = await makeRecord(dealType, 'в корзине', { counterpartyId: company });
  await pool.query('UPDATE records SET deleted_at = now() WHERE id = $1', [trashed]);
  await pool.query(`INSERT INTO record_links (from_id, to_id, kind) VALUES ($1,$2,'rel')`, [company, linked]);
}, 60000);

afterAll(async () => {
  try {
    await pool.query('DELETE FROM record_links WHERE from_id = ANY($1::bigint[]) OR to_id = ANY($1::bigint[])', [recordIds]);
    await pool.query('UPDATE records SET counterparty_id = NULL, contact_id = NULL, parent_id = NULL WHERE id = ANY($1::bigint[])', [recordIds]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [recordIds]);
    await pool.query('DELETE FROM object_types WHERE id = ANY($1::bigint[])', [typeIds]);
  } catch { /* уборка не должна ронять прогон */ }
}, 60000);

describe('что ссылается на запись (GitLab #103)', () => {
  it('сделка и контакт контрагента, дочерняя и связь — по группам, с номерами; Корзина не в счёт', SLOW, async () => {
    const deps = await recordDependents(company, owner);
    expect(deps.total).toBe(4);
    const byKey = (relation: string, typeName: string) =>
      deps.groups.find((g) => g.relation === relation && g.typeName === typeName);
    expect(byKey('counterparty', `${MARK} Сделка`)).toMatchObject({ count: 1, samples: [{ id: deal, title: `${MARK} сделка` }] });
    expect(byKey('counterparty', `${MARK} Контакт`)).toMatchObject({ count: 1, samples: [{ id: contact }] });
    expect(byKey('parent', `${MARK} Сделка`)).toMatchObject({ count: 1, samples: [{ id: child }] });
    expect(byKey('link', `${MARK} Сделка`)).toMatchObject({ count: 1, samples: [{ id: linked }] });
    expect(deps.groups.flatMap((g) => g.samples.map((s) => s.id))).not.toContain(trashed);
    // Сначала «контрагент у», потом дочерние, потом связи.
    expect(deps.groups.map((g) => g.relation)).toEqual(['counterparty', 'counterparty', 'parent', 'link']);
  });

  it('у записи без связей — пусто', SLOW, async () => {
    await expect(recordDependents(deal, owner)).resolves.toEqual({ total: 0, groups: [] });
  });

  it('у контакта находит обращения, где он указан клиентом (records.contact_id, #605)', SLOW, async () => {
    const deps = await recordDependents(contact, owner);
    expect(deps.total).toBe(1);
    expect(deps.groups).toMatchObject([
      { relation: 'counterparty', typeName: `${MARK} Обращение`, count: 1, samples: [{ id: ticket, title: `${MARK} обращение клиента` }] },
    ]);
  });

  it('невидимая или несуществующая запись — 404', SLOW, async () => {
    await expect(recordDependents(999_999_999, owner)).rejects.toMatchObject({ status: 404 });
  });
});
