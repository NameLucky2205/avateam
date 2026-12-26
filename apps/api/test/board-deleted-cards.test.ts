import { afterAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { boardCards, listBoards } from '../src/dev/boards.js';
import { deleteRecord, type Viewer } from '../src/records.js';

/**
 * Удалённая задача исчезает с доски.
 *
 * Регресс, приехавший вместе с мягким удалением 13.09.2026. Раньше deleteRecord
 * делал физический DELETE, и строка record_locations уходила каскадом — карточка
 * пропадала с доски сама. Теперь удаление только помечает deleted_at, а
 * размещение остаётся жить до зачистки через 30 дней.
 *
 * Наружу это вылезло жалобой человека (жучок №54): «При удалении задачи карточка
 * остаётся. Запросы не идут, говорит запись не найдена. Но на доске карточка
 * есть» — GET /api/records/59986 отвечал 404, потому что getRecord удалённые уже
 * не отдаёт, а доска её всё ещё рисовала.
 *
 * Проверяем оба места: выдачу карточек доски и счётчик на плитке доски.
 */
const MARK = `BOARDDEL-${Date.now()}`;
const SLOW = { timeout: 60000 };
const OWNER: Viewer = { userId: 1, role: 'owner', isStaff: true };

const recordIds: number[] = [];
const boardIds: number[] = [];

describe('доска не показывает удалённые задачи', () => {
  it('карточка уходит из выдачи и из счётчика после удаления', SLOW, async () => {
    const acc = await accountId();
    const taskType = (await pool.query(
      `SELECT id FROM object_types WHERE account_id=$1 AND base='task' ORDER BY id LIMIT 1`, [acc]
    )).rows[0].id as number;

    const boardId = (await pool.query(
      `INSERT INTO boards (account_id, name, kind) VALUES ($1,$2,'standard') RETURNING id`,
      [acc, `${MARK} доска`]
    )).rows[0].id as number;
    boardIds.push(boardId);

    const columnId = (await pool.query(
      `INSERT INTO board_columns (account_id, board_id, name, position) VALUES ($1,$2,'Бэклог',0) RETURNING id`,
      [acc, boardId]
    )).rows[0].id as number;

    // Две задачи на доске: одну удалим, вторая остаётся контрольной — иначе
    // «ноль карточек» прошло бы и при поломке, отсекающей вообще всё.
    const ids: number[] = [];
    for (const n of [1, 2]) {
      const id = (await pool.query(
        `INSERT INTO records (account_id, object_type_id, title, author_id) VALUES ($1,$2,$3,1) RETURNING id`,
        [acc, taskType, `${MARK} задача ${n}`]
      )).rows[0].id as number;
      recordIds.push(id); ids.push(id);
      await pool.query(
        `INSERT INTO record_locations (account_id, record_id, board_id, column_id) VALUES ($1,$2,$3,$4)`,
        [acc, id, boardId, columnId]
      );
    }
    const [doomed, kept] = ids as [number, number];

    const before = await boardCards(boardId);
    expect(before.map((c) => c.id).sort(), 'обе задачи на доске до удаления').toEqual([doomed, kept].sort());

    await deleteRecord(doomed, OWNER);

    const after = await boardCards(boardId);
    expect(after.map((c) => c.id), 'удалённая задача с доски исчезает').toEqual([kept]);

    // Размещение при этом остаётся в базе — его уберёт зачистка Корзины, а не
    // удаление. Именно поэтому фильтровать надо в выборке, а не надеяться на FK.
    const placements = (await pool.query(
      'SELECT count(*)::int AS n FROM record_locations WHERE board_id=$1', [boardId]
    )).rows[0].n as number;
    expect(placements, 'строка размещения переживает мягкое удаление').toBe(2);

    const board = (await listBoards()).find((b) => b.id === boardId);
    expect(board?.cardCount, 'счётчик доски считает только живые карточки').toBe(1);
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
