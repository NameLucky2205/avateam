import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { boardCards, createBoard } from '../src/dev/boards.js';
import { createTestTask, testActorId } from './task-fixture.js';

const MARK = `SUBTASKTRASH${Date.now()}`;
const SLOW = { timeout: 60000 };

afterAll(async () => {
  await pool.query('DELETE FROM records WHERE title LIKE $1', [`${MARK}%`]);
  await pool.query('DELETE FROM boards WHERE name LIKE $1', [`${MARK}%`]);
});

describe('подзадачи из Корзины не входят в карточку доски (#60310)', () => {
  it('три удалённых перед живой не занимают превью; восстановление возвращает счётчики', SLOW, async () => {
    const acc = await accountId();
    const actor = await testActorId();
    const board = await createBoard({ name: MARK }, actor);
    const parent = await createTestTask(`${MARK}parent`) as { id: number };
    const column = (await pool.query('SELECT id FROM board_columns WHERE board_id=$1 ORDER BY id LIMIT 1', [board.id])).rows[0].id;
    await pool.query(
      'INSERT INTO record_locations(account_id,record_id,board_id,column_id) VALUES($1,$2,$3,$4)',
      [acc, parent.id, board.id, column]
    );
    const done = (await pool.query(
      `SELECT s.id FROM statuses s JOIN object_types t ON t.status_set_id=s.status_set_id
       WHERE t.account_id=$1 AND t.key='task' AND NOT s.active ORDER BY s.id LIMIT 1`, [acc]
    )).rows[0].id;
    const children: number[] = [];
    for (let i = 0; i < 4; i++) {
      const child = await createTestTask(`${MARK}child${i}`) as { id: number };
      children.push(child.id);
      await pool.query('UPDATE records SET parent_id=$1 WHERE id=$2', [parent.id, child.id]);
    }
    await pool.query('UPDATE records SET status_id=$1 WHERE id=ANY($2::bigint[])', [done, [children[0], children[3]]]);
    await pool.query('UPDATE records SET deleted_at=now() WHERE id=ANY($1::bigint[])', [children.slice(0, 3)]);
    let card = (await boardCards(board.id)).find(c => c.id === parent.id)!;
    expect(card.subtasks).toBe(1);
    expect(card.subtasksDone).toBe(1);
    expect(card.subtaskPreview.map(c => c.id)).toEqual([children[3]]);

    // Возвращаем одну завершённую и одну открытую подзадачу.
    await pool.query('UPDATE records SET deleted_at=NULL WHERE id=ANY($1::bigint[])', [children.slice(0, 2)]);
    card = (await boardCards(board.id)).find(c => c.id === parent.id)!;
    expect(card.subtasks).toBe(3);
    expect(card.subtasksDone).toBe(2);
    expect(card.subtaskPreview.map(c => c.id)).toEqual([children[0], children[1], children[3]]);

    await pool.query('UPDATE records SET deleted_at=now() WHERE parent_id=$1', [parent.id]);
    card = (await boardCards(board.id)).find(c => c.id === parent.id)!;
    expect(card.subtasks).toBe(0);
    expect(card.subtasksDone).toBe(0);
    expect(card.subtaskPreview).toEqual([]);
  });
});
