// GitLab #133: маршруты управления досками проверяли только доступ к доске.
// Любой участник создавал и удалял доски, правил колонки, WIP, автоматизацию,
// архивировал доски (с отменой их задач) и закрывал спринты. Теперь доску
// настраивают администратор, её создатель и создатель её проекта
// (dev/board-rights.ts); работа с карточками — по правам задачи, как раньше.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createRecord, type Viewer } from '../src/records.js';
import {
  archiveBoards, closeBoard, createBoard as createBoardInAccount, createColumn, deleteBoard, deleteColumn, listBoards,
  reorderColumns, unarchiveBoards, updateBoard as updateBoardInAccount, updateColumn,
} from '../src/dev/boards.js';
import { testActorId } from './task-fixture.js';
import { withTestAccount } from './account-context.js';

const createBoard = withTestAccount(createBoardInAccount);
const updateBoard = withTestAccount(updateBoardInAccount);

const SLOW = { timeout: 60000 };
const MARK = `BOARDRIGHTS${Date.now()}`;
const users: number[] = [];
const records: number[] = [];
let acc = 0;
let admin: Viewer;
let member: Viewer;
let projectOwner: Viewer;
let project = 0;

async function person(login: string): Promise<Viewer> {
  const id = Number((await pool.query(
    `INSERT INTO users (account_id, login, name, role) VALUES ($1, $2, $2, 'member') RETURNING id`,
    [acc, `${MARK}-${login}`]
  )).rows[0].id);
  users.push(id);
  return { userId: id, role: 'member', isStaff: true };
}

async function columnsOf(boardId: number): Promise<Array<{ id: number; name: string; wipLimit: number | null }>> {
  return (await pool.query(
    'SELECT id, name, wip_limit AS "wipLimit" FROM board_columns WHERE board_id = $1 ORDER BY position, id', [boardId]
  )).rows.map((r: { id: number; name: string; wipLimit: number | null }) => ({ ...r, id: Number(r.id) }));
}

async function boardRow(id: number): Promise<{ name: string; closedAt: Date | null; archivedAt: Date | null; moveOnStatus: boolean }> {
  return (await pool.query(
    `SELECT name, closed_at AS "closedAt", archived_at AS "archivedAt", move_on_status AS "moveOnStatus"
       FROM boards WHERE id = $1`, [id]
  )).rows[0];
}

beforeAll(async () => {
  acc = await accountId();
  const ownerId = await testActorId();
  admin = { userId: ownerId, role: 'owner', isStaff: true };
  member = await person('member');
  projectOwner = await person('project-owner');
  project = Number((await createRecord({ objectTypeKey: 'project', title: `${MARK} проект`, data: {}, assigneeIds: [] }, projectOwner.userId)).id);
  records.push(project);
}, 60000);

afterAll(async () => {
  await pool.query('DELETE FROM boards WHERE name LIKE $1', [`${MARK}%`]);
  await pool.query('DELETE FROM project_access WHERE project_id = ANY($1::bigint[])', [records]);
  await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [records]);
  await pool.query('UPDATE domain_events SET actor_id = NULL WHERE actor_id = ANY($1::bigint[])', [users]);
  await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
  await pool.end();
}, 60000);

describe('создание доски', () => {
  it('рядовой участник доску без проекта не заводит (её видят все) — 403', SLOW, async () => {
    await expect(createBoard({ name: `${MARK} общая` }, member.userId, member)).rejects.toMatchObject({ status: 403 });
    expect((await pool.query('SELECT 1 FROM boards WHERE name = $1', [`${MARK} общая`])).rowCount).toBe(0);
  });

  it('в чужом проекте — 403; создатель проекта — заводит', SLOW, async () => {
    await expect(createBoard({ name: `${MARK} чужой проект`, projectId: project }, member.userId, member))
      .rejects.toMatchObject({ status: 403 });
    const own = await createBoard({ name: `${MARK} свой проект`, projectId: project }, projectOwner.userId, projectOwner);
    expect(own.canManage).toBe(true);
  });
});

