import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { createBoard, createCardInColumn } from '../src/dev/boards.js';
import { createRecord } from '../src/records.js';
import { testActorId } from './task-fixture.js';

/**
 * Задача, созданная на доске без исполнителя, достаётся автору.
 *
 * Жучок №218 (QA, 19.10.2026): «Тест доска» (#160, без спринта) → «+ Задача»
 * в «Бэклоге» с пустым «— исполнитель —» → «Исполнители: не назначены».
 * Правило владельца: исполнитель обязателен, по умолчанию — автор. Срок у
 * доски без даты окончания взять неоткуда, и вручную его у задач «Разработки»
 * не требуют, — задача остаётся без срока.
 */
const MARK = `QCA-${Date.now()}`;
const SLOW = { timeout: 60000 };
let actorId: number;

async function assigneesOf(recordId: number): Promise<number[]> {
  const rows = (await pool.query(
    `SELECT user_id AS "userId" FROM record_assignees WHERE record_id=$1 AND role='assignee' ORDER BY user_id`,
    [recordId]
  )).rows as Array<{ userId: number }>;
  return rows.map((r) => Number(r.userId));
}

async function backlogOf(boardId: number): Promise<number> {
  const row = (await pool.query(
    `SELECT id FROM board_columns WHERE board_id=$1 AND stage='backlog' ORDER BY position, id LIMIT 1`, [boardId]
  )).rows[0] as { id: number } | undefined;
  expect(row, 'у новой доски есть «Бэклог»').toBeTruthy();
  return Number(row!.id);
}

async function otherUser(): Promise<number | null> {
  const row = (await pool.query(
    `SELECT id FROM users WHERE id <> $1 AND account_id = (SELECT account_id FROM users WHERE id=$1)
      ORDER BY id LIMIT 1`, [actorId]
  )).rows[0] as { id: number } | undefined;
  return row ? Number(row.id) : null;
}

beforeAll(async () => {
  actorId = await testActorId();
});

afterAll(async () => {
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
  await pool.query(`DELETE FROM boards WHERE name LIKE $1 || '%'`, [MARK]);
});

describe('жучок №218: исполнитель по умолчанию при создании на доске', () => {
  it('исполнитель не выбран — исполнителем становится автор; срока у доски без спринта нет', SLOW, async () => {
    const board = await createBoard({ name: `${MARK}-nosprint` }, actorId);

    const { recordId } = await createCardInColumn(
      { columnId: await backlogOf(board.id), title: `${MARK}-default`, assigneeIds: [] }, actorId,
    );

    expect(await assigneesOf(recordId)).toEqual([actorId]);
    const rec = (await pool.query('SELECT due_at AS "dueAt" FROM records WHERE id=$1', [recordId])).rows[0];
    expect(rec.dueAt).toBeNull();
  });

  it('исполнитель выбран — автор не подмешивается', SLOW, async () => {
    const other = await otherUser();
    if (other == null) return; // в сиде один пользователь — проверять нечего
    const board = await createBoard({ name: `${MARK}-explicit` }, actorId);

    const { recordId } = await createCardInColumn(
      { columnId: await backlogOf(board.id), title: `${MARK}-explicit`, assigneeIds: [other] }, actorId,
    );

    expect(await assigneesOf(recordId)).toEqual([other]);
  });

  it('старый клиент без списка (только assigneeId: null) — тоже автор', SLOW, async () => {
    const board = await createBoard({ name: `${MARK}-legacy` }, actorId);

    const { recordId } = await createCardInColumn(
      { columnId: await backlogOf(board.id), title: `${MARK}-legacy`, assigneeId: null }, actorId,
    );

    expect(await assigneesOf(recordId)).toEqual([actorId]);
  });

  it('доска со спринтом: срок — конец спринта, исполнитель — автор', SLOW, async () => {
    const board = await createBoard({ name: `${MARK}-sprint`, startsOn: '2030-03-01', endsOn: '2030-03-31' }, actorId);

    const { recordId } = await createCardInColumn(
      { columnId: await backlogOf(board.id), title: `${MARK}-sprint` }, actorId,
    );

    expect(await assigneesOf(recordId)).toEqual([actorId]);
    const rec = (await pool.query('SELECT due_at AS "dueAt" FROM records WHERE id=$1', [recordId])).rows[0];
    expect(rec.dueAt).not.toBeNull();
  });

  it('подзадача «Разработки» без исполнителя (createRecord) — тоже автор', SLOW, async () => {
    const rec = await createRecord({
      objectTypeKey: 'task', title: `${MARK}-sub`, data: { _dev: true }, assigneeIds: [],
    }, actorId) as { id: number };

    expect(await assigneesOf(rec.id)).toEqual([actorId]);
  });
});
