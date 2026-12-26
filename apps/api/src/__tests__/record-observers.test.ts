// Жучок №113 (и предложение №182): поставить наблюдателя задачи было негде.
// Наблюдатель (record_assignees.role = 'auditor') видит запись, получает
// уведомления о статусе и комментариях и ничего в ней не меняет.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { addAssignee, addComment, setStatus } from '../records.js';

const MARK = `OBSERVE${Date.now()}`;
const SLOW = { timeout: 60000 };
const users: number[] = [];
const records: number[] = [];
let boss = 0;
let watcher = 0;
let worker = 0;

async function person(name: string): Promise<number> {
  const id = (await pool.query(
    `INSERT INTO users (account_id, login, name) VALUES ($1,$2,$3) RETURNING id`,
    [await accountId(), `${MARK}${users.length}`, name]
  )).rows[0].id as number;
  users.push(id);
  return id;
}

async function task(): Promise<number> {
  const acc = await accountId();
  const row = (await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id, status_id, due_at)
     SELECT $1, ot.id, $2, $3,
            (SELECT s.id FROM statuses s WHERE s.status_set_id = ot.status_set_id AND s.key = 'new'), now() + interval '1 day'
       FROM object_types ot WHERE ot.account_id = $1 AND ot.key = 'task'
     RETURNING id`,
    [acc, `${MARK} задача`, boss]
  )).rows[0] as { id: number };
  records.push(row.id);
  return row.id;
}

async function rolesOf(id: number, userId: number): Promise<string[]> {
  return (await pool.query(
    'SELECT role FROM record_assignees WHERE record_id=$1 AND user_id=$2 ORDER BY role', [id, userId]
  )).rows.map((r: { role: string }) => r.role);
}

async function noticesOf(id: number, userId: number): Promise<string[]> {
  return (await pool.query(
    'SELECT text FROM notifications WHERE record_id=$1 AND user_id=$2 ORDER BY id', [id, userId]
  )).rows.map((r: { text: string }) => r.text);
}

beforeAll(async () => {
  boss = await person('Антон');
  watcher = await person('Виктор');
  worker = await person('Пётр');
}, 60000);

afterAll(async () => {
  if (records.length) await pool.query('DELETE FROM notifications WHERE record_id = ANY($1::bigint[])', [records]);
  if (records.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [records]);
  if (users.length) await pool.query('UPDATE domain_events SET actor_id = NULL WHERE actor_id = ANY($1::bigint[])', [users]);
  if (users.length) await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
  await pool.end();
}, 60000);

describe('наблюдатель задачи', () => {
  it('добавлен — в ленте и уведомлении он наблюдатель, а не исполнитель', SLOW, async () => {
    const id = await task();
    await addAssignee(id, watcher, 'auditor', boss);
    expect(await rolesOf(id, watcher)).toEqual(['auditor']);
    expect(await noticesOf(id, watcher)).toEqual([expect.stringContaining('Вас добавили наблюдателем')]);
    const log = (await pool.query(
      `SELECT text FROM record_actions WHERE record_id=$1 AND type='system' AND payload->>'kind'='assignee'`, [id]
    )).rows.map((r: { text: string }) => r.text);
    expect(log).toEqual(['добавлен наблюдатель: Виктор']);
  });

  it('узнаёт о смене статуса и новом комментарии', SLOW, async () => {
    const id = await task();
    await addAssignee(id, worker, 'assignee', boss);
    await addAssignee(id, watcher, 'auditor', boss);
    await setStatus(id, 'in_progress', worker);
    await addComment(id, 'Готово наполовину', worker);
    const notices = await noticesOf(id, watcher);
    expect(notices.some((t) => t.startsWith('Статус изменён'))).toBe(true);
    expect(notices.some((t) => t.startsWith('Новый комментарий'))).toBe(true);
  });

  it('себя наблюдателем не поставить, исполнителя — тоже', SLOW, async () => {
    const id = await task();
    await expect(addAssignee(id, boss, 'auditor', boss)).rejects.toMatchObject({ status: 400 });
    await addAssignee(id, worker, 'assignee', boss);
    await expect(addAssignee(id, worker, 'auditor', boss)).rejects.toMatchObject({ status: 409 });
    expect(await rolesOf(id, worker)).toEqual(['assignee']);
  });

  it('наблюдателя назначили исполнителем — отметка наблюдателя снята', SLOW, async () => {
    const id = await task();
    await addAssignee(id, watcher, 'auditor', boss);
    await addAssignee(id, watcher, 'assignee', boss);
    expect(await rolesOf(id, watcher)).toEqual(['assignee']);
  });
});
