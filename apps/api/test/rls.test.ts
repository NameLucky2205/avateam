import { afterAll, describe, it, expect } from 'vitest';
import { pool, bypassQuery, runWithAccount } from '../src/db.js';

/**
 * RLS-изоляция multi-tenant (миграции 0036/0037/0043). Приложение подключается
 * ролью avateam_app (NOSUPERUSER/NOBYPASSRLS) → политика account_isolation реально
 * применяется: видны ТОЛЬКО строки своего аккаунта.
 *
 * Setup (создание второго аккаунта и записей) идёт под СУПЕРПОЛЬЗОВАТЕЛЕМ
 * (bypassQuery — обходит RLS). Проверки — через app-пул в контексте конкретного
 * аккаунта: runWithAccount(acc, …) кладёт acc в ALS, а pool.query ставит
 * SET app.current_account на соединение. Это тест №1 по ценности (изоляция арендаторов).
 */
const MARK = `RLS-${Date.now()}`;

interface Seeded {
  accA: number;
  accB: number;
  recA: number;
  recB: number;
}

/** Создаёт (через bypass) второй аккаунт + по одному типу/записи в каждом аккаунте. */
async function seed(): Promise<Seeded> {
  const accA = (await bypassQuery('SELECT id FROM accounts ORDER BY id LIMIT 1')).rows[0].id as number;
  const accB = (
    await bypassQuery(`INSERT INTO accounts (name) VALUES ($1) RETURNING id`, [`${MARK}-accB`])
  ).rows[0].id as number;

  const mkOt = async (acc: number, key: string): Promise<number> =>
    (
      await bypassQuery(
        `INSERT INTO object_types (account_id, key, name, base) VALUES ($1,$2,$3,'task') RETURNING id`,
        [acc, key, key]
      )
    ).rows[0].id as number;
  const otA = await mkOt(accA, `${MARK}_a`);
  const otB = await mkOt(accB, `${MARK}_b`);

  const mkRec = async (acc: number, ot: number, title: string): Promise<number> =>
    (
      await bypassQuery(
        `INSERT INTO records (account_id, object_type_id, title) VALUES ($1,$2,$3) RETURNING id`,
        [acc, ot, title]
      )
    ).rows[0].id as number;
  const recA = await mkRec(accA, otA, `${MARK}-recA`);
  const recB = await mkRec(accB, otB, `${MARK}-recB`);
  return { accA, accB, recA, recB };
}

let s: Seeded;

describe('RLS: изоляция записей между аккаунтами', () => {
  it('запись аккаунта B не видна из контекста A, но видна из контекста B', async () => {
    s = await seed();

    const fromA = await runWithAccount(s.accA, () =>
      pool.query('SELECT id FROM records WHERE id=$1', [s.recB])
    );
    expect(fromA.rowCount).toBe(0); // RLS скрывает чужую строку

    const fromB = await runWithAccount(s.accB, () =>
      pool.query('SELECT id FROM records WHERE id=$1', [s.recB])
    );
    expect(fromB.rowCount).toBe(1); // свой аккаунт — строка видна
  });

  it('обратное направление: запись аккаунта A не видна из контекста B', async () => {
    const fromB = await runWithAccount(s.accB, () =>
      pool.query('SELECT id FROM records WHERE id=$1', [s.recA])
    );
    expect(fromB.rowCount).toBe(0);

    const fromA = await runWithAccount(s.accA, () =>
      pool.query('SELECT id FROM records WHERE id=$1', [s.recA])
    );
    expect(fromA.rowCount).toBe(1);
  });

  it('агрегат COUNT в контексте B тоже под RLS — не считает записи A', async () => {
    const cnt = await runWithAccount(s.accB, () =>
      pool.query(`SELECT count(*)::int AS n FROM records WHERE title LIKE $1 || '%'`, [MARK])
    );
    // Из двух наших MARK-записей в контексте B видна только recB.
    expect(cnt.rows[0].n).toBe(1);
  });
});

afterAll(async () => {
  // Cleanup под bypass (records → object_types → accounts). Каждый шаг отдельно.
  try {
    await bypassQuery(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
  } catch {
    /* ignore */
  }
  try {
    await bypassQuery(`DELETE FROM object_types WHERE key LIKE $1 || '%'`, [MARK]);
  } catch {
    /* ignore */
  }
  try {
    await bypassQuery(`DELETE FROM accounts WHERE name LIKE $1 || '%'`, [MARK]);
  } catch {
    /* ignore */
  }
  await pool.end();
});
