// GitLab #129 (P1, QA 19.10.2026): наблюдатель (только чтение) создал
// подзадачу в чужой задаче — сервер проверял только право создать тип и
// видимость родителя, а у родителя в ленте появлялось «добавил подзадачу».
// Подзадача, перенос под родителя, описание и связь — правка чужой записи:
// их вправе делать те же, кто вправе менять запись (record-rights.ts).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { addAssignee, createRecord, updateRecord } from '../src/records.js';
import { addLink, deleteLink } from '../src/links.js';
import { TEST_DUE_AT, testActorId } from './task-fixture.js';

const SLOW = { timeout: 60000 };
const MARK = `SUBRIGHTS${Date.now()}`;
const users: number[] = [];
const records: number[] = [];
let acc = 0;
let boss = 0;
let worker = 0;
let watcher = 0;
let adminWatcher = 0;
let parent = 0;

async function person(login: string, role: 'member' | 'admin' = 'member'): Promise<number> {
  const id = Number((await pool.query(
    `INSERT INTO users (account_id, login, name, role) VALUES ($1, $2, $2, $3) RETURNING id`,
    [acc, `${MARK}-${login}`, role]
  )).rows[0].id);
  users.push(id);
  return id;
}

async function ownTask(actor: number, title: string): Promise<number> {
  const id = Number((await createRecord({
    objectTypeKey: 'task', title: `${MARK} ${title}`, data: {}, assigneeIds: [actor], dueAt: TEST_DUE_AT,
  }, actor)).id);
  records.push(id);
  return id;
}

async function subtaskBy(actor: number, title: string): Promise<number> {
  const id = Number((await createRecord({
    objectTypeKey: 'task', title: `${MARK} ${title}`, data: {}, parentId: parent, assigneeIds: [actor], dueAt: TEST_DUE_AT,
  }, actor)).id);
  records.push(id);
  return id;
}

async function childrenOf(id: number): Promise<number> {
  return Number((await pool.query('SELECT count(*)::int AS n FROM records WHERE parent_id = $1', [id])).rows[0].n);
}

beforeAll(async () => {
  acc = await accountId();
  boss = await testActorId();
  worker = await person('worker');
  watcher = await person('watcher');
  adminWatcher = await person('admin-watcher', 'admin');
  parent = Number((await createRecord({
    objectTypeKey: 'task', title: `${MARK} родитель`, data: {}, assigneeIds: [worker], dueAt: TEST_DUE_AT,
  }, boss)).id);
  records.push(parent);
  await addAssignee(parent, watcher, 'auditor', boss);
  await addAssignee(parent, adminWatcher, 'auditor', boss);
}, 60000);

afterAll(async () => {
  await pool.query('DELETE FROM record_links WHERE from_id = ANY($1::bigint[]) OR to_id = ANY($1::bigint[])', [records]);
  await pool.query('UPDATE records SET parent_id = NULL WHERE parent_id = ANY($1::bigint[])', [records]);
  await pool.query('DELETE FROM notifications WHERE record_id = ANY($1::bigint[])', [records]);
  await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[]) OR title LIKE $2', [records, `${MARK}%`]);
  await pool.query('UPDATE domain_events SET actor_id = NULL WHERE actor_id = ANY($1::bigint[])', [users]);
  await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
  await pool.end();
}, 60000);

describe('подзадача — правка родителя (GitLab #129)', () => {
  it('наблюдатель родителя подзадачу не заводит: 403 «только чтение», у родителя ничего не появилось', SLOW, async () => {
    const before = await childrenOf(parent);
    await expect(subtaskBy(watcher, 'подзадача наблюдателя'))
      .rejects.toMatchObject({ status: 403, message: expect.stringContaining('наблюдатель') });
    expect(await childrenOf(parent)).toBe(before);
    const feed = (await pool.query(
      `SELECT 1 FROM record_actions WHERE record_id = $1 AND payload->>'kind' = 'child' AND author_id = $2`,
      [parent, watcher]
    )).rows;
    expect(feed).toHaveLength(0);
  });

  it('наблюдатель-администратор — тоже только читает', SLOW, async () => {
    await expect(subtaskBy(adminWatcher, 'подзадача админа-наблюдателя')).rejects.toMatchObject({ status: 403 });
  });

  it('исполнитель родителя заводит подзадачу, и она видна в ленте родителя', SLOW, async () => {
    const child = await subtaskBy(worker, 'подзадача исполнителя');
    const feed = (await pool.query(
      `SELECT text FROM record_actions WHERE record_id = $1 AND payload->>'childId' = $2`, [parent, String(child)]
    )).rows;
    expect(feed).toHaveLength(1);
  });

  it('постановщик (здесь — владелец аккаунта) заводит подзадачу', SLOW, async () => {
    await expect(subtaskBy(boss, 'подзадача постановщика')).resolves.toBeGreaterThan(0);
  });

  it('свою задачу наблюдатель под чужую не переносит; исполнитель — переносит', SLOW, async () => {
    const mine = await ownTask(watcher, 'своя задача наблюдателя');
    await expect(updateRecord(mine, { parentId: parent }, watcher)).rejects.toMatchObject({ status: 403 });
    expect((await pool.query('SELECT parent_id FROM records WHERE id = $1', [mine])).rows[0].parent_id).toBeNull();

    const workers = await ownTask(worker, 'своя задача исполнителя');
    await updateRecord(workers, { parentId: parent }, worker);
    expect(Number((await pool.query('SELECT parent_id FROM records WHERE id = $1', [workers])).rows[0].parent_id)).toBe(parent);
  });

  it('тот же родитель, присланный формой повторно, — не перенос и не отказ', SLOW, async () => {
    const child = await subtaskBy(boss, 'подзадача, которую правит исполнитель');
    await addAssignee(child, watcher, 'assignee', boss);
    // watcher — исполнитель подзадачи, но наблюдатель родителя: правка подзадачи
    // с тем же parentId должна пройти, иначе форма карточки сломается.
    await expect(updateRecord(child, { title: `${MARK} переименована`, parentId: parent }, watcher)).resolves.toBeTruthy();
  });

  it('вынуть подзадачу из чужого родителя исполнитель подзадачи не может — это правка состава родителя', SLOW, async () => {
    const child = await subtaskBy(boss, 'подзадача, которую хотят вынуть');
    await addAssignee(child, watcher, 'assignee', boss);
    await expect(updateRecord(child, { parentId: null }, watcher)).rejects.toMatchObject({ status: 403 });
    expect(Number((await pool.query('SELECT parent_id FROM records WHERE id = $1', [child])).rows[0].parent_id)).toBe(parent);
  });
});

describe('связь с чужой записью (GitLab #129)', () => {
  it('наблюдатель цели связь не добавляет и не снимает; исполнитель — может', SLOW, async () => {
    const mine = await ownTask(watcher, 'источник связи');
    const viewerOf = (userId: number) => ({ userId, role: 'member' as const, isStaff: true });
    await expect(addLink(mine, parent, 'rel', viewerOf(watcher))).rejects.toMatchObject({ status: 403 });

    const workers = await ownTask(worker, 'источник связи исполнителя');
    const links = await addLink(workers, parent, 'rel', viewerOf(worker));
    const link = links.find((l) => l.otherId === parent && l.id > 0);
    expect(link).toBeTruthy();

    // Наблюдатель цели снять чужую связь тоже не может.
    await addAssignee(workers, watcher, 'participant', worker);
    await expect(deleteLink(link!.id, viewerOf(watcher))).rejects.toMatchObject({ status: 403 });
  });
});
