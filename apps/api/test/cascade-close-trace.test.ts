import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { createRecord, setStatus } from '../src/records.js';
import { TEST_DUE_AT, testActorId } from './task-fixture.js';

/**
 * GitLab #116: подзадачу, закрытую вместе с родителем, в ленте не отличить от
 * закрытой по делу — там только «сменил статус». Смена статуса с cascadeFrom
 * пишет «закрыта вместе с родительской #N»; чужой cascadeFrom — отказ.
 */
const SLOW = { timeout: 60000 };
const MARK = `CASCADE-${Date.now()}`;
let actorId: number;

async function task(title: string, parentId?: number): Promise<number> {
  const rec = await createRecord({
    objectTypeKey: 'task', title: `${MARK} ${title}`, assigneeIds: [actorId], dueAt: TEST_DUE_AT, data: {},
    ...(parentId ? { parentId } : {}),
  }, actorId) as { id: number };
  return Number(rec.id);
}

async function cascadeLines(recordId: number): Promise<string[]> {
  return (await pool.query(
    `SELECT text FROM record_actions WHERE record_id = $1 AND payload->>'kind' = 'cascade' ORDER BY id`, [recordId],
  )).rows.map((r) => String(r.text));
}

beforeAll(async () => { actorId = await testActorId(); }, SLOW.timeout);
afterAll(async () => {
  await pool.query(`UPDATE records SET parent_id = NULL WHERE title LIKE $1 || '%'`, [MARK]);
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
}, SLOW.timeout);

describe('след каскадного закрытия', () => {
  it('подзадача, закрытая вместе с родителем, помнит это в ленте', async () => {
    const parent = await task('родитель');
    const child = await task('подзадача', parent);
    await setStatus(child, 'done', actorId, { cascadeFrom: parent });
    expect(await cascadeLines(child)).toEqual([`закрыта вместе с родительской #${parent} «${MARK} родитель»`]);
  }, SLOW.timeout);

  it('статус не сменился — строки нет', async () => {
    const parent = await task('родитель 2');
    const child = await task('уже закрыта', parent);
    await setStatus(child, 'done', actorId);
    await setStatus(child, 'done', actorId, { cascadeFrom: parent });
    expect(await cascadeLines(child)).toEqual([]);
  }, SLOW.timeout);

  it('cascadeFrom не родитель — отказ 400, статус не меняется', async () => {
    const stranger = await task('чужая');
    const child = await task('подзадача 3', await task('настоящий родитель'));
    await expect(setStatus(child, 'done', actorId, { cascadeFrom: stranger })).rejects.toMatchObject({ status: 400 });
    const st = (await pool.query(
      'SELECT s.key FROM records r JOIN statuses s ON s.id = r.status_id WHERE r.id = $1', [child],
    )).rows[0].key;
    expect(st).not.toBe('done');
  }, SLOW.timeout);
});
