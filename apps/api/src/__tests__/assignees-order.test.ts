// GitLab #337: «первый исполнитель отвечает». У исполнителей не было порядка —
// record_assignees без времени и позиции, выборка без ORDER BY, — и первым
// оказывался тот, кого первым отдала база. Миграция 0303 даёт строке номер
// назначения; здесь проверяем, что ответ сервера идёт по нему.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { assigneesOf, assigneesOfMany } from '../records/assignees.js';

const MARK = `ASGORDER${Date.now()}`;
const SLOW = { timeout: 60000 };
const users: number[] = [];
const records: number[] = [];
/** Заведены по порядку: у «первого» самый маленький id, у «третьего» — самый большой. */
let first = 0;
let second = 0;
let third = 0;

async function task(): Promise<number> {
  const acc = await accountId();
  const row = (await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id, data, status_id, due_at)
     SELECT $1, ot.id, $2, $3, '{}'::jsonb,
            (SELECT s.id FROM statuses s WHERE s.status_set_id = ot.status_set_id AND s.key = 'new'), now() + interval '1 day'
       FROM object_types ot WHERE ot.account_id = $1 AND ot.key = 'task'
     RETURNING id`,
    [acc, `${MARK} задача`, first]
  )).rows[0] as { id: number };
  records.push(Number(row.id));
  return Number(row.id);
}

async function assign(recordId: number, userId: number, role = 'assignee'): Promise<void> {
  await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,$3)`, [recordId, userId, role]);
}

const ids = (list: { id: number }[]): number[] => list.map((a) => Number(a.id));
/** Ключ записи в ответе пачкой сверяем числом: драйвер может отдать bigint строкой. */
const of = <T>(many: Map<number, T[]>, recordId: number): T[] =>
  [...many.entries()].find(([key]) => Number(key) === recordId)?.[1] ?? [];

beforeAll(async () => {
  const acc = await accountId();
  for (const name of ['Первый', 'Второй', 'Третий']) {
    const id = (await pool.query(
      `INSERT INTO users (account_id, login, name) VALUES ($1,$2,$3) RETURNING id`, [acc, `${MARK}${users.length}`, name]
    )).rows[0].id as number;
    users.push(Number(id));
  }
  [first, second, third] = users as [number, number, number];
}, 60000);

afterAll(async () => {
  if (records.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [records]);
  if (users.length) await pool.query('UPDATE domain_events SET actor_id = NULL WHERE actor_id = ANY($1::bigint[])', [users]);
  if (users.length) await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
  await pool.end();
}, 60000);

describe('порядок исполнителей — порядок назначения', () => {
  it('первым идёт тот, кого назначили первым, а не тот, у кого меньше id или имя раньше по алфавиту', SLOW, async () => {
    const id = await task();
    await assign(id, third);
    await assign(id, first);
    await assign(id, second);
    expect(ids(await assigneesOf(id))).toEqual([third, first, second]);
  });

  it('сняли первого — отвечающим становится следующий по очереди; вернули — он встаёт в конец', SLOW, async () => {
    const id = await task();
    await assign(id, second);
    await assign(id, third);
    await assign(id, first);
    await pool.query(`DELETE FROM record_assignees WHERE record_id=$1 AND user_id=$2`, [id, second]);
    expect(ids(await assigneesOf(id))).toEqual([third, first]);
    await assign(id, second);
    expect(ids(await assigneesOf(id))).toEqual([third, first, second]);
  });

  it('пачкой по нескольким записям порядок внутри каждой тот же', SLOW, async () => {
    const a = await task();
    const b = await task();
    // Вперемешку: общий номер растёт по всей таблице, а не по записи.
    await assign(a, second);
    await assign(b, third);
    await assign(a, first);
    await assign(b, second);
    const many = await assigneesOfMany([a, b]);
    expect(ids(of(many, a))).toEqual([second, first]);
    expect(ids(of(many, b))).toEqual([third, second]);
  });

  it('наблюдатель стоит в общем порядке назначения и роль у него своя', SLOW, async () => {
    const id = await task();
    await assign(id, third, 'auditor');
    await assign(id, first);
    const list = await assigneesOf(id);
    expect(ids(list)).toEqual([third, first]);
    expect(list.map((a) => a.role)).toEqual(['auditor', 'assignee']);
  });
});
