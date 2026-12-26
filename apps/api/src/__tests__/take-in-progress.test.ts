// Жучок №130: задачу переводили в «В работе» без исполнителя, и она не
// попадала ни в чьи «Мои задачи» и KPI. Теперь исполнителем становится тот,
// кто перевёл, — кроме переходов без человека и клиентов. С 21.10.2026 —
// и в «Разработке» (решение владельца, миграция 0211).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { setStatus } from '../records.js';

const MARK = `TAKEWORK${Date.now()}`;
const SLOW = { timeout: 60000 };
const users: number[] = [];
const records: number[] = [];
let staff = 0;
let client = 0;

async function task(data: Record<string, unknown> = {}, assignee?: number): Promise<number> {
  const acc = await accountId();
  const row = (await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id, data, status_id, due_at)
     SELECT $1, ot.id, $2, $3, $4::jsonb,
            (SELECT s.id FROM statuses s WHERE s.status_set_id = ot.status_set_id AND s.key = 'new'), now() + interval '1 day'
       FROM object_types ot WHERE ot.account_id = $1 AND ot.key = 'task'
     RETURNING id`,
    [acc, `${MARK} задача`, staff, JSON.stringify(data)]
  )).rows[0] as { id: number };
  records.push(row.id);
  if (assignee) {
    await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,'assignee')`, [row.id, assignee]);
  }
  return row.id;
}

async function assigneesOf(id: number): Promise<number[]> {
  return (await pool.query(
    `SELECT user_id AS id FROM record_assignees WHERE record_id=$1 AND role='assignee' ORDER BY user_id`, [id]
  )).rows.map((r: { id: number }) => Number(r.id));
}

beforeAll(async () => {
  const acc = await accountId();
  staff = (await pool.query(
    `INSERT INTO users (account_id, login, name) VALUES ($1,$2,'Сергей') RETURNING id`, [acc, `${MARK}staff`]
  )).rows[0].id;
  client = (await pool.query(
    // is_staff — производное от kind (0067): задаётся только через kind.
    `INSERT INTO users (account_id, login, name, kind, role) VALUES ($1,$2,'Клиент','client','member') RETURNING id`,
    [acc, `${MARK}client`]
  )).rows[0].id;
  users.push(staff, client);
}, 60000);

afterAll(async () => {
  if (records.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [records]);
  // Смены статуса от имени тестовых людей остались в журнале событий — как в
  // test/task-change-rights.test.ts, отвязываем их, иначе пользователя не удалить.
  if (users.length) await pool.query('UPDATE domain_events SET actor_id = NULL WHERE actor_id = ANY($1::bigint[])', [users]);
  if (users.length) await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
  await pool.end();
}, 60000);

describe('«В работе» без исполнителя', () => {
  it('исполнителем становится тот, кто перевёл, и это видно в ленте', SLOW, async () => {
    const id = await task();
    await setStatus(id, 'in_progress', staff);
    expect(await assigneesOf(id)).toEqual([staff]);
    const log = (await pool.query(
      `SELECT text FROM record_actions WHERE record_id=$1 AND type='system' AND payload->>'reason'='took_in_progress'`, [id]
    )).rows;
    expect(log).toHaveLength(1);
  });

  it('исполнитель уже есть — состав не меняется', SLOW, async () => {
    const other = (await pool.query(
      `INSERT INTO users (account_id, login, name) VALUES ($1,$2,'Пётр') RETURNING id`, [await accountId(), `${MARK}other`]
    )).rows[0].id as number;
    users.push(other);
    const id = await task({}, other);
    await setStatus(id, 'in_progress', staff);
    expect(await assigneesOf(id)).toEqual([other]);
  });

  it('задача «Разработки» — тоже: исполнителем становится взявший в работу', SLOW, async () => {
    const dev = await task({ _dev: true });
    await setStatus(dev, 'in_progress', staff);
    expect(await assigneesOf(dev)).toEqual([staff]);
  });

  it('переход без человека, тихий и переход клиента не трогаем', SLOW, async () => {
    const system = await task();
    await setStatus(system, 'in_progress', null);
    expect(await assigneesOf(system)).toEqual([]);

    const byClient = await task();
    await pool.query('UPDATE records SET author_id=$2 WHERE id=$1', [byClient, client]);
    await setStatus(byClient, 'in_progress', client);
    expect(await assigneesOf(byClient)).toEqual([]);

    // Импорт и пакетная смена с silent переводят не «взявшего в работу».
    const silent = await task();
    await setStatus(silent, 'in_progress', staff, { silent: true });
    expect(await assigneesOf(silent)).toEqual([]);
  });
});
