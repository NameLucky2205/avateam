import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createBoard, moveRecord, removeCard } from '../src/dev/boards.js';
import { setStatus } from '../src/records.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * Доска не переоткрывает закрытую задачу и не меняет ей проект молча.
 *
 * Жучки №148 и №158 (QA, 17.10.2026): «Добавить существующую задачу» поставила
 * выполненную #60732 в Backlog доски 5 — задача стала «Новой»; «Снять с доски»
 * статус не вернула, а проект «Проектный офис» проставила, и в ленте об этом
 * не было ни строки.
 */
const MARK = `CLOSEDADD-${Date.now()}`;
const SLOW = { timeout: 60000 };
let acc: number;
let actorId: number;

async function column(boardId: number, statusKey: string): Promise<number> {
  const r = await pool.query(
    'SELECT id FROM board_columns WHERE board_id=$1 AND status_key=$2 ORDER BY position, id LIMIT 1',
    [boardId, statusKey]
  );
  return Number(r.rows[0].id);
}

async function statusOf(recordId: number): Promise<string> {
  const r = await pool.query(
    'SELECT s.key FROM records r JOIN statuses s ON s.id = r.status_id WHERE r.id=$1', [recordId]
  );
  return String(r.rows[0].key);
}

async function projectOf(recordId: number): Promise<number | null> {
  const r = await pool.query('SELECT project_id FROM records WHERE id=$1', [recordId]);
  return r.rows[0].project_id == null ? null : Number(r.rows[0].project_id);
}

async function doneTask(note: string): Promise<number> {
  const task = (await createTestTask(`${MARK} ${note}`)) as { id: number };
  await setStatus(task.id, 'done', actorId);
  return task.id;
}

/** Проект прямо в базе: видимость — строкой project_access, как её пишет createProjectVisibility. */
async function project(mode: 'all' | 'private'): Promise<number> {
  const id = (await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id)
     SELECT $1, id, $2, $3 FROM object_types WHERE account_id=$1 AND key='project' LIMIT 1
     RETURNING id`,
    [acc, `${MARK} проект ${mode}`, actorId]
  )).rows[0].id as number;
  await pool.query(
    'INSERT INTO project_access(project_id, account_id, owner_id, mode) VALUES ($1,$2,$3,$4)',
    [id, acc, actorId, mode]
  );
  return Number(id);
}

beforeAll(async () => {
  acc = await accountId();
  actorId = await testActorId();
});

afterAll(async () => {
  await pool.query(`DELETE FROM boards WHERE name LIKE $1 || '%'`, [MARK]);
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
});

describe('закрытая задача на новой доске', () => {
  it('в «Бэклог» без согласия — отказ 409, задача остаётся выполненной и вне доски', SLOW, async () => {
    const board = await createBoard({ name: `${MARK}-backlog` }, actorId);
    const id = await doneTask('в бэклог');

    await expect(moveRecord(id, await column(board.id, 'new'), actorId)).rejects.toMatchObject({
      status: 409, message: expect.stringContaining('«Готово»'),
    });

    expect(await statusOf(id)).toBe('done');
    const placed = await pool.query('SELECT 1 FROM record_locations WHERE record_id=$1', [id]);
    expect(placed.rowCount).toBe(0);
  });

  it('в «Готово» — встаёт, статус «Выполнена» не меняется', SLOW, async () => {
    const board = await createBoard({ name: `${MARK}-done` }, actorId);
    const id = await doneTask('в готово');

    await moveRecord(id, await column(board.id, 'done'), actorId);

    expect(await statusOf(id)).toBe('done');
  });

  it('с явным согласием — встаёт в «Бэклог» и возвращается в работу', SLOW, async () => {
    const board = await createBoard({ name: `${MARK}-reopen` }, actorId);
    const id = await doneTask('вернуть');

    await moveRecord(id, await column(board.id, 'new'), actorId, undefined, undefined, undefined, { reopen: true });

    expect(await statusOf(id)).toBe('new');
  });
});

describe('снятие с доски и проект задачи', () => {
  it('доска публичного проекта: проект задаче не проставляется', SLOW, async () => {
    const board = await createBoard({ name: `${MARK}-public`, projectId: await project('all') }, actorId);
    const task = (await createTestTask(`${MARK} публичная`)) as { id: number };
    await moveRecord(task.id, await column(board.id, 'new'), actorId);

    const res = await removeCard(board.id, task.id, actorId);

    expect(res).toEqual({ removed: true, keptProject: null });
    expect(await projectOf(task.id)).toBeNull();
  });

  it('доска закрытого проекта: проект остаётся за задачей и это видно в ленте', SLOW, async () => {
    const projectId = await project('private');
    const board = await createBoard({ name: `${MARK}-private`, projectId }, actorId);
    const task = (await createTestTask(`${MARK} закрытая`)) as { id: number };
    await moveRecord(task.id, await column(board.id, 'new'), actorId);

    const res = await removeCard(board.id, task.id, actorId);

    expect(res.keptProject?.id).toBe(projectId);
    expect(await projectOf(task.id)).toBe(projectId);
    const feed = await pool.query(
      `SELECT payload FROM record_actions WHERE record_id=$1 AND type='field_change' ORDER BY id DESC LIMIT 1`,
      [task.id]
    );
    expect(feed.rows[0]?.payload.changes[0]).toMatchObject({ key: 'projectId', label: 'Проект', old: null });
  });
});
