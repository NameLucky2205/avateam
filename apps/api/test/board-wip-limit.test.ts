import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { createBoard, createCardInColumn, moveRecord } from '../src/dev/boards.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * GitLab #107 (жучок №149): WIP-лимит колонки соблюдается при переносе
 * человеком — 409 wip_limit без согласия, с согласием (overWip) кладём.
 */
const MARK = `WIP-${Date.now()}`;
const SLOW = { timeout: 60000 };
let actorId: number;
let boardId: number;
let full: number;
let other: number;

async function task(note: string): Promise<number> {
  return Number(((await createTestTask(`${MARK} ${note}`)) as { id: number }).id);
}

async function cardsIn(columnId: number): Promise<number> {
  return Number((await pool.query('SELECT count(*)::int AS n FROM record_locations WHERE column_id = $1', [columnId])).rows[0].n);
}

beforeAll(async () => {
  actorId = await testActorId();
  const board = await createBoard({ name: `${MARK}-доска` }, actorId);
  boardId = board.id;
  const cols = (await pool.query(
    `SELECT id FROM board_columns WHERE board_id = $1 AND status_key = 'in_progress' ORDER BY position, id`, [boardId],
  )).rows;
  full = Number(cols[0].id);
  other = Number((await pool.query(
    `SELECT id FROM board_columns WHERE board_id = $1 AND id <> $2 ORDER BY position, id LIMIT 1`, [boardId, full],
  )).rows[0].id);
  await pool.query('UPDATE board_columns SET wip_limit = 1 WHERE id = $1', [full]);
}, SLOW.timeout);

afterAll(async () => {
  await pool.query('DELETE FROM boards WHERE id = $1', [boardId]);
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
}, SLOW.timeout);

describe('WIP-лимит колонки', () => {
  it('в полную колонку без согласия — 409 wip_limit, карточка остаётся на месте', async () => {
    const first = await task('первая');
    await moveRecord(first, full, actorId, undefined, undefined, undefined, { checkWip: true });
    const second = await task('вторая');
    await moveRecord(second, other, actorId);
    await expect(moveRecord(second, full, actorId, undefined, undefined, undefined, { checkWip: true }))
      .rejects.toMatchObject({ status: 409, code: 'wip_limit' });
    expect(await cardsIn(full)).toBe(1);

    // С согласием — кладём сверх предела.
    await moveRecord(second, full, actorId, undefined, undefined, undefined, { checkWip: true, overWip: true });
    expect(await cardsIn(full)).toBe(2);

    // Перестановка внутри своей колонки — не перенос в неё, лимит не мешает.
    await expect(moveRecord(first, full, actorId, 5, undefined, undefined, { checkWip: true })).resolves.toBeDefined();
  }, SLOW.timeout);

  it('быстрое добавление в полную колонку — 409 до создания задачи; с согласием — создаётся', async () => {
    const before = Number((await pool.query(`SELECT count(*)::int AS n FROM records WHERE title = $1`, [`${MARK} быстрая`])).rows[0].n);
    await expect(createCardInColumn({ columnId: full, title: `${MARK} быстрая` }, actorId))
      .rejects.toMatchObject({ status: 409, code: 'wip_limit' });
    const after = Number((await pool.query(`SELECT count(*)::int AS n FROM records WHERE title = $1`, [`${MARK} быстрая`])).rows[0].n);
    expect(after).toBe(before);
    const created = await createCardInColumn({ columnId: full, title: `${MARK} быстрая`, overWip: true }, actorId);
    expect(created.recordId).toBeGreaterThan(0);
  }, SLOW.timeout);

  it('системный перенос (без checkWip) лимит не проверяет', async () => {
    const third = await task('третья');
    await expect(moveRecord(third, full, actorId)).resolves.toBeDefined();
  }, SLOW.timeout);
});
