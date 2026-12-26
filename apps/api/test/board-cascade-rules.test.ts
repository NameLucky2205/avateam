import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, tx } from '../src/db.js';
import { setStatusInTransaction } from '../src/records/status.js';
import { COMPLETION_POLICY_KEY } from '../src/task-completion-policy.js';
import { accountId } from '../src/metamodel.js';
import { createBoard, moveRecord, updateBoard } from '../src/dev/boards.js';
import { createRecord, setStatus, type Viewer } from '../src/records.js';
import { OPEN_CHILDREN_CODE, setStatusClosingChildren } from '../src/records-open-children.js';
import { AUTO_CLOSE_PARENT_COMMENT } from '../src/record-cascade.js';
import { TEST_DUE_AT, testActorId } from './task-fixture.js';

/**
 * GitLab #334: единое правило автозакрытия родителя и подзадач на карточке и доске.
 */
const SLOW = { timeout: 60000 };
const MARK = `CASCADE334-${Date.now()}`;
let acc: number;
let actorId: number;
let viewer: Viewer;

async function makeTask(title: string, parentId?: number): Promise<number> {
  const rec = await createRecord({
    objectTypeKey: 'task',
    title: `${MARK} ${title}`,
    assigneeIds: [actorId],
    dueAt: TEST_DUE_AT,
    data: {},
    ...(parentId ? { parentId } : {}),
  }, actorId) as { id: number };
  return Number(rec.id);
}

async function columnByKey(boardId: number, statusKey: string): Promise<number> {
  const row = (await pool.query(
    'SELECT id FROM board_columns WHERE board_id=$1 AND status_key=$2 ORDER BY position, id LIMIT 1',
    [boardId, statusKey],
  )).rows[0] as { id: number };
  return Number(row.id);
}

async function placePrimary(recordId: number, boardId: number, columnId: number): Promise<void> {
  await pool.query(
    `INSERT INTO record_locations (account_id, record_id, board_id, column_id, is_primary)
     VALUES ($1,$2,$3,$4,TRUE)`,
    [acc, recordId, boardId, columnId],
  );
}

async function statusKeyOf(recordId: number): Promise<string> {
  const row = (await pool.query(
    'SELECT s.key FROM records r JOIN statuses s ON s.id = r.status_id WHERE r.id=$1',
    [recordId],
  )).rows[0] as { key: string };
  return row.key;
}

async function cascadeActions(recordId: number): Promise<Array<{ text: string; action: string | null }>> {
  return (await pool.query(
    `SELECT text, payload->>'action' AS action
       FROM record_actions
      WHERE record_id = $1 AND payload->>'kind' = 'cascade'
      ORDER BY id`,
    [recordId],
  )).rows as Array<{ text: string; action: string | null }>;
}

beforeAll(async () => {
  acc = await accountId();
  actorId = await testActorId();
  viewer = { userId: actorId, role: 'owner', isStaff: true };
}, SLOW.timeout);

afterAll(async () => {
  await pool.query(`UPDATE records SET parent_id = NULL WHERE title LIKE $1 || '%'`, [MARK]);
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
  await pool.query(`DELETE FROM boards WHERE name LIKE $1 || '%'`, [MARK]);
}, SLOW.timeout);

