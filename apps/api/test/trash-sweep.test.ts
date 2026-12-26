import { afterAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { sweepDeletedRecords } from '../src/worker.js';

/**
 * Зачистка Корзины не должна уносить доску вместе с проектом.
 *
 * Регресс, найденный 14.09.2026. `boards.project_id` объявлен ON DELETE CASCADE,
 * а зачистка перед физическим удалением обнуляла только три self-FK на records
 * (project_id, counterparty_id, parent_id). В результате удаление проекта через
 * тридцать дней тихо уносило его доску, колонки, итоги спринта и ВСЕ размещения
 * карточек: сами карточки оставались в базе, но «нигде».
 *
 * Опасность была не теоретической: в этой же системе живёт доска на 136
 * карточек, привязанная к проекту, который предлагалось удалить.
 *
 * Доска без проекта — состояние законное (`boards.project_id` nullable, так
 * живёт «Разработка — спринт 1»), поэтому правильное поведение — отвязать.
 */
const MARK = `TRASH-${Date.now()}`;
const SLOW = { timeout: 60000 };

const recordIds: number[] = [];
const boardIds: number[] = [];

/** Тип объекта с базой project — нужен, чтобы запись была именно проектом. */
async function projectTypeId(acc: number): Promise<number> {
  const row = (await pool.query(
    `SELECT id FROM object_types WHERE account_id=$1 AND base='project' ORDER BY id LIMIT 1`,
    [acc]
  )).rows[0] as { id: number } | undefined;
  if (!row) throw new Error('в аккаунте нет типа объекта с базой project');
  return row.id;
}

async function makeRecord(acc: number, typeId: number, title: string): Promise<number> {
  const id = (await pool.query(
    `INSERT INTO records (account_id, object_type_id, title) VALUES ($1,$2,$3) RETURNING id`,
    [acc, typeId, title]
  )).rows[0].id as number;
  recordIds.push(id);
  return id;
}

describe('зачистка Корзины: доска переживает удаление своего проекта', () => {
  it('доска, колонка и размещение карточки остаются, ссылка на проект обнуляется', SLOW, async () => {
    const acc = await accountId();
    const projectType = await projectTypeId(acc);
    const taskType = (await pool.query(
      `SELECT id FROM object_types WHERE account_id=$1 AND base='task' ORDER BY id LIMIT 1`,
      [acc]
    )).rows[0].id as number;

    const projectId = await makeRecord(acc, projectType, `${MARK} проект`);
    const cardId = await makeRecord(acc, taskType, `${MARK} карточка`);

    const boardId = (await pool.query(
      `INSERT INTO boards (account_id, project_id, name, kind) VALUES ($1,$2,$3,'standard') RETURNING id`,
      [acc, projectId, `${MARK} доска`]
    )).rows[0].id as number;
    boardIds.push(boardId);

    const columnId = (await pool.query(
      `INSERT INTO board_columns (account_id, board_id, name, position) VALUES ($1,$2,'Бэклог',0) RETURNING id`,
      [acc, boardId]
    )).rows[0].id as number;

    await pool.query(
      `INSERT INTO record_locations (account_id, record_id, board_id, column_id) VALUES ($1,$2,$3,$4)`,
      [acc, cardId, boardId, columnId]
    );

    // Проект в Корзине дольше срока хранения — зачистка обязана его забрать.
    await pool.query(
      `UPDATE records SET deleted_at = now() - interval '31 days' WHERE id=$1`,
      [projectId]
    );

    await sweepDeletedRecords();

    const gone = (await pool.query('SELECT count(*)::int AS n FROM records WHERE id=$1', [projectId])).rows[0].n as number;
    expect(gone, 'проект должен быть удалён физически').toBe(0);

    const board = (await pool.query(
      'SELECT project_id AS "projectId" FROM boards WHERE id=$1', [boardId]
    )).rows[0] as { projectId: number | null } | undefined;
    expect(board, 'доска не должна исчезнуть вместе с проектом').toBeDefined();
    expect(board!.projectId, 'ссылка на удалённый проект обнуляется').toBeNull();

    const columns = (await pool.query(
      'SELECT count(*)::int AS n FROM board_columns WHERE board_id=$1', [boardId]
    )).rows[0].n as number;
    expect(columns, 'колонки доски остаются').toBe(1);

    const placements = (await pool.query(
      'SELECT count(*)::int AS n FROM record_locations WHERE board_id=$1', [boardId]
    )).rows[0].n as number;
    expect(placements, 'размещение карточки остаётся — иначе карточка окажется нигде').toBe(1);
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
