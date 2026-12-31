// Интеграционные тесты отчётов разработки на реальной PostgreSQL (#782, #783):
//   - #782: отчёт «На мне» (developerReport) учитывает задачу на нескольких досках один раз,
//     предпочитая рабочую доску и игнорируя архивные доски и выполненные на главной доске задачи;
//   - #783: отчёт руководителя по доске (managerReport) учитывает очки задачи, закрытой сменой
//     статуса (st.active = false), одинаково с doneCards и executiveReport.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import { createRecord, setStatus, type Viewer } from '../records.js';
import { createBoard, deleteBoard, moveRecord } from './boards.js';
import { developerReport, executiveReport, managerReport } from './reports.js';

const SLOW = { timeout: 60_000 };
const run = <T>(fn: () => Promise<T>): Promise<T> => runWithAccount(1, fn);

describe('dev/reports (#782, #783) на реальной PostgreSQL', () => {
  const tag = `rep-782-783-${Date.now()}`;
  const users: number[] = [];
  const projects: number[] = [];
  const boards: number[] = [];
  const records: number[] = [];
  let owner: Viewer;
  let dev: Viewer;
  let projectId: number;

  beforeAll(() => run(async () => {
    const boss = (await pool.query<{ id: string }>(
      `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`,
    )).rows[0]!;
    owner = { userId: Number(boss.id), role: 'owner', isStaff: true };

    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO users (account_id, login, name, surname, role, status, kind)
       VALUES (1, $1, 'Тест', 'Разработчик', 'member', 'active', 'staff') RETURNING id`,
      [`${tag}-dev`],
    );
    const devId = Number(rows[0]!.id);
    users.push(devId);
    dev = { userId: devId, role: 'member', isStaff: true };

    const proj = await createRecord(
      { objectTypeKey: 'project', title: `Проект отчётов ${tag}`, data: {}, assigneeIds: [owner.userId, dev.userId] },
      owner.userId,
    );
    projectId = Number(proj.id);
    projects.push(projectId);
    await pool.query(
      `INSERT INTO project_access (project_id, account_id, owner_id, mode) VALUES ($1, 1, $2, 'all')
       ON CONFLICT (project_id) DO UPDATE SET mode = 'all'`,
      [projectId, owner.userId],
    );
  }), SLOW.timeout);

  afterAll(() => run(async () => {
    if (records.length) {
      await pool.query('DELETE FROM record_locations WHERE record_id = ANY($1::bigint[])', [records]);
      await pool.query('DELETE FROM record_assignees WHERE record_id = ANY($1::bigint[])', [records]);
      await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [records]);
      await pool.query('DELETE FROM records WHERE account_id = 1 AND id = ANY($1::bigint[])', [records]);
    }
    if (boards.length) {
      await pool.query('DELETE FROM board_results WHERE board_id = ANY($1::bigint[])', [boards]);
      await pool.query('DELETE FROM record_locations WHERE board_id = ANY($1::bigint[])', [boards]);
      await pool.query('DELETE FROM boards WHERE account_id = 1 AND id = ANY($1::bigint[])', [boards]);
    }
    if (projects.length) {
      await pool.query('DELETE FROM project_access WHERE project_id = ANY($1::bigint[])', [projects]);
      await pool.query('DELETE FROM record_assignees WHERE record_id = ANY($1::bigint[])', [projects]);
      await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [projects]);
      await pool.query('DELETE FROM records WHERE account_id = 1 AND id = ANY($1::bigint[])', [projects]);
    }
    if (users.length) {
      await pool.query('DELETE FROM outbox WHERE event_id IN (SELECT id FROM domain_events WHERE actor_id = ANY($1::bigint[]))', [users]);
      await pool.query('DELETE FROM domain_events WHERE actor_id = ANY($1::bigint[])', [users]);
      await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
    }
  }), SLOW.timeout);

  async function makeBoard(name: string, kind: 'standard' | 'milestones') {
    const b = await createBoard({ name: `${name} ${tag}`, kind, projectId }, owner.userId, owner);
    boards.push(b.id);
    return b;
  }

  async function makeTask(
    title: string,
    opts: { estimate?: number; dueAt?: string | null; statusKey?: string } = {},
  ): Promise<number> {
    const rec = await createRecord(
      {
        objectTypeKey: 'task',
        title: `${title} ${tag}`,
        statusKey: opts.statusKey ?? 'in_progress',
        projectId,
        dueAt: opts.dueAt ?? null,
        data: { _dev: true, ...(opts.estimate != null ? { estimate: String(opts.estimate) } : {}) },
        assigneeIds: [dev.userId],
      },
      owner.userId,
    );
    const id = Number(rec.id);
    records.push(id);
    return id;
  }

  it('#782: developerReport учитывает задачу на рабочей доске и доске релизов ровно один раз', () => run(async () => {
    const workBoard = await makeBoard('Рабочая 782', 'standard');
    const releaseBoard = await makeBoard('Релиз 782', 'milestones');
    const archivedBoard = await makeBoard('Архивная 782', 'standard');

    const workActiveCol = workBoard.columns.find((c) => c.stage === 'active') ?? workBoard.columns[0]!;
    const workDoneCol = workBoard.columns.find((c) => c.stage === 'done') ?? workBoard.columns[workBoard.columns.length - 1]!;
    const relActiveCol = releaseBoard.columns.find((c) => c.stage === 'active') ?? releaseBoard.columns[0]!;
    const archivedActiveCol = archivedBoard.columns.find((c) => c.stage === 'active') ?? archivedBoard.columns[0]!;

    const yesterday = new Date(Date.now() - 48 * 3600_000).toISOString();
    const taskMulti = await makeTask('На двух досках', { estimate: 5, dueAt: yesterday });
    await moveRecord(taskMulti, workActiveCol.id, owner.userId, 1, undefined, owner);

    // 1. Замеряем показатели, когда задача только на рабочей доске.
    const before = await developerReport(dev.userId, dev);
    expect(before.cards.filter((c) => Number(c.id) === taskMulti)).toHaveLength(1);
    expect(before.points).toBe(5);
    expect(before.overdue).toBe(1);
    expect(before.inProgress).toBe(1);

    // 2. Дополнительно ставим ту же задачу на доску релизов (активная колонка).
    await moveRecord(taskMulti, relActiveCol.id, owner.userId, 1, undefined, owner);

    // 3. Также проверяем, что задача на архивной доске не попадает в отчёт,
    // а задача в «Готово» на рабочей доске не всплывает через доску релиза.
    const taskArchived = await makeTask('На архивной доске', { estimate: 8 });
    await moveRecord(taskArchived, archivedActiveCol.id, owner.userId, 1, undefined, owner);
    await deleteBoard(archivedBoard.id, owner);

    const taskDoneOnWork = await makeTask('Готова на рабочей', { estimate: 3 });
    await pool.query('UPDATE board_columns SET status_key = NULL WHERE id = $1', [workDoneCol.id]);
    await moveRecord(taskDoneOnWork, workDoneCol.id, owner.userId, 1, undefined, owner);
    await moveRecord(taskDoneOnWork, relActiveCol.id, owner.userId, 2, undefined, owner);

    const after = await developerReport(dev.userId, dev);
    expect(after.cards.map((c) => Number(c.id))).toEqual([taskMulti]);
    expect(Number(after.cards[0]!.boardId)).toBe(workBoard.id);
    expect(after.points).toBe(5);
    expect(after.overdue).toBe(1);
    expect(after.inProgress).toBe(1);
  }), SLOW.timeout);

  it('#783: managerReport учитывает donePoints для задачи, закрытой сменой статуса без переноса в колонку «Готово»', () => run(async () => {
    const board = await makeBoard('Доска 783', 'standard');
    const activeCol = board.columns.find((c) => c.stage === 'active') ?? board.columns[0]!;

    // Отключаем автоматический перенос карточки при смене статуса.
    await pool.query(
      `UPDATE boards SET move_on_status = false WHERE id = $1`,
      [board.id],
    );

    const closedByStatus = await makeTask('Закрыта статусом', { estimate: 5, statusKey: 'in_progress' });
    const stillOpen = await makeTask('Ещё в работе', { estimate: 3, statusKey: 'in_progress' });
    await moveRecord(closedByStatus, activeCol.id, owner.userId, 1, undefined, owner);
    await moveRecord(stillOpen, activeCol.id, owner.userId, 2, undefined, owner);

    // Закрываем первую задачу сменой статуса на 'done' — карточка остаётся в колонке «В работе».
    await setStatus(closedByStatus, 'done', owner.userId, { role: 'owner' });

    const locCol = (await pool.query<{ column_id: string }>(
      `SELECT column_id FROM record_locations WHERE record_id = $1 AND board_id = $2`,
      [closedByStatus, board.id],
    )).rows[0]!;
    expect(Number(locCol.column_id)).toBe(activeCol.id);

    const mgr = await managerReport(board.id, owner);
    const devLoad = mgr.load.find((l) => Number(l.userId) === dev.userId);
    expect(devLoad).toBeDefined();
    expect(devLoad!.cards).toBe(2);
    expect(devLoad!.doneCards).toBe(1);
    expect(Number(devLoad!.points)).toBe(8);
    expect(Number(devLoad!.donePoints)).toBe(5);

    // Совпадает со сводкой руководства (executiveReport).
    const exec = await executiveReport(owner);
    const execBoard = exec.find((b) => Number(b.id) === board.id);
    expect(execBoard).toBeDefined();
    expect(execBoard!.doneCards).toBe(1);
    expect(Number(execBoard!.donePoints)).toBe(5);
    expect(Number(execBoard!.totalPoints)).toBe(8);
  }), SLOW.timeout);
});
