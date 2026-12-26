import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { assertMayChangeTask, createRecord, recordVisibleTo } from '../src/records.js';
import { testActorId } from './task-fixture.js';

/**
 * Менять задачу вправе администратор, постановщик и исполнитель — и на путях
 * мимо updateRecord: статус, перенос по доске, MCP (аудит 16.10.2026).
 */
const SLOW = { timeout: 60000 };
const MARK = `RIGHTS${Date.now()}`;
const users: number[] = [];
const records: number[] = [];
let acc = 0;
let assignee = 0;
let stranger = 0;
let task = 0;
let deal = 0;

async function member(login: string): Promise<number> {
  const id = Number((await pool.query(
    `INSERT INTO users (account_id, login, name, role) VALUES ($1, $2, $2, 'member') RETURNING id`, [acc, `${MARK}-${login}`]
  )).rows[0].id);
  users.push(id);
  return id;
}

beforeAll(async () => {
  acc = await accountId();
  const admin = await testActorId();
  assignee = await member('assignee');
  stranger = await member('stranger');
  // Посторонний видит общую командную запись, но не является её постановщиком
  // или исполнителем: тест проверяет именно отказ правки 403, а не приватность.
  await pool.query(`INSERT INTO team_members(team_id,user_id) SELECT id,$2 FROM teams WHERE account_id=$1 AND is_default LIMIT 1`, [acc, stranger]);
  task = Number((await createRecord({ objectTypeKey: 'task', title: `${MARK} задача`, assigneeIds: [assignee],
    dueAt: '2026-12-31T09:00:00Z' }, admin)).id);
  records.push(task);
  deal = Number((await createRecord({ objectTypeKey: 'deal', title: `${MARK} сделка`, data: { next_action: 'Проверить документы' }, assigneeIds: [admin] }, admin)).id);
  records.push(deal);
});

afterAll(async () => {
  await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [records]);
  await pool.query('UPDATE domain_events SET actor_id = NULL WHERE actor_id = ANY($1::bigint[])', [users]);
  await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
}, 60000);

describe('Права на изменение задачи вне updateRecord (живая база)', () => {
  it('исполнитель вправе', SLOW, async () => {
    await expect(assertMayChangeTask(task, assignee)).resolves.toBeUndefined();
  });
  it('посторонний видимый участник — 403', SLOW, async () => {
    expect(await recordVisibleTo(task, { userId: stranger, role: 'member', isStaff: true })).toBe(true);
    await expect(assertMayChangeTask(task, stranger)).rejects.toMatchObject({ status: 403 });
  });
  it('не задача — правило не применяется (права по типу)', SLOW, async () => {
    await expect(assertMayChangeTask(deal, stranger)).resolves.toBeUndefined();
  });
});
