import { afterAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { listBoards } from '../src/dev/boards.js';

/**
 * Счётчик на плитке доски показывает остаток работы, а не число карточек.
 *
 * Жучок №56: «показывает, что в доске 8 задач, хотя логично чтобы он показывал
 * только незакрытые. Незакрытых там 0, значит и должно показываться 0». Человек
 * открывал доску, обещавшую работу, и находил там только сделанное.
 *
 * Выполненные с доски не исчезают — они видны на самой доске; меняется только
 * то, что обещает счётчик.
 */
const MARK = `BOARDCNT-${Date.now()}`;
const SLOW = { timeout: 60000 };

const recordIds: number[] = [];
const boardIds: number[] = [];

describe('счётчик задач на доске', () => {
  it('считает незакрытые: выполненные не обещают работы, запись без статуса — обещает', SLOW, async () => {
    const acc = await accountId();
    const type = (await pool.query(
      `SELECT id, status_set_id AS "statusSetId" FROM object_types
        WHERE account_id=$1 AND base='task' AND status_set_id IS NOT NULL ORDER BY id LIMIT 1`,
      [acc]
    )).rows[0] as { id: number; statusSetId: number };
    const taskType = Number(type.id);

    // Статусы берём настоящие: active у них задаёт пользователь в «Настройке»,
    // и завязываться на ключ 'done' нельзя — важен именно признак активности.
    const statuses = (await pool.query(
      `SELECT id, active FROM statuses WHERE status_set_id=$1`, [type.statusSetId]
    )).rows as Array<{ id: number; active: boolean }>;
    const live = statuses.find((s) => s.active);
    const closed = statuses.find((s) => !s.active);
    expect(live && closed, 'у задач есть и рабочий, и конечный статус').toBeTruthy();

    const boardId = (await pool.query(
      `INSERT INTO boards (account_id, name, kind) VALUES ($1,$2,'standard') RETURNING id`,
      [acc, `${MARK} доска`]
    )).rows[0].id as number;
    boardIds.push(boardId);

    const columnId = (await pool.query(
      `INSERT INTO board_columns (account_id, board_id, name, position) VALUES ($1,$2,'Бэклог',0) RETURNING id`,
      [acc, boardId]
    )).rows[0].id as number;

    const put = async (statusId: number | null, note: string): Promise<void> => {
      const id = (await pool.query(
        `INSERT INTO records (account_id, object_type_id, title, author_id, status_id)
         VALUES ($1,$2,$3,1,$4) RETURNING id`,
        [acc, taskType, `${MARK} ${note}`, statusId]
      )).rows[0].id as number;
      recordIds.push(id);
      await pool.query(
        `INSERT INTO record_locations (account_id, record_id, board_id, column_id) VALUES ($1,$2,$3,$4)`,
        [acc, id, boardId, columnId]
      );
    };

    await put(closed!.id, 'сделана 1');
    await put(closed!.id, 'сделана 2');
    await put(live!.id, 'в работе');
    await put(null, 'без статуса');

    const board = (await listBoards()).find((b) => b.id === boardId);
    expect(board?.cardCount, 'две выполненные не в счёте, работа и неизвестное — в счёте').toBe(2);

    const placed = (await pool.query(
      'SELECT count(*)::int AS n FROM record_locations WHERE board_id=$1', [boardId]
    )).rows[0].n as number;
    expect(placed, 'сами карточки с доски никуда не делись').toBe(4);
  });
});

afterAll(async () => {
  try {
    if (boardIds.length) await pool.query('DELETE FROM boards WHERE id = ANY($1::bigint[])', [boardIds]);
  } catch { /* ignore cleanup failure */ }
  try {
    if (recordIds.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [recordIds]);
  } catch { /* ignore cleanup failure */ }
  await pool.end();
});
