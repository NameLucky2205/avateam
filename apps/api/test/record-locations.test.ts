import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createBoard } from '../src/dev/boards.js';
import { getRecord } from '../src/records.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * Карточка знает все доски задачи, а не только первичную.
 *
 * Жучок №79 (задача №60672, 16.10.2026), Сергей: «в карточке задачи видно, что
 * доска у задачи Релиз версии 3.3.0 - Dogma в то время как задача находится на
 * доске Релиз версии X.X.X». Задача стояла на обеих; карточка показывала
 * только первичное размещение.
 */
const MARK = `LOCS-${Date.now()}`;
let acc: number;
let actorId: number;

async function firstColumn(boardId: number): Promise<number> {
  const r = await pool.query('SELECT id FROM board_columns WHERE board_id=$1 ORDER BY position, id LIMIT 1', [boardId]);
  return Number(r.rows[0].id);
}

async function putOn(boardId: number, recordId: number, primary: boolean): Promise<void> {
  await pool.query(
    `INSERT INTO record_locations (account_id, record_id, board_id, column_id, is_primary)
     VALUES ($1,$2,$3,$4,$5)`,
    [acc, recordId, boardId, await firstColumn(boardId), primary]
  );
}

beforeAll(async () => {
  acc = await accountId();
  actorId = await testActorId();
});

afterAll(async () => {
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
  await pool.query(`DELETE FROM boards WHERE name LIKE $1 || '%'`, [MARK]);
});

describe('размещения задачи в карточке', () => {
  it('задача на двух досках: карточка получает обе, первичную первой', async () => {
    const dogma = await createBoard({ name: `${MARK} Релиз версии 3.3.0 - Dogma` }, actorId);
    const xxx = await createBoard({ name: `${MARK} Релиз версии X.X.X` }, actorId);
    const task = (await createTestTask(`${MARK}-two`)) as { id: number };
    await putOn(dogma.id, task.id, true);
    await putOn(xxx.id, task.id, false);

    const rec = await getRecord(task.id);

    expect(rec.boardId, 'первичное размещение — как раньше').toBe(dogma.id);
    expect(rec.locations.map((l: { boardId: number }) => l.boardId)).toEqual([dogma.id, xxx.id]);
    expect(rec.locations[1]).toMatchObject({ boardName: `${MARK} Релиз версии X.X.X`, isPrimary: false, columnName: 'Бэклог' });
  });

  it('архивная доска в размещения не попадает', async () => {
    const live = await createBoard({ name: `${MARK} живая` }, actorId);
    const old = await createBoard({ name: `${MARK} архивная` }, actorId);
    const task = (await createTestTask(`${MARK}-archived`)) as { id: number };
    await putOn(live.id, task.id, true);
    await putOn(old.id, task.id, false);
    await pool.query('UPDATE boards SET archived_at = now() WHERE id = $1', [old.id]);

    const rec = await getRecord(task.id);

    expect(rec.locations.map((l: { boardId: number }) => l.boardId)).toEqual([live.id]);
  });
});
