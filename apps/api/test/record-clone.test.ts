import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { cloneRecord, createRecord, type Viewer } from '../src/records.js';
import { testActorId } from './task-fixture.js';

/**
 * «Дублировать» (жучок №162): копия начинает с начального статуса типа, а не
 * наследует закрытый — копия проигранной сделки попадала в «проигранные»
 * отчёта по воронке. Название — с пометкой «(копия)».
 */
const SLOW = { timeout: 60000 };
const STAMP = Date.now();
const MARK = `CLONE-${STAMP}`;

let viewer: Viewer;
let accountId: number;
let typeId: number;
let setId: number;
let sourceId: number;
const statusIds = new Map<string, number>();

beforeAll(async () => {
  viewer = { userId: await testActorId(), role: 'owner', isStaff: true };
  accountId = Number((await pool.query('SELECT account_id FROM users WHERE id = $1', [viewer.userId])).rows[0].account_id);
  setId = (await pool.query(`INSERT INTO status_sets (account_id, name) VALUES ($1, $2) RETURNING id`, [accountId, `${MARK}-набор`])).rows[0].id;
  for (const [key, name, active, initial, position] of [['new', 'Новая', true, true, 1], ['lost', 'Неуспешно', false, false, 2]] as const) {
    statusIds.set(key, Number((await pool.query(
      `INSERT INTO statuses (status_set_id, key, name, active, is_initial, position) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [setId, key, name, active, initial, position])).rows[0].id));
  }
  typeId = (await pool.query(
    `INSERT INTO object_types (account_id, key, name, base, status_set_id) VALUES ($1, $2, $3, 'project', $4) RETURNING id`,
    [accountId, `clone_${STAMP}`, `${MARK}-тип`, setId])).rows[0].id;
  sourceId = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, status_id, title, data) VALUES ($1, $2, $3, $4, '{}'::jsonb) RETURNING id`,
    [accountId, typeId, statusIds.get('lost'), `${MARK} сделка`])).rows[0].id);
}, SLOW.timeout);

afterAll(async () => {
  await pool.query('DELETE FROM records WHERE object_type_id = $1', [typeId]);
  await pool.query('DELETE FROM object_types WHERE id = $1', [typeId]);
  await pool.query('DELETE FROM status_sets WHERE id = $1', [setId]);
}, SLOW.timeout);

describe('дублирование записи', () => {
  it('копия закрытой записи — в начальном статусе и с пометкой в названии', async () => {
    const copy = await cloneRecord(sourceId, viewer.userId, viewer);
    expect(copy.id).not.toBe(sourceId);
    expect(copy.statusKey).toBe('new');
    expect(copy.title).toBe(`${MARK} сделка (копия)`);
  }, SLOW.timeout);
});

/**
 * GitLab #83 (T-04): копия задачи с отмеченным пунктом и сроком в прошлом
 * рождалась «1 из 2» и просроченной.
 */
describe('дублирование задачи', () => {
  it('отметки чек-листа сняты, прошедший срок стал сегодняшним, паспорт исходной не скопирован', async () => {
    const src = await createRecord({
      objectTypeKey: 'task', title: `${MARK} задача`, assigneeIds: [viewer.userId],
      dueAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      data: { checklist: [{ text: 'первый', done: true }, { text: 'второй', done: false }], _commits: ['abc'] },
    }, viewer.userId) as { id: number };
    try {
      const copy = await cloneRecord(src.id, viewer.userId, viewer);
      expect(copy.data.checklist).toEqual([{ text: 'первый', done: false }, { text: 'второй', done: false }]);
      expect(copy.data).not.toHaveProperty('_commits');
      expect(new Date(copy.dueAt).getTime()).toBeGreaterThan(Date.now());
      await pool.query('DELETE FROM records WHERE id = $1', [copy.id]);
    } finally {
      await pool.query('DELETE FROM records WHERE id = $1', [src.id]);
    }
  }, SLOW.timeout);
});
