import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { getFunnel, type Viewer } from '../src/records.js';
import { testActorId } from './task-fixture.js';

/**
 * Воронка: суммы и корзина (жучки №115, №120).
 *
 * Было: «1 500 000» и «1500,50» в сумме сделки не разбирались — стадия
 * показывала 0 ₽, средний чек считался «по 0 сделкам с суммой»; сделки из
 * корзины оставались в стадиях, источниках и у ответственных.
 */
const SLOW = { timeout: 60000 };
const MARK = `FNLAMT-${Date.now()}`;

let viewer: Viewer;
let accountId: number;
let typeId: number;
let typeKey: string;
let setId: number;
const statusIds = new Map<string, number>();

async function deal(statusKey: string, amount: unknown, deleted = false): Promise<void> {
  await pool.query(
    `INSERT INTO records (account_id, object_type_id, status_id, title, data, deleted_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
    [accountId, typeId, statusIds.get(statusKey), `${MARK}-${statusKey}`, JSON.stringify(amount === undefined ? {} : { amount }),
      deleted ? new Date().toISOString() : null]);
}

beforeAll(async () => {
  viewer = { userId: await testActorId(), role: 'owner', isStaff: true };
  accountId = Number((await pool.query('SELECT account_id FROM users WHERE id = $1', [viewer.userId])).rows[0].account_id);
  setId = (await pool.query(`INSERT INTO status_sets (account_id, name) VALUES ($1, $2) RETURNING id`, [accountId, `${MARK}-набор`])).rows[0].id;
  for (const [key, active, position, outcome] of [['new', true, 1, null], ['won', false, 2, 'won'], ['lost', false, 3, 'lost']] as const) {
    const row = (await pool.query(
      `INSERT INTO statuses (status_set_id, key, name, active, position, outcome) VALUES ($1, $2, $2, $3, $4, $5) RETURNING id`,
      [setId, key, active, position, outcome])).rows[0];
    statusIds.set(key, Number(row.id));
  }
  typeKey = `fnlamt_${Date.now()}`;
  typeId = (await pool.query(
    `INSERT INTO object_types (account_id, key, name, base, status_set_id) VALUES ($1, $2, $3, 'project', $4) RETURNING id`,
    [accountId, typeKey, `${MARK}-тип`, setId])).rows[0].id;

  await deal('new', '1 500 000');
  await deal('new', '1500,50');
  await deal('new', 'договорная');
  await deal('new', undefined);
  await deal('won', 1000);
  await deal('new', 999_999, true); // в корзине
}, SLOW.timeout);

afterAll(async () => {
  await pool.query('DELETE FROM records WHERE object_type_id = $1', [typeId]);
  await pool.query('DELETE FROM object_types WHERE id = $1', [typeId]);
  await pool.query('DELETE FROM status_sets WHERE id = $1', [setId]);
}, SLOW.timeout);

describe('воронка: суммы и корзина', () => {
  it('сумма с пробелами и запятой разбирается, текст суммой не считается', async () => {
    const funnel = await getFunnel(typeKey, viewer);
    const open = funnel!.byStatus.find((s) => s.statusKey === 'new')!;
    expect(open.count).toBe(4);
    expect(open.withAmount).toBe(2);
    expect(open.sum).toBeCloseTo(1_501_500.5, 2);
    expect(funnel!.pipelineSum).toBeCloseTo(1_501_500.5, 2);
  }, SLOW.timeout);

  it('сделка из корзины в воронку не попадает', async () => {
    const funnel = await getFunnel(typeKey, viewer);
    expect(funnel!.total.count).toBe(5);
    expect(funnel!.bySource.reduce((n, s) => n + s.count, 0)).toBe(5);
    expect(funnel!.byOwner.reduce((n, o) => n + o.count, 0)).toBe(5);
  }, SLOW.timeout);
});