describe('настройка чужой доски рядовым участником — 403 и без изменений', () => {
  it('имя, автоматизация, колонки, WIP, порядок, удаление колонки, закрытие, архив, удаление доски', SLOW, async () => {
    const board = await createBoard({ name: `${MARK} доска администратора`, kind: 'sprint' }, admin.userId, admin);
    const cols = await columnsOf(board.id);
    const listed = (await listBoards(undefined, member)).find((b) => b.id === board.id);
    expect(listed?.canManage).toBe(false);

    const denied = { status: 403 };
    await expect(updateBoard(board.id, { name: `${MARK} переименована` }, member)).rejects.toMatchObject(denied);
    await expect(updateBoard(board.id, { moveOnStatus: false }, member)).rejects.toMatchObject(denied);
    await expect(createColumn(board.id, 'Лишняя', 'active', member)).rejects.toMatchObject(denied);
    await expect(updateColumn(cols[0]!.id, { wipLimit: 1, name: 'Чужая' }, member)).rejects.toMatchObject(denied);
    await expect(reorderColumns(board.id, [...cols].reverse().map((c) => c.id), member)).rejects.toMatchObject(denied);
    await expect(deleteColumn(board.id, cols[1]!.id, null, member)).rejects.toMatchObject(denied);
    await expect(closeBoard(board.id, member.userId, null, null, member)).rejects.toMatchObject(denied);
    await expect(archiveBoards([board.id], member.userId, member)).rejects.toMatchObject(denied);
    await expect(deleteBoard(board.id, member)).rejects.toMatchObject(denied);

    expect(await columnsOf(board.id)).toEqual(cols);
    expect(await boardRow(board.id)).toMatchObject({
      name: `${MARK} доска администратора`, closedAt: null, archivedAt: null, moveOnStatus: true,
    });
  });

  it('из архива чужую доску не возвращает', SLOW, async () => {
    const board = await createBoard({ name: `${MARK} архивная` }, admin.userId, admin);
    await archiveBoards([board.id], admin.userId, admin);
    await expect(unarchiveBoards([board.id], member.userId, member)).rejects.toMatchObject({ status: 403 });
    expect((await boardRow(board.id)).closedAt).not.toBeNull();
  });
});

describe('кто настраивает', () => {
  it('создатель доски — свою, создатель проекта — доски своего проекта, администратор — любую', SLOW, async () => {
    // Свою доску участник получает, например, заведя её до правила, — создаём напрямую.
    const own = Number((await pool.query(
      `INSERT INTO boards (account_id, name, kind, created_by) VALUES ($1, $2, 'standard', $3) RETURNING id`,
      [acc, `${MARK} своя доска`, member.userId]
    )).rows[0].id);
    await pool.query(
      `INSERT INTO board_columns (account_id, board_id, name, position, stage) VALUES ($1, $2, 'Бэклог', 0, 'backlog')`,
      [acc, own]
    );
    await expect(createColumn(own, 'Готово', 'done', member)).resolves.toMatchObject({ name: 'Готово' });
    await expect(updateBoard(own, { name: `${MARK} своя доска (2)` }, member)).resolves.toMatchObject({ canManage: true });

    const inProject = await createBoard({ name: `${MARK} доска в проекте` }, admin.userId, admin);
    await updateBoard(inProject.id, { projectId: project }, admin);
    await expect(updateBoard(inProject.id, { moveOnStatus: true }, projectOwner)).resolves.toMatchObject({ moveOnStatus: true });
    await expect(updateBoard(inProject.id, { moveOnStatus: false }, member)).rejects.toMatchObject({ status: 403 });
  });

  it('создатель проекта не выносит доску в «без проекта» — её увидели бы все', SLOW, async () => {
    const board = await createBoard({ name: `${MARK} не выносить`, projectId: project }, projectOwner.userId, projectOwner);
    await expect(updateBoard(board.id, { projectId: null }, projectOwner)).rejects.toMatchObject({ status: 403 });
  });
});