describe('GitLab #334: автозакрытие родителя и подзадач на карточке и доске', () => {
  it('новая доска создаётся с autoCloseParent=false и autoCloseChildren=false; updateBoard сохраняет флаги', async () => {
    const b = await createBoard({ name: `${MARK}-defaults` }, actorId);
    expect(b.autoCloseParent).toBe(false);
    expect(b.autoCloseChildren).toBe(false);

    const updated = await updateBoard(b.id, { autoCloseParent: true, autoCloseChildren: true });
    expect(updated.autoCloseParent).toBe(true);
    expect(updated.autoCloseChildren).toBe(true);
  }, SLOW.timeout);

  it('autoCloseChildren=false (по умолчанию): закрытие родителя с открытой подзадачей требует closeChildren на карточке и на доске', async () => {
    const board = await createBoard({ name: `${MARK}-consent-off` }, actorId);
    const colNew = await columnByKey(board.id, 'new');
    const colDone = await columnByKey(board.id, 'done');
    const parent = await makeTask('parent-consent');
    const child = await makeTask('child-consent', parent);
    await placePrimary(parent, board.id, colNew);

    await expect(setStatusClosingChildren(parent, 'done', viewer)).rejects.toMatchObject({
      status: 409,
      code: OPEN_CHILDREN_CODE,
    });
    await expect(moveRecord(parent, colDone, actorId, undefined, undefined, viewer)).rejects.toMatchObject({
      status: 409,
      code: OPEN_CHILDREN_CODE,
    });
    expect(await statusKeyOf(parent)).toBe('new');
    expect(await statusKeyOf(child)).toBe('new');
  }, SLOW.timeout);

  it('autoCloseChildren=true: закрытие родителя из карточки закрывает подзадачи без closeChildren и пишет след каскада', async () => {
    const board = await createBoard({ name: `${MARK}-auto-ch-card`, autoCloseChildren: true }, actorId);
    const colNew = await columnByKey(board.id, 'new');
    const parent = await makeTask('parent-auto-card');
    const child1 = await makeTask('child1-auto-card', parent);
    const child2 = await makeTask('child2-auto-card', parent);
    await placePrimary(parent, board.id, colNew);

    await setStatusClosingChildren(parent, 'done', viewer);

    expect(await statusKeyOf(parent)).toBe('done');
    expect(await statusKeyOf(child1)).toBe('done');
    expect(await statusKeyOf(child2)).toBe('done');
    expect((await cascadeActions(child1)).some((a) => a.action === 'closed_with_parent')).toBe(true);
    expect((await cascadeActions(child2)).some((a) => a.action === 'closed_with_parent')).toBe(true);
  }, SLOW.timeout);

  it('autoCloseChildren=true: перетаскивание родителя в Готово на доске закрывает подзадачи без closeChildren', async () => {
    const board = await createBoard({ name: `${MARK}-auto-ch-board`, autoCloseChildren: true }, actorId);
    const colNew = await columnByKey(board.id, 'new');
    const colDone = await columnByKey(board.id, 'done');
    const parent = await makeTask('parent-auto-board');
    const child = await makeTask('child-auto-board', parent);
    await placePrimary(parent, board.id, colNew);

    const moved = await moveRecord(parent, colDone, actorId, undefined, undefined, viewer);
    expect(moved.statusChanged).toBe(true);
    expect(await statusKeyOf(parent)).toBe('done');
    expect(await statusKeyOf(child)).toBe('done');
    expect((await cascadeActions(child)).some((a) => a.action === 'closed_with_parent')).toBe(true);
  }, SLOW.timeout);

  it('autoCloseParent=true: закрытие последней подзадачи через setStatus закрывает родителя и пишет пояснение в ленту', async () => {
    const board = await createBoard({ name: `${MARK}-auto-p-card`, autoCloseParent: true }, actorId);
    const colNew = await columnByKey(board.id, 'new');
    const parent = await makeTask('parent-auto-p-card');
    const child1 = await makeTask('child1-auto-p-card', parent);
    const child2 = await makeTask('child2-auto-p-card', parent);
    await placePrimary(parent, board.id, colNew);

    // Первая подзадача закрыта, вторая открыта → родитель ещё открыт.
    await setStatus(child1, 'done', actorId);
    expect(await statusKeyOf(parent)).toBe('new');

    // Последняя открытая подзадача закрыта → родитель закрывается автоматически.
    await setStatus(child2, 'done', actorId);
    expect(await statusKeyOf(parent)).toBe('done');
    expect(await cascadeActions(parent)).toEqual([
      { text: AUTO_CLOSE_PARENT_COMMENT, action: 'auto_closed_parent' },
    ]);
  }, SLOW.timeout);

  it('незавершённый обязательный чек-лист оставляет родителя открытым, а подзадача завершается', async () => {
    const board = await createBoard({ name: `${MARK}-checklist`, autoCloseParent: true }, actorId);
    const parent = await makeTask('parent-checklist');
    const child = await makeTask('child-checklist', parent);
    await placePrimary(parent, board.id, await columnByKey(board.id, 'new'));

    // Временное правило должно быть видно только в этой транзакции.
    const rollback = new Error('test rollback');
    await expect(tx(async (c) => {
      await c.query(`INSERT INTO account_settings(account_id, key, value) VALUES ($1, $2, $3::jsonb)
        ON CONFLICT(account_id, key) DO UPDATE SET value = EXCLUDED.value`,
      [acc, COMPLETION_POLICY_KEY, JSON.stringify({ types: { task: { children: 'confirm', checklist: 'block' } } })]);
      await c.query(`UPDATE records SET data = $2::jsonb WHERE id = $1`,
        [parent, JSON.stringify({ checklist: [{ text: 'Сверить акт', done: false }] })]);
      await setStatusInTransaction(c, child, 'done', actorId);
      const statuses = (await c.query(`SELECT r.id, s.key FROM records r JOIN statuses s ON s.id = r.status_id
        WHERE r.id IN ($1, $2) ORDER BY r.id`, [parent, child])).rows;
      expect(statuses.map((row) => [Number(row.id), row.key])).toEqual([[parent, 'new'], [child, 'done']]);
      throw rollback;
    })).rejects.toBe(rollback);
  }, SLOW.timeout);

  it('autoCloseParent=true: закрытие последней подзадачи перетаскиванием на доске закрывает родителя', async () => {
    const board = await createBoard({ name: `${MARK}-auto-p-board`, autoCloseParent: true }, actorId);
    const colNew = await columnByKey(board.id, 'new');
    const colDone = await columnByKey(board.id, 'done');
    const parent = await makeTask('parent-auto-p-board');
    const child = await makeTask('child-auto-p-board', parent);
    await placePrimary(parent, board.id, colNew);
    await placePrimary(child, board.id, colNew);

    await moveRecord(child, colDone, actorId, undefined, undefined, viewer);

    expect(await statusKeyOf(child)).toBe('done');
    expect(await statusKeyOf(parent)).toBe('done');
    expect(await cascadeActions(parent)).toEqual([
      { text: AUTO_CLOSE_PARENT_COMMENT, action: 'auto_closed_parent' },
    ]);
  }, SLOW.timeout);

  it('autoCloseParent=true: если все подзадачи отменены (0 done), родитель НЕ закрывается автоматически', async () => {
    const board = await createBoard({ name: `${MARK}-auto-p-cancel`, autoCloseParent: true }, actorId);
    const colNew = await columnByKey(board.id, 'new');
    const parent = await makeTask('parent-cancel-only');
    const child = await makeTask('child-cancel-only', parent);
    await placePrimary(parent, board.id, colNew);

    await setStatus(child, 'cancelled', actorId);
    expect(await statusKeyOf(parent)).toBe('new');
  }, SLOW.timeout);

  it('оба правила включены одновременно: закрытие родителя не вызывает зацикливание и не пишет auto_closed_parent', async () => {
    const board = await createBoard(
      { name: `${MARK}-both-rules`, autoCloseParent: true, autoCloseChildren: true },
      actorId,
    );
    const colNew = await columnByKey(board.id, 'new');
    const parent = await makeTask('parent-both');
    const child = await makeTask('child-both', parent);
    await placePrimary(parent, board.id, colNew);

    await setStatusClosingChildren(parent, 'done', viewer);

    expect(await statusKeyOf(parent)).toBe('done');
    expect(await statusKeyOf(child)).toBe('done');
    expect(await cascadeActions(parent)).toEqual([]);
    expect((await cascadeActions(child)).some((a) => a.action === 'closed_with_parent')).toBe(true);
  }, SLOW.timeout);
});
