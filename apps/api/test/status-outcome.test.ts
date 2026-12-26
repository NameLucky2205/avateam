import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { getFunnel } from '../src/records.js';
import type { Viewer } from '../src/records.js';
import { testActorId } from './task-fixture.js';

/**
 * Исход статуса воронки.
 *
 * Регресс: конверсия, «выиграно/проиграно» и топ ответственных искали статусы
 * с ключами ровно 'won' и 'lost'. Ключ конструктор генерит транслитерацией
 * названия, поэтому в своей воронке «Успешно» — это uspeshno, и конверсия
 * навсегда показывала 0 %, а суммы выигранного и проигранного — нули. Молча:
 * цифры на экране есть, просто они всегда нулевые.
 *
 * Собираем ровно такую воронку — со своими ключами — и проверяем, что по
 * пометке исхода всё считается.
 */
const MARK = `OUTC-${Date.now()}`;

let viewer: Viewer;
let accountId: number;
let typeId: number;
let setId: number;
const statusIds = new Map<string, number>();

async function addStatus(
  key: string, name: string, active: boolean, position: number, outcome: string | null
): Promise<void> {
  const row = (await pool.query(
    `INSERT INTO statuses (status_set_id, key, name, active, position, outcome)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [setId, key, name, active, position, outcome]
  )).rows[0] as { id: number };
  statusIds.set(key, Number(row.id));
}

async function deal(title: string, statusKey: string, amount: number): Promise<void> {
  await pool.query(
    `INSERT INTO records (account_id, object_type_id, status_id, title, data)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [accountId, typeId, statusIds.get(statusKey), title, JSON.stringify({ amount })]
  );
}

beforeAll(async () => {
  viewer = { userId: await testActorId(), role: 'owner', isStaff: true };
  accountId = (await pool.query('SELECT id FROM accounts ORDER BY id LIMIT 1')).rows[0].id;

  setId = (await pool.query(
    `INSERT INTO status_sets (account_id, name) VALUES ($1, $2) RETURNING id`,
    [accountId, `${MARK}-набор`]
  )).rows[0].id;

  // Ровно то, что получится у человека: ключи — транслитерация русских названий.
  await addStatus('novaya', 'Новая', true, 1, null);
  await addStatus('uspeshno', 'Успешно', false, 2, 'won');
  await addStatus('neuspeshno', 'Неуспешно', false, 3, 'lost');

  typeId = (await pool.query(
    `INSERT INTO object_types (account_id, key, name, base, status_set_id)
     VALUES ($1, $2, $3, 'project', $4) RETURNING id`,
    [accountId, `${MARK}-тип`.toLowerCase().replace(/[^a-z0-9_-]/g, '_'), `${MARK}-тип`, setId]
  )).rows[0].id;

  await deal(`${MARK}-1`, 'uspeshno', 300);
  await deal(`${MARK}-2`, 'uspeshno', 700);
  await deal(`${MARK}-3`, 'neuspeshno', 500);
  await deal(`${MARK}-4`, 'novaya', 100);
});

afterAll(async () => {
  await pool.query('DELETE FROM records WHERE object_type_id = $1', [typeId]);
  await pool.query('DELETE FROM object_types WHERE id = $1', [typeId]);
  await pool.query('DELETE FROM status_sets WHERE id = $1', [setId]);
});

describe('воронка со своими ключами статусов', () => {
  it('конверсия считается по пометке исхода, а не по ключу won', async () => {
    const key = (await pool.query('SELECT key FROM object_types WHERE id = $1', [typeId])).rows[0].key;
    const funnel = await getFunnel(key, viewer);

    // Две выигранные из трёх закрытых.
    expect(funnel?.conversion).toBeCloseTo(2 / 3, 6);
    expect(funnel?.wonSum).toBe(1000);
    expect(funnel?.lostSum).toBe(500);
  });

  it('исход виден в каждой стадии — интерфейс может его показать', async () => {
    const key = (await pool.query('SELECT key FROM object_types WHERE id = $1', [typeId])).rows[0].key;
    const funnel = await getFunnel(key, viewer);

    const byKey = Object.fromEntries((funnel?.byStatus ?? []).map((s) => [s.statusKey, s.outcome]));
    expect(byKey).toEqual({ novaya: null, uspeshno: 'won', neuspeshno: 'lost' });
  });

  it('снятая пометка убирает статус из расчёта', async () => {
    await pool.query('UPDATE statuses SET outcome = NULL WHERE id = $1', [statusIds.get('uspeshno')]);
    const key = (await pool.query('SELECT key FROM object_types WHERE id = $1', [typeId])).rows[0].key;
    const funnel = await getFunnel(key, viewer);

    expect(funnel?.wonSum).toBe(0);
    expect(funnel?.conversion).toBe(0); // выигранных нет — считать нечего

    await pool.query(`UPDATE statuses SET outcome = 'won' WHERE id = $1`, [statusIds.get('uspeshno')]);
  });
});
