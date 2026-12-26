import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { deleteRecord, getRecord, restoreRecord, type Viewer } from '../src/records.js';
import { cancelRecordDeletionRequest, DELETE_REQUEST_TEXT, requestRecordDeletion } from '../src/records-delete-request.js';
import { testActorId } from './task-fixture.js';

/**
 * Пометка «На удаление» на живой базе (решение владельца 18.10.2026, жучки
 * №163, №172): без права удаления типа запись не удаляют, а помечают; удаляет
 * тот, у кого право есть. Права при этом не расширяются.
 */
const SLOW = { timeout: 60000 };
const MARK = `DELREQ-${Date.now()}`;
const recordIds: number[] = [];
const userIds: number[] = [];

let typeId = 0;
let member: Viewer;
let watcher: Viewer;
let owner: Viewer;
let deal = 0;

async function makeUser(suffix: string): Promise<number> {
  const id = Number((await pool.query(
    `INSERT INTO users (account_id, login, name, role) VALUES ($1,$2,'Проверка','member') RETURNING id`,
    [await accountId(), `${MARK}-${suffix}`])).rows[0].id);
  userIds.push(id);
  return id;
}

beforeAll(async () => {
  const acc = await accountId();
  typeId = Number((await pool.query(
    `INSERT INTO object_types (account_id, key, name, base) VALUES ($1,$2,'DELREQ MARK','task') RETURNING id`,
    [acc, `${MARK}_type`])).rows[0].id);
  member = { userId: await makeUser('member'), role: 'member', isStaff: true };
  watcher = { userId: await makeUser('watcher'), role: 'member', isStaff: true };
  owner = { userId: await testActorId(), role: 'owner', isStaff: true };
  deal = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id) VALUES ($1,$2,$3,$4) RETURNING id`,
    [acc, typeId, `${MARK} тестовая сделка`, member.userId])).rows[0].id);
  recordIds.push(deal);
  await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,'auditor')`, [deal, watcher.userId]);
}, 60000);

afterAll(async () => {
  try {
    if (recordIds.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [recordIds]);
    await pool.query('DELETE FROM object_types WHERE id = $1', [typeId]);
    if (userIds.length) await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [userIds]);
  } catch { /* уборка не должна ронять прогон */ }
}, 60000);

const statusOf = (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status ?? 500);
const feed = async (id: number) => (await pool.query(
  `SELECT text, author_id AS "authorId", payload FROM record_actions WHERE record_id=$1 AND type='system' ORDER BY id`, [id])).rows;

describe('«На удаление» вместо «Недостаточно прав»', () => {
  it('автор без права удаления: удалить нельзя, поставить на удаление — можно; карточка говорит, кто и когда', SLOW, async () => {
    expect((await getRecord(deal, member))?.canDelete).toBe(false);
    expect(await statusOf(deleteRecord(deal, member))).toBe(403);

    await expect(requestRecordDeletion(deal, member)).resolves.toEqual({ requested: true });
    // Повтор ничего не меняет и второй строки в ленте не пишет.
    await expect(requestRecordDeletion(deal, member)).resolves.toEqual({ requested: false });

    const card = await getRecord(deal, member);
    expect(card?.deleteRequestedAt).toBeTruthy();
    expect(Number(card?.deleteRequestedBy)).toBe(member.userId);
    expect(card?.deleteRequestedByName).toBe('Проверка');
    expect((await feed(deal)).map((a) => a.text)).toEqual([DELETE_REQUEST_TEXT.set]);
  });

  it('наблюдатель записи пометку не ставит и не снимает', SLOW, async () => {
    expect(await statusOf(cancelRecordDeletionRequest(deal, watcher))).toBe(403);
  });

  it('пометку можно снять; тот, у кого право есть, удаляет, а восстановление из Корзины снимает пометку', SLOW, async () => {
    await expect(cancelRecordDeletionRequest(deal, member)).resolves.toEqual({ cleared: true });
    expect((await getRecord(deal, member))?.deleteRequestedAt).toBeNull();

    await requestRecordDeletion(deal, member);
    expect((await getRecord(deal, owner))?.canDelete).toBe(true);
    await deleteRecord(deal, owner);
    expect(await getRecord(deal, owner)).toBeNull();
    await restoreRecord(deal, owner);
    expect((await getRecord(deal, owner))?.deleteRequestedAt).toBeNull();
  });
});
