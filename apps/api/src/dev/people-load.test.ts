// Интеграционный тест данных «Люди и загрузка» на реальной PostgreSQL (GitLab #395):
// что попадает в счёт и что посторонний не видит.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import { createRecord, type Viewer } from '../records.js';
import { assignRecordsToSprint, createBoardSprint, startBoardSprint } from './board-sprints.js';
import { createBoard } from './boards.js';
import { readPeopleLoad } from './people-load.js';
import { saveProjectVisibility } from './project-access.js';

const SLOW = { timeout: 90_000 };

describe('Люди и загрузка (#395)', () => {
  const tag = `people-load-${Date.now()}`;
  const run = <T>(fn: () => Promise<T>): Promise<T> => runWithAccount(1, fn);
  const projects: number[] = [];
  let owner: Viewer;
  let mate: Viewer;
  let outsider: Viewer;
  /** Занят только в закрытом проекте: его число не меняют соседние тесты. */
  let hidden: Viewer;

  async function user(name: string, kind: 'staff' | 'client'): Promise<Viewer> {
    const row = (await pool.query<{ id: number }>(
      `INSERT INTO users (account_id, login, name, role, kind, status) VALUES (1, $1, $2, 'member', $3, 'active') RETURNING id`,
      [`${tag}-${name}`, name, kind])).rows[0]!;
    return { userId: Number(row.id), role: 'member', isStaff: kind === 'staff' };
  }

  /** Проект с доской и идущим спринтом; ids — задачи спринта. */
  async function sprint(name: string, tasks: Array<{ estimate?: number; who?: number[] }>): Promise<{ projectId: number; boardId: number; key: string; ids: number[] }> {
    const projectId = Number((await createRecord({ objectTypeKey: 'project', title: `${name} ${tag}`, data: {}, assigneeIds: [] }, owner.userId)).id);
    projects.push(projectId);
    const board = await createBoard({ name: `Доска ${tag}`, projectId }, owner.userId, owner);
    const ids: number[] = [];
    for (const t of tasks) {
      const id = Number((await createRecord({
        objectTypeKey: 'task', title: `Задача ${tag}`, statusKey: 'new', projectId, assigneeIds: t.who ?? [],
        data: { _dev: true, ...(t.estimate == null ? {} : { estimate: t.estimate }) },
      }, owner.userId)).id);
      // Без исполнителя ERP ставит автора; здесь нужна действительно ничья задача.
      if (!t.who) await pool.query('DELETE FROM record_assignees WHERE record_id = $1', [id]);
      await pool.query(
        `INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank, is_primary) VALUES (1, $1, $2, $3, $4, true)
         ON CONFLICT (record_id, board_id) DO NOTHING`, [id, board.id, board.columns[0]!.id, id]);
      ids.push(id);
    }
    const made = await createBoardSprint(board.id, owner.userId, { name: `Спринт ${tag}`, startsOn: '2026-12-07', endsOn: '2026-12-20', capacity: 20, goal: 'Проверить загрузку' }, owner);
    await assignRecordsToSprint(board.id, made.id, owner.userId, ids, owner);
    await startBoardSprint(board.id, made.id, owner.userId, owner);
    return { projectId, boardId: board.id, key: `sprint:${made.id}`, ids };
  }

  beforeAll(async () => {
    await run(async () => {
      const row = (await pool.query<{ id: number }>(
        `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`)).rows[0];
      if (!row) throw new Error('В тестовой БД не найден активный owner');
      owner = { userId: Number(row.id), role: 'owner', isStaff: true };
      mate = await user('Сотрудник', 'staff');
      outsider = await user('Клиент', 'client');
      hidden = await user('Из закрытого', 'staff');
    });
  }, SLOW.timeout);

  afterAll(async () => {
    await run(async () => {
      const recs = (await pool.query<{ id: number }>(
        'SELECT id FROM records WHERE account_id = 1 AND (project_id = ANY($1::bigint[]) OR id = ANY($1::bigint[]))', [projects])).rows.map((r) => Number(r.id));
      await pool.query('DELETE FROM dev_board_sprints WHERE account_id = 1 AND board_id IN (SELECT id FROM boards WHERE project_id = ANY($1::bigint[]))', [projects]);
      for (const table of ['dev_intake_state', 'record_locations', 'record_assignees', 'record_actions', 'record_pages']) {
        await pool.query(`DELETE FROM ${table} WHERE record_id = ANY($1::bigint[])`, [recs]);
      }
      await pool.query('DELETE FROM boards WHERE account_id = 1 AND project_id = ANY($1::bigint[])', [projects]);
      await pool.query('DELETE FROM records WHERE account_id = 1 AND id = ANY($1::bigint[]) AND NOT id = ANY($2::bigint[])', [recs, projects]);
      await pool.query('DELETE FROM records WHERE account_id = 1 AND id = ANY($1::bigint[])', [projects]);
      await pool.query('DELETE FROM users WHERE account_id = 1 AND login LIKE $1', [`${tag}-%`]);
    });
  }, SLOW.timeout);

  it('отдаёт задачи идущего спринта: оценки, ответственных и тех, кого никто не взял', () => run(async () => {
    const s = await sprint('Открытый', [{ estimate: 5, who: [mate.userId, owner.userId] }, { estimate: 3 }, {}]);
    // Текст вместо числа значит «без оценки» и не роняет весь экран.
    await pool.query(`UPDATE records SET data = data || '{"estimate": "много"}' WHERE id = $1`, [s.ids[2]]);
    const res = await readPeopleLoad(mate);
    expect(res.sprints.find((x) => x.key === s.key)).toMatchObject({
      boardId: s.boardId, projectId: s.projectId, capacity: 20, startsOn: '2026-12-07', endsOn: '2026-12-20',
    });
    const mine = res.tasks.filter((t) => t.sprintKey === s.key).sort((a, b) => a.id - b.id);
    expect(mine.map((t) => [t.id, t.estimate, t.assigneeIds])).toEqual([
      [s.ids[0], 5, [mate.userId, owner.userId]], [s.ids[1], 3, []], [s.ids[2], null, []],
    ]);
    expect(res.people.find((p) => p.userId === mate.userId)).toMatchObject({ kind: 'human', openCount: 1 });

    // Снятая с доски задача в спринте не считается — как на «Спринте».
    await pool.query('DELETE FROM record_locations WHERE record_id = $1', [s.ids[1]]);
    expect((await readPeopleLoad(mate)).tasks.map((t) => t.id)).not.toContain(s.ids[1]);
  }), SLOW.timeout);

  it('закрытый проект не виден ни спринтом, ни задачей, ни числом', () => run(async () => {
    const s = await sprint('Закрытый', [{ estimate: 8, who: [hidden.userId] }, { estimate: 2, who: [hidden.userId] }]);
    await saveProjectVisibility(pool, s.projectId, 1, owner.userId, { mode: 'private', userIds: [] });
    const openOf = (res: Awaited<ReturnType<typeof readPeopleLoad>>): number | undefined => res.people.find((p) => p.userId === hidden.userId)?.openCount;
    const full = await readPeopleLoad(owner);
    expect(full.tasks.map((t) => t.id)).toEqual(expect.arrayContaining(s.ids));
    expect(openOf(full)).toBe(2);

    const after = await readPeopleLoad(mate);
    expect(after.sprints.map((x) => x.key)).not.toContain(s.key);
    for (const id of s.ids) expect(after.tasks.map((t) => t.id)).not.toContain(id);
    expect(openOf(after)).toBe(0);
  }), SLOW.timeout);

  it('не сотруднику экран закрыт', () => run(async () => {
    await expect(readPeopleLoad(outsider)).rejects.toMatchObject({ status: 403 });
  }), SLOW.timeout);
});
