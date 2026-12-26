import { afterAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createColumn, listBoards, updateColumn } from '../src/dev/boards.js';

/**
 * Стадию колонки можно изменить и задать при создании.
 *
 * Жучок №55, Сергей: «На доске есть колонка готово, но не могу завершить задачу,
 * нажав на кружочек в карточке». Кружок ищет колонку по стадии `done`, а не по
 * названию, и на доске, приехавшей импортом из Weeek, все пять колонок были
 * `active` — включая названную «Готово».
 *
 * Починить это было нечем: `stage` не входил в ColumnPatch, а «+ Добавить
 * колонку» жёстко ставила `active`. Колонка, названная человеком «Готово»,
 * готовой не становилась никогда.
 */
const MARK = `STAGE-${Date.now()}`;
const SLOW = { timeout: 60000 };
const boardIds: number[] = [];

describe('стадия колонки', () => {
  it('меняется патчем и задаётся при создании', SLOW, async () => {
    const acc = await accountId();
    const boardId = (await pool.query(
      `INSERT INTO boards (account_id, name, kind) VALUES ($1,$2,'standard') RETURNING id`,
      [acc, `${MARK} доска`]
    )).rows[0].id as number;
    boardIds.push(boardId);

    // Колонка как из импорта Weeek: называется «Готово», а стадия рабочая.
    const wrong = (await pool.query(
      `INSERT INTO board_columns (account_id, board_id, name, position, stage, status_key)
       VALUES ($1,$2,'Готово',0,'active','in_progress') RETURNING id`,
      [acc, boardId]
    )).rows[0].id as number;

    const stageOf = async (id: number): Promise<string> =>
      (await pool.query('SELECT stage FROM board_columns WHERE id=$1', [id])).rows[0].stage as string;

    expect(await stageOf(wrong), 'исходно колонка «Готово» рабочая').toBe('active');

    expect(await updateColumn(wrong, { stage: 'done' }), 'патч применился').toBe(true);
    expect(await stageOf(wrong), 'стадия изменилась на done').toBe('done');

    // Кружок «выполнить» ищет колонку ровно так же — по стадии.
    const board = (await listBoards()).find((b) => b.id === boardId);
    expect(board?.columns.some((c) => c.stage === 'done'), 'доска теперь знает свою «Готово»').toBe(true);

    // Патч без stage стадию не сбрасывает: иначе смена цвета ломала бы доску.
    await updateColumn(wrong, { name: 'Готово ✓' });
    expect(await stageOf(wrong), 'стадия пережила патч имени').toBe('done');

    // Вторая половина: стадию можно задать сразу при создании колонки.
    const fresh = await createColumn(boardId, `${MARK} проверка`, 'review');
    expect(fresh.stage, 'созданная колонка получила заказанную стадию').toBe('review');

    const byDefault = await createColumn(boardId, `${MARK} без стадии`);
    expect(byDefault.stage, 'без указания остаётся рабочей — верно для большинства').toBe('active');
  });
});

afterAll(async () => {
  try {
    if (boardIds.length) await pool.query('DELETE FROM boards WHERE id = ANY($1::bigint[])', [boardIds]);
  } catch { /* ignore cleanup failure */ }
  await pool.end();
});
