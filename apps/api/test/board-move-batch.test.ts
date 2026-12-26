import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createBoard } from '../src/dev/boards.js';
import { enableMoveOnStatusBatch } from '../src/dev/board-move-batch.js';
import { setStatus, type Viewer } from '../src/records.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * GitLab #336: move_on_status включён по умолчанию у новых досок + массовое
 * включение для существующих досок с dry-run отчётом «что переедет».
 */
const SLOW = { timeout: 60000 };
const MARK = `MOVE336-${Date.now()}`;
let acc: number;
let actorId: number;
let adminViewer: Viewer;

async function columnByKey(boardId: number, statusKey: string): Promise<{ id: number; name: string }> {
  const row = (await pool.query(
    'SELECT id, name FROM board_columns WHERE board_id=$1 AND status_key=$2 ORDER BY position, id LIMIT 1',
    [boardId, statusKey],
  )).rows[0] as { id: number; name: string };
  return { id: Number(row.id), name: String(row.name) };
}

async function place(recordId: number, boardId: number, columnId: number): Promise<void> {
  await pool.query(
    `INSERT INTO record_locations (account_id, record_id, board_id, column_id, is_primary)
     VALUES ($1,$2,$3,$4,TRUE)`,
    [acc, recordId, boardId, columnId],
  );
}

async function columnOf(recordId: number, boardId: number): Promise<number> {
  const row = (await pool.query(
    'SELECT column_id FROM record_locations WHERE record_id=$1 AND board_id=$2',
    [recordId, boardId],
  )).rows[0] as { column_id: number };
  return Number(row.column_id);
}

beforeAll(async () => {
  acc = await accountId();
  actorId = await testActorId();
  adminViewer = { userId: actorId, role: 'owner', isStaff: true };
}, SLOW.timeout);

afterAll(async () => {
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
  await pool.query(`DELETE FROM boards WHERE name LIKE $1 || '%'`, [MARK]);
}, SLOW.timeout);

describe('GitLab #336: move_on_status по умолчанию и массовое включение с предпросмотром', () => {
  it('новая доска рождается с moveOnStatus=true', async () => {
    const b = await createBoard({ name: `${MARK}-new-default` }, actorId);
    expect(b.moveOnStatus).toBe(true);
  }, SLOW.timeout);

  it('dryRun=true показывает точный отчёт переездов без изменения БД, а dryRun=false включает move_on_status и двигает карточки', async () => {
    const legacyOff = await createBoard({ name: `${MARK}-legacy-off`, moveOnStatus: false }, actorId);
    const alreadyOn = await createBoard({ name: `${MARK}-already-on`, moveOnStatus: true }, actorId);

    const colNew = await columnByKey(legacyOff.id, 'new');
    const colInProgress = await columnByKey(legacyOff.id, 'in_progress');
    const colDone = await columnByKey(legacyOff.id, 'done');

    const mismatched = (await createTestTask(`${MARK}-mismatched`)) as { id: number };
    const matched = (await createTestTask(`${MARK}-matched`)) as { id: number };
    await place(mismatched.id, legacyOff.id, colNew.id);
    await place(matched.id, legacyOff.id, colInProgress.id);

    // Пока move_on_status=false, закрытие mismatched оставляет её в «Бэклоге».
    await setStatus(mismatched.id, 'done', actorId);
    await setStatus(matched.id, 'in_progress', actorId);
    expect(await columnOf(mismatched.id, legacyOff.id)).toBe(colNew.id);

    // 1. Предпросмотр (dryRun: true)
    const preview = await enableMoveOnStatusBatch(adminViewer, {
      boardIds: [legacyOff.id, alreadyOn.id],
      dryRun: true,
    });
    expect(preview.dryRun).toBe(true);
    expect(preview.totalBoards).toBe(1);
    expect(preview.totalMoves).toBe(1);
    expect(preview.boards).toEqual([
      {
        boardId: legacyOff.id,
        boardName: `${MARK}-legacy-off`,
        moves: [
          {
            recordId: mismatched.id,
            title: `${MARK}-mismatched`,
            statusKey: 'done',
            fromColumnId: colNew.id,
            fromColumnName: colNew.name,
            toColumnId: colDone.id,
            toColumnName: colDone.name,
          },
        ],
      },
    ]);

    // После dryRun ничего в базе не изменилось.
    const flagBefore = (await pool.query('SELECT move_on_status FROM boards WHERE id=$1', [legacyOff.id])).rows[0].move_on_status;
    expect(flagBefore).toBe(false);
    expect(await columnOf(mismatched.id, legacyOff.id)).toBe(colNew.id);

    // 2. Применение (dryRun: false)
    const applied = await enableMoveOnStatusBatch(adminViewer, {
      boardIds: [legacyOff.id, alreadyOn.id],
      dryRun: false,
    });
    expect(applied.dryRun).toBe(false);
    expect(applied.totalBoards).toBe(1);
    expect(applied.totalMoves).toBe(1);
    expect(applied.boards[0]?.moves[0]?.toColumnId).toBe(colDone.id);

    const flagAfter = (await pool.query('SELECT move_on_status FROM boards WHERE id=$1', [legacyOff.id])).rows[0].move_on_status;
    expect(flagAfter).toBe(true);
    expect(await columnOf(mismatched.id, legacyOff.id)).toBe(colDone.id);
    expect(await columnOf(matched.id, legacyOff.id)).toBe(colInProgress.id);

    // 3. Повторный dryRun — уже 0 досок к переводу.
    const secondPreview = await enableMoveOnStatusBatch(adminViewer, {
      boardIds: [legacyOff.id, alreadyOn.id],
      dryRun: true,
    });
    expect(secondPreview.totalBoards).toBe(0);
    expect(secondPreview.totalMoves).toBe(0);
  }, SLOW.timeout);
});
