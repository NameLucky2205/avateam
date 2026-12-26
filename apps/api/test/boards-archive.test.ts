import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { archiveBoards, createBoard } from '../src/dev/boards.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * Архивация досок переводит их задачи в статус «Отменена» (ключ cancelled).
 *
 * Регресс: состав статусов задаёт пользователь в «Настройке», и если ключа
 * cancelled в наборе нет, подзапрос target пуст, а `(SELECT id FROM target)`
 * даёт NULL. Закрытие доски ОБНУЛЯЛО статус всем задачам доски и их
 * подзадачам, а в журнал уходило 'to': null. Проверяем, что в этом случае
 * задачи не трогаются вовсе.
 */
const MARK = `BOARD-${Date.now()}`;
let acc: number;
let actorId: number;

/** Положить запись на доску (первая колонка доски). */
async function putOnBoard(boardId: number, recordId: number): Promise<void> {
  const col = (await pool.query(
    `SELECT id FROM board_columns WHERE board_id=$1 ORDER BY position, id LIMIT 1`,
    [boardId]
  )).rows[0] as { id: number } | undefined;
  if (!col) throw new Error('у доски нет колонок — сид досок изменился');
  await pool.query(
    `INSERT INTO record_locations (account_id, record_id, board_id, column_id, is_primary)
     VALUES ($1,$2,$3,$4,TRUE)`,
    [acc, recordId, boardId, col.id]
  );
}

async function statusKeyOf(recordId: number): Promise<string | null> {
  const r = await pool.query(
    `SELECT s.key FROM records r LEFT JOIN statuses s ON s.id = r.status_id WHERE r.id=$1`,
    [recordId]
  );
  return (r.rows[0]?.key as string | undefined) ?? null;
}

/** id статуса задач по ключу (набор статусов типа «Задача»). */
async function taskStatusId(key: string): Promise<number | null> {
  const r = await pool.query(
    `SELECT s.id FROM statuses s
       JOIN status_sets ss ON ss.id = s.status_set_id
       JOIN object_types t ON t.status_set_id = ss.id
      WHERE t.account_id=$1 AND t.key='task' AND s.key=$2`,
    [acc, key]
  );
  return (r.rows[0]?.id as number | undefined) ?? null;
}

beforeAll(async () => {
  acc = await accountId();
  actorId = await testActorId();
});

afterAll(async () => {
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
  await pool.query(`DELETE FROM boards WHERE name LIKE $1 || '%'`, [MARK]);
});

describe('архивация досок', () => {
  it('со статусом cancelled: задача доски уходит в «Отменена»', async () => {
    const board = await createBoard({ name: `${MARK}-ok` }, actorId);
    const task = (await createTestTask(`${MARK}-task-ok`)) as { id: number };
    await putOnBoard(board.id, task.id);

    const res = await archiveBoards([board.id], actorId);

    expect(res.boards).toBe(1);
    expect(res.tasks).toBe(1);
    expect(await statusKeyOf(task.id)).toBe('cancelled');
  });

  it('БЕЗ статуса cancelled: статус задачи не обнуляется, доска всё равно закрыта', async () => {
    // Уводим ключ в сторону — как если бы набор статусов перенастроили.
    const cancelledId = await taskStatusId('cancelled');
    expect(cancelledId).not.toBeNull();
    await pool.query(`UPDATE statuses SET key='archived_tmp' WHERE id=$1`, [cancelledId]);

    try {
      const board = await createBoard({ name: `${MARK}-nokey` }, actorId);
      const task = (await createTestTask(`${MARK}-task-nokey`)) as { id: number };
      await putOnBoard(board.id, task.id);
      const before = await statusKeyOf(task.id);

      const res = await archiveBoards([board.id], actorId);

      expect(res.boards).toBe(1);
      expect(res.tasks).toBe(0);                    // переводить было некуда
      expect(await statusKeyOf(task.id)).toBe(before); // и статус остался прежним
      expect(await statusKeyOf(task.id)).not.toBeNull();
    } finally {
      await pool.query(`UPDATE statuses SET key='cancelled' WHERE id=$1`, [cancelledId]);
    }
  });
});
