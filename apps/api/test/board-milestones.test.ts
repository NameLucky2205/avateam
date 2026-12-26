import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { createBoard, listBoards, updateBoard } from '../src/dev/boards.js';
import { testActorId } from './task-fixture.js';

/**
 * Вид доски «Вехи» (жучок №245, задача 61707): доска, где каждая карточка —
 * веха, а её задачи — подзадачи. Вид хранится в boards.kind, как спринт.
 */
const MARK = `MILESTONES${Date.now()}`;
const SLOW = { timeout: 60000 };

afterAll(async () => {
  await pool.query('DELETE FROM boards WHERE name LIKE $1', [`${MARK}%`]);
});

describe('доска «Вехи»', () => {
  it('создаётся с видом milestones и без дат спринта', SLOW, async () => {
    const actor = await testActorId();
    const board = await createBoard({ name: `${MARK} вехи`, kind: 'milestones' }, actor);
    expect(board.kind).toBe('milestones');
    expect(board.startsOn).toBeNull();
    expect(board.columns.length).toBeGreaterThan(0);
    const listed = (await listBoards()).find((b) => b.id === board.id);
    expect(listed?.kind).toBe('milestones');
  });

  it('обычную доску можно перевести в «Вехи» и обратно', SLOW, async () => {
    const actor = await testActorId();
    const board = await createBoard({ name: `${MARK} постоянная` }, actor);
    expect(board.kind).toBe('standard');
    expect((await updateBoard(board.id, { kind: 'milestones' })).kind).toBe('milestones');
    expect((await updateBoard(board.id, { kind: 'standard' })).kind).toBe('standard');
  });

  it('неизвестный вид база не принимает', SLOW, async () => {
    const actor = await testActorId();
    await expect(createBoard({ name: `${MARK} мусор`, kind: 'roadmap' as never }, actor)).rejects.toThrow();
  });
});
