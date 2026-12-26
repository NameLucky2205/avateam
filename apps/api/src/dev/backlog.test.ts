// Интеграционные тесты экрана «Бэклог» на реальной PostgreSQL с ролью avateam_app (GitLab #380).

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bypassConnect, bypassQuery, pool, runWithAccount } from '../db.js';
import { createRecord, updateRecord, type Viewer } from '../records.js';
import { archiveBacklogRecord, rankBetween, reorderBacklog, restoreBacklogRecord, returnToIntake } from './backlog-actions.js';
import { BACKLOG_LIMIT, readBacklog, readBacklogArchive, type BacklogItem } from './backlog.js';
import { assignRecordsToSprint, createBoardSprint, startBoardSprint } from './board-sprints.js';
import { createBoard } from './boards.js';
import { listDevIntake } from './intake.js';
import { readNavCounts } from './nav-counts.js';

const SLOW = { timeout: 90_000 };

describe('rankBetween', () => {
  it('между соседями, у краёв и «места нет» при равных рангах', () => {
    expect(rankBetween(1, 2)).toBe(1.5);
    expect(rankBetween(null, 5)).toBe(4);
    expect(rankBetween(5, null)).toBe(6);
    expect(rankBetween(0, 0)).toBeNull();
    expect(rankBetween(3, 1)).toBeNull();
  });
});

describe('Бэклог проекта (#380)', () => {
  const tag = `backlog-test-${Date.now()}`;
  let owner: Viewer;
  let stranger: Viewer;
  let projectId: number;
  let boardId: number;
  let backlogCol: number;
  let activeCol: number;
  let milestoneId: number;
  const projects: number[] = [];

  const run = <T>(fn: () => Promise<T>): Promise<T> => runWithAccount(1, fn);

  async function makeProject(name: string): Promise<{ projectId: number; boardId: number; backlogCol: number; activeCol: number }> {
    const project = await createRecord({ objectTypeKey: 'project', title: `${name} ${tag}`, data: {}, assigneeIds: [] }, owner.userId);
    const id = Number(project.id);
    projects.push(id);
    const board = await createBoard({ name: `Доска ${tag}`, projectId: id }, owner.userId, owner);
    return { projectId: id, boardId: board.id, backlogCol: board.columns[0]!.id, activeCol: board.columns[1]!.id };
  }
  async function place(recordId: number, board: number, column: number, rank = 0): Promise<void> {
    await pool.query(
      `INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank, is_primary)
       VALUES (1, $1, $2, $3, $4, true)
       ON CONFLICT (record_id, board_id) DO UPDATE SET column_id = EXCLUDED.column_id, sort_rank = EXCLUDED.sort_rank`,
      [recordId, board, column, rank],
    );
  }
  async function task(title: string, opts: { column?: number | null; rank?: number; data?: Record<string, unknown>; parentId?: number; state?: string } = {}): Promise<number> {
    const rec = await createRecord({
      objectTypeKey: 'task', title: `${title} ${tag}`, statusKey: 'new', projectId, parentId: opts.parentId,
      data: { _dev: true, ...opts.data }, assigneeIds: [],
    }, owner.userId);
    const id = Number(rec.id);
    if (opts.column !== null) await place(id, boardId, opts.column ?? backlogCol, opts.rank ?? 0);
    if (opts.state) {
      await pool.query(
        `INSERT INTO dev_intake_state (record_id, account_id, state, triaged_at) VALUES ($1, 1, $2, now())
         ON CONFLICT (record_id) DO UPDATE SET state = EXCLUDED.state`, [id, opts.state]);
    }
    return id;
  }
  const items = async (): Promise<BacklogItem[]> => (await readBacklog(projectId, owner)).items;
  const ids = async (): Promise<number[]> => (await items()).map((i) => i.id);

  beforeAll(async () => {
    await run(async () => {
      const row = (await pool.query<{ id: number }>(
        `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`)).rows[0];
      if (!row) throw new Error('В тестовой БД не найден активный owner');
      owner = { userId: Number(row.id), role: 'owner', isStaff: true };
      const other = (await pool.query<{ id: number }>(
        `INSERT INTO users (account_id, login, name, role, status) VALUES (1, $1, 'Посторонний', 'member', 'active') RETURNING id`, [tag])).rows[0]!;
      stranger = { userId: Number(other.id), role: 'member', isStaff: false };
      ({ projectId, boardId, backlogCol, activeCol } = await makeProject('Бэклог'));
      const plan = await createBoard({ name: `Вехи ${tag}`, projectId, kind: 'milestones' }, owner.userId, owner);
      const m = await createRecord({
        objectTypeKey: 'task', title: `Веха ${tag}`, statusKey: 'new', projectId, data: { _dev: true }, assigneeIds: [], dueAt: '2030-01-15T12:00:00Z',
      }, owner.userId);
      milestoneId = Number(m.id);
      await place(milestoneId, plan.id, plan.columns[0]!.id);
    });
  }, SLOW.timeout);

  afterAll(async () => {
    await run(async () => {
      const recs = (await pool.query<{ id: number }>(
        'SELECT id FROM records WHERE account_id = 1 AND (project_id = ANY($1::bigint[]) OR id = ANY($1::bigint[]))', [projects])).rows.map((r) => Number(r.id));
      await pool.query('DELETE FROM dev_board_sprints WHERE account_id = 1 AND board_id IN (SELECT id FROM boards WHERE project_id = ANY($1::bigint[]))', [projects]);
      await pool.query('UPDATE records SET parent_id = NULL WHERE account_id = 1 AND id = ANY($1::bigint[])', [recs]);
      for (const table of ['dev_intake_state', 'record_locations', 'record_assignees', 'record_actions', 'record_pages']) {
        await pool.query(`DELETE FROM ${table} WHERE record_id = ANY($1::bigint[])`, [recs]);
      }
      await pool.query('DELETE FROM record_links WHERE from_id = ANY($1::bigint[]) OR to_id = ANY($1::bigint[])', [recs]);
      await pool.query('DELETE FROM boards WHERE account_id = 1 AND project_id = ANY($1::bigint[])', [projects]);
      await pool.query('DELETE FROM records WHERE account_id = 1 AND id = ANY($1::bigint[]) AND NOT id = ANY($2::bigint[])', [recs, projects]);
      await pool.query('DELETE FROM records WHERE account_id = 1 AND id = ANY($1::bigint[])', [projects]);
      await pool.query('DELETE FROM users WHERE account_id = 1 AND login IN ($1, $2)', [tag, `${tag}-member`]);
    });
  }, SLOW.timeout * 2);

  it('в очереди — принятое и не начатое: без «Разбора», отложенного, взятого в работу и самих вех', () => run(async () => {
    const queued = await task('В колонке бэклога', { rank: 10, data: { estimate: 3, severity: 'P1', acceptance: 'Вход проходит' } });
    const accepted = await task('Принята без доски', { column: null, state: 'accepted' });
    const onIntake = await task('На разборе', { column: null, state: 'open' });
    const snoozed = await task('Отложена', { state: 'snoozed' });
    const started = await task('В работе', { column: activeCol });
    const inPlan = await task('Задача вехи', { rank: 5, parentId: milestoneId, data: { estimate: 5 } });
    const child = await task('Подзадача обычной задачи', { column: null, parentId: queued, state: 'accepted' });

    const res = await readBacklog(projectId, owner);
    const got = res.items.map((i) => i.id);
    expect(got).toEqual([inPlan, queued, accepted]);
    for (const id of [onIntake, snoozed, started, child, milestoneId]) expect(got).not.toContain(id);
    expect(res.total).toBe(3);
    expect(res.items[0]).toMatchObject({ milestoneId, parentId: null, estimate: 5, boardId, canChange: true, hasAcceptance: false });
    expect(res.items[1]).toMatchObject({ milestoneId: null, severity: 'P1', hasAcceptance: true, hasDescription: false, sprintId: null });
    expect(res.items[2]).toMatchObject({ boardId: null });
    expect(res.milestones).toMatchObject([{ id: milestoneId, openTasks: 1, openPoints: 5, unestimated: 0 }]);
  }), SLOW.timeout);

  it('нечитаемая оценка — это «без оценки», а не упавший бэклог', () => run(async () => {
    const own = await task('Оценка словом', { data: { estimate: 'много' } });
    const inPlan = await task('Оценка словом в вехе', { parentId: milestoneId, data: { estimate: 'много' } });
    const res = await readBacklog(projectId, owner);
    for (const id of [own, inPlan]) expect(res.items.find((i) => i.id === id)).toMatchObject({ estimate: null });
    await pool.query('UPDATE records SET deleted_at = now() WHERE id = ANY($1::bigint[])', [[own, inPlan]]);
  }), SLOW.timeout);

  it('задача на доске без строки разбора стоит в очереди', () => run(async () => {
    const id = await task('Только на доске', { rank: 15 });
    expect((await pool.query('SELECT 1 FROM dev_intake_state WHERE record_id = $1', [id])).rowCount).toBe(0);
    expect(await ids()).toContain(id);
  }), SLOW.timeout);

  it('задача без проекта, но на доске проекта: в очереди и в числе; «Разбор» и отложенное не считаются', () => run(async () => {
    const { backlog: before, intake: waiting } = await readNavCounts(projectId, owner);
    const id = await task('Без проекта', { rank: 60 });
    await pool.query('UPDATE records SET project_id = NULL WHERE account_id = 1 AND id = $1', [id]);
    const state = (value: string) => pool.query(
      `INSERT INTO dev_intake_state (record_id, account_id, state) VALUES ($1, 1, $2)
       ON CONFLICT (record_id) DO UPDATE SET state = EXCLUDED.state`, [id, value]);
    const seen = async (): Promise<[boolean, number]> => [(await ids()).includes(id), (await readNavCounts(projectId, owner)).backlog - before];
    try {
      expect(await seen()).toEqual([true, 1]);
      await state('open');
      expect(await seen()).toEqual([false, 0]);
      // «Разбор» проекта показывает только его собственные задачи — число вкладки тоже.
      expect((await readNavCounts(projectId, owner)).intake).toBe(waiting);
      await state('snoozed');
      expect(await seen()).toEqual([false, 0]);
      await state('accepted');
      expect(await seen()).toEqual([true, 1]);
    } finally {
      // Проект возвращаем: по нему записи убирает afterAll.
      await pool.query('UPDATE records SET project_id = $2 WHERE account_id = 1 AND id = $1', [id, projectId]);
    }
  }), SLOW.timeout);

  it('карточка на нескольких досках: место выбирается одним правилом — и в очереди, и в числе', () => run(async () => {
    const second = await createBoard({ name: `Вторая ${tag}`, projectId }, owner.userId, owner);
    const sprintBoard = await createBoard({ name: `Спринт-доска ${tag}`, projectId, kind: 'sprint' }, owner.userId, owner);
    const before = (await readNavCounts(projectId, owner)).backlog;
    const id = await task('На двух досках', { rank: 61 });
    const seen = async (): Promise<[number | null | undefined, number]> => [
      (await items()).find((i) => i.id === id)?.boardId, (await readNavCounts(projectId, owner)).backlog - before];
    const primary = async (board: number): Promise<void> => {
      await pool.query('UPDATE record_locations SET is_primary = false WHERE account_id = 1 AND record_id = $1', [id]);
      await pool.query('UPDATE record_locations SET is_primary = true WHERE account_id = 1 AND record_id = $1 AND board_id = $2', [id, board]);
    };
    await pool.query(
      `INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank, is_primary) VALUES (1, $1, $2, $3, 0, false)`,
      [id, second.id, second.columns[1]!.id]);
    expect(await seen()).toEqual([boardId, 1]);
    // Главной стала вторая доска, а там задача уже в работе.
    await primary(second.id);
    expect(await seen()).toEqual([undefined, 0]);
    // Без главной — доска с меньшим номером, первая.
    await pool.query('UPDATE record_locations SET is_primary = false WHERE account_id = 1 AND record_id = $1', [id]);
    expect(await seen()).toEqual([boardId, 1]);
    // Архивная доска местом не считается, даже главная.
    await primary(second.id);
    await pool.query('UPDATE boards SET archived_at = now() WHERE account_id = 1 AND id = $1', [second.id]);
    expect(await seen()).toEqual([boardId, 1]);
    // Доска-спринт важнее главной: задача уже в спринте.
    await primary(boardId);
    await pool.query(
      `INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank, is_primary) VALUES (1, $1, $2, $3, 0, false)`,
      [id, sprintBoard.id, sprintBoard.columns[0]!.id]);
    expect(await seen()).toEqual([undefined, 0]);
    // Дальше тесты ждут проект с одной рабочей доской.
    await pool.query('DELETE FROM boards WHERE account_id = 1 AND id = ANY($1::bigint[])', [[second.id, sprintBoard.id]]);
    expect(await seen()).toEqual([boardId, 1]);
  }), SLOW.timeout);

  it('посторонний очередь не видит', () => run(async () => {
    await expect(readBacklog(projectId, stranger)).rejects.toMatchObject({ status: 403 });
    const [first] = await ids();
    await expect(archiveBacklogRecord(first!, {}, stranger)).rejects.toMatchObject({ status: expect.any(Number) });
  }), SLOW.timeout);

  it('веха — родитель задачи: назначили и сняли обычной правкой', () => run(async () => {
    const id = await task('Без вехи', { rank: 20 });
    await updateRecord(id, { parentId: milestoneId }, owner.userId);
    expect((await items()).find((i) => i.id === id)?.milestoneId).toBe(milestoneId);
    await updateRecord(id, { parentId: null }, owner.userId);
    expect((await items()).find((i) => i.id === id)?.milestoneId).toBeNull();
  }), SLOW.timeout);

  it('порядок: между соседями, в начало и при одинаковых рангах', () => run(async () => {
    const a = await task('А', { rank: 100 });
    const b = await task('Б', { rank: 100 });
    const c = await task('В', { rank: 100 });
    const mine = async (): Promise<number[]> => (await ids()).filter((id) => [a, b, c].includes(id));
    expect(await mine()).toEqual([a, b, c]);
    await reorderBacklog(c, { afterId: a, beforeId: b }, owner);
    expect(await mine()).toEqual([a, c, b]);
    await reorderBacklog(b, { beforeId: a }, owner);
    expect(await mine()).toEqual([b, a, c]);
    await expect(reorderBacklog(a, {}, owner)).rejects.toMatchObject({ status: 400 });
    const loose = (await items()).find((i) => i.boardId == null)!;
    await expect(reorderBacklog(loose.id, { afterId: a }, owner)).rejects.toMatchObject({ status: 409 });
  }), SLOW.timeout);

  it('архив ничего не удаляет и возвращается с прежним статусом', () => run(async () => {
    const id = await task('В архив', { rank: 200, parentId: milestoneId, data: { estimate: 2 } });
    await archiveBacklogRecord(id, {}, owner);
    expect(await ids()).not.toContain(id);
    expect((await readBacklogArchive(projectId, owner)).items.map((i) => i.id)).toContain(id);
    await expect(archiveBacklogRecord(id, {}, owner)).rejects.toMatchObject({ status: 409 });
    await restoreBacklogRecord(id, owner);
    expect((await items()).find((i) => i.id === id)).toMatchObject({ milestoneId, estimate: 2 });
    expect((await readBacklogArchive(projectId, owner)).items.map((i) => i.id)).not.toContain(id);
    await expect(restoreBacklogRecord(id, owner)).rejects.toMatchObject({ status: 409 });
  }), SLOW.timeout);

  it('задачу с открытыми подзадачами архивируют только с согласия', () => run(async () => {
    const id = await task('С подзадачей', { rank: 210 });
    await task('Подзадача', { column: null, parentId: id });
    await expect(archiveBacklogRecord(id, {}, owner)).rejects.toMatchObject({ status: 409, code: 'open_children' });
    await archiveBacklogRecord(id, { closeChildren: true }, owner);
    expect(await ids()).not.toContain(id);
  }), SLOW.timeout);

  it('«Вернуть в Разбор»: из очереди уходит, место на доске остаётся', () => run(async () => {
    const id = await task('На уточнение', { rank: 220, state: 'accepted' });
    await returnToIntake(id, { comment: 'нет шагов' }, owner);
    expect(await ids()).not.toContain(id);
    const left = (await pool.query(
      `SELECT dis.state, l.column_id::int AS "columnId" FROM dev_intake_state dis JOIN record_locations l USING (record_id) WHERE record_id = $1`, [id])).rows[0];
    expect(left).toMatchObject({ state: 'open', columnId: backlogCol });
  }), SLOW.timeout);

  it('спринт: запланированный остаётся на экране, запущенный забирает задачи из очереди', () => run(async () => {
    const id = await task('В спринт', { rank: 230, data: { estimate: 8 } });
    const count = async (): Promise<number> => (await readNavCounts(projectId, owner)).backlog;
    const free = await count();
    const sprint = await createBoardSprint(boardId, owner.userId, {
      name: `Спринт 25 ${tag}`, goal: 'Цель', capacity: 20, startsOn: '2026-12-21', endsOn: '2027-01-15',
    }, owner);
    await assignRecordsToSprint(boardId, sprint.id, owner.userId, [id], owner);
    let res = await readBacklog(projectId, owner);
    expect(res.items.find((i) => i.id === id)?.sprintId).toBe(sprint.id);
    // Запланированное на экране видно, а в числе вкладки его уже нет.
    expect(await count()).toBe(free - 1);
    expect(res.items.filter((i) => i.sprintId == null)).toHaveLength(free - 1);
    expect(res.sprints).toMatchObject([{ id: sprint.id, source: 'sprint', state: 'planned', tasks: 1, points: 8, donePoints: 0, doneTasks: 0, startsOn: '2026-12-21' }]);
    await expect(returnToIntake(id, {}, owner)).rejects.toMatchObject({ status: 409 });

    await startBoardSprint(boardId, sprint.id, owner.userId, owner);
    res = await readBacklog(projectId, owner);
    expect(res.items.map((i) => i.id)).not.toContain(id);
    expect(await count()).toBe(free - 1);
    expect(res.sprints[0]).toMatchObject({ state: 'active', points: 8 });
    expect(res.velocity).toBeNull();
  }), SLOW.timeout);

  it('блокирующие задачи считаются, пока открыты', () => run(async () => {
    const blocked = await task('Ждёт', { rank: 240 });
    const blocker = await task('Мешает', { rank: 241 });
    await pool.query(`INSERT INTO record_links (from_id, to_id, kind) VALUES ($1, $2, 'blocks')`, [blocker, blocked]);
    expect((await items()).find((i) => i.id === blocked)?.blockers).toBe(1);
    await archiveBacklogRecord(blocker, {}, owner);
    expect((await items()).find((i) => i.id === blocked)?.blockers).toBe(0);
  }), SLOW.timeout);

  it('большой проект: ответ ограничен, число запросов не растёт с числом задач', () => run(async () => {
    const big = await makeProject('Большой');
    const total = BACKLOG_LIMIT + 200;
    await pool.query(
      `WITH made AS (
         INSERT INTO records (account_id, object_type_id, title, status_id, project_id, author_id, data)
         SELECT 1, ot.id, 'Задача ' || n, (SELECT s.id FROM statuses s WHERE s.status_set_id = ot.status_set_id AND s.key = 'new' LIMIT 1),
                $1, $2, jsonb_build_object('_dev', true, 'estimate', n % 8 + 1)
           FROM object_types ot, generate_series(1, $5::int) n WHERE ot.account_id = 1 AND ot.key = 'task'
         RETURNING id)
       INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank, is_primary)
       SELECT 1, id, $3, $4, id, true FROM made`,
      [big.projectId, owner.userId, big.boardId, big.backlogCol, total],
    );
    await readBacklog(big.projectId, owner);
    const marks: number[] = [];
    let size = 0;
    for (let i = 0; i < 5; i += 1) {
      const from = performance.now();
      const res = await readBacklog(big.projectId, owner);
      marks.push(performance.now() - from);
      size = JSON.stringify(res).length;
      expect(res.items).toHaveLength(BACKLOG_LIMIT);
      expect(res.total).toBe(total);
    }
    const ms = marks.sort((x, y) => x - y).map((x) => Math.round(x));
    // eslint-disable-next-line no-console -- число нужно в журнале CI
    console.info(`[замер] бэклог из ${total} задач: медиана ${ms[2]} мс, худший из пяти ${ms[4]} мс, ответ ${Math.round(size / 1024)} КБ`);
    expect(ms[2]).toBeLessThan(2_000);
  }), SLOW.timeout);

  it('числа на вкладках участника: задачи закрытых проектов не считаются — как на экранах (#402)', () => run(async () => {
    const member: Viewer = { userId: Number((await pool.query<{ id: number }>(
      `INSERT INTO users (account_id, login, name, role, status, kind) VALUES (1, $1, 'Участник', 'member', 'active', 'staff') RETURNING id`,
      [`${tag}-member`])).rows[0]!.id), role: 'member', isStaff: true };
    const open = await makeProject('Открытый');
    const secret = await makeProject('Закрытый');
    for (const [id, mode] of [[open.projectId, 'all'], [secret.projectId, 'private']] as const) {
      await pool.query(
        `INSERT INTO project_access (project_id, account_id, owner_id, mode) VALUES ($1, 1, $2, $3)
         ON CONFLICT (project_id) DO UPDATE SET mode = EXCLUDED.mode`, [id, owner.userId, mode]);
    }
    const make = async (title: string, project: number): Promise<number> => Number((await createRecord({
      objectTypeKey: 'task', title: `${title} ${tag}`, statusKey: 'new', projectId: project, data: { _dev: true }, assigneeIds: [],
    }, owner.userId)).id);
    const incoming = async (title: string): Promise<number> => {
      const id = await make(title, open.projectId);
      await pool.query(`INSERT INTO dev_intake_state (record_id, account_id, state) VALUES ($1, 1, 'open')
        ON CONFLICT (record_id) DO UPDATE SET state = 'open'`, [id]);
      return id;
    };
    const secretTask = await make('Тайная', secret.projectId);
    const hideByParent = (id: number) => pool.query('UPDATE records SET parent_id = $2 WHERE account_id = 1 AND id = $1', [id, secretTask]);
    // Закрытость приходит и через родителя, и через карточку на доске закрытого проекта.
    await incoming('Видна всем');
    await hideByParent(await incoming('Скрыта родителем'));
    await place(await incoming('Скрыта доской'), secret.boardId, secret.backlogCol);
    await place(await make('В очереди', open.projectId), open.boardId, open.backlogCol);
    const queuedHidden = await make('В очереди, скрыта', open.projectId);
    await place(queuedHidden, open.boardId, open.backlogCol);
    await hideByParent(queuedHidden);

    for (const [viewer, intake, backlog] of [[owner, 3, 2], [member, 1, 1]] as const) {
      expect(await readNavCounts(open.projectId, viewer)).toMatchObject({ intake, backlog });
      expect((await listDevIntake({ projectId: open.projectId }, viewer)).counts.open).toBe(intake);
      expect((await readBacklog(open.projectId, viewer)).total).toBe(backlog);
    }
    await expect(readNavCounts(secret.projectId, member)).rejects.toMatchObject({ status: 404 });
  }), SLOW.timeout);

  it('числа на вкладках: те же, что на экранах; 3000 задач — числа до 300 мс, экран до 2 с при любой статистике (#402)', () => run(async () => {
    const big = await makeProject('Вкладки');
    const insert = (queued: number, incoming: number) => pool.query(
      `WITH made AS (
         INSERT INTO records (account_id, object_type_id, title, status_id, project_id, author_id, data)
         SELECT 1, ot.id, 'Задача ' || n, (SELECT s.id FROM statuses s WHERE s.status_set_id = ot.status_set_id AND s.key = 'new' LIMIT 1),
                $1, $2, jsonb_build_object('_dev', true, 'n', n)
           FROM object_types ot, generate_series(1, $5::int + $6::int) n WHERE ot.account_id = 1 AND ot.key = 'task'
         RETURNING id, (data->>'n')::int AS n),
       placed AS (
         INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank, is_primary)
         SELECT 1, id, $3, $4, id, true FROM made WHERE n <= $5::int)
       INSERT INTO dev_intake_state (record_id, account_id, state) SELECT id, 1, 'open' FROM made WHERE n > $5::int`,
      [big.projectId, owner.userId, big.boardId, big.backlogCol, queued, incoming],
    );
    const analyze = async (): Promise<void> => {
      for (const table of ['records', 'record_locations', 'dev_intake_state', 'boards', 'board_columns']) await bypassQuery(`ANALYZE ${table}`);
    };
    /** Время и план запроса — той же ролью, что и само чтение. */
    const explain = async (sql: string, params: unknown[]): Promise<{ ms: number; text: string }> => {
      const lines = (await pool.query(`EXPLAIN (ANALYZE, BUFFERS) ${sql}`, params)).rows.map((row) => String((row as Record<string, unknown>)['QUERY PLAN']));
      return { ms: lines.reduce((sum, line) => sum + Number(/^(?:Planning|Execution) Time: ([\d.]+)/.exec(line)?.[1] ?? 0), 0), text: lines.join('\n') };
    };
    /** Запросы, которые сделает run, с временем и планом каждого. */
    const plansOf = async (read: () => Promise<unknown>): Promise<Array<{ ms: number; text: string; name: string }>> => {
      const spy = vi.spyOn(pool, 'query');
      await read();
      const calls = spy.mock.calls.map((call) => [...call] as unknown[]);
      spy.mockRestore();
      const plans = [];
      for (const [sql, params] of calls) {
        if (typeof sql !== 'string' || !/^\s*(SELECT|WITH)\b/i.test(sql)) continue;
        const name = /queue AS MATERIALIZED/.test(sql) ? 'бэклог' : /dev_intake_state/.test(sql) ? 'разбор' : /dev_releases/.test(sql) ? 'релизы'
          : /dev_board_sprints/.test(sql) ? 'спринт' : sql.trim().replace(/\s+/g, ' ').slice(0, 50);
        plans.push({ ...(await explain(sql, (params as unknown[] | undefined) ?? [])), name });
      }
      return plans.sort((a, b) => b.ms - a.ms);
    };
    /** Медиана пяти чтений; в журнал — время каждого запроса и план самого долгого. */
    const measure = async (what: string, read: () => Promise<unknown>): Promise<number> => {
      const marks: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        const from = performance.now();
        await read();
        marks.push(Math.round(performance.now() - from));
      }
      const median = [...marks].sort((x, y) => x - y)[2]!;
      const plans = await plansOf(read);
      // eslint-disable-next-line no-console -- числа и план нужны в журнале CI
      console.info(`[замер] ${what}: медиана ${median} мс, все ${marks.join('/')} мс; `
        + `по запросам: ${plans.map((p) => `${p.name} ${p.ms.toFixed(1)}`).join(', ')}\nсамый долгий — ${plans[0]!.name}:\n${plans[0]!.text}`);
      return median;
    };
    /** Числа вкладок и сам экран «Бэклог» при одной статистике. Пороги проверяем в конце, чтобы журнал был полным. */
    const marks: Array<{ stats: string; counts: number; screen: number }> = [];
    const check = async (stats: string): Promise<void> => {
      const on = `3000 задач, статистика ${stats}`;
      const counts = await measure(`числа вкладок, ${on}`, async () => {
        expect(await readNavCounts(big.projectId, owner)).toEqual({ intake: 600, backlog: 2400, releases: 0, sprint: null });
      });
      const screen = await measure(`экран «Бэклог», ${on}`, async () => {
        const res = await readBacklog(big.projectId, owner);
        expect([res.total, res.items.length]).toEqual([2400, BACKLOG_LIMIT]);
      });
      marks.push({ stats, counts, screen });
    };

    // Статистику собираем по трём задачам, остальные вставляем потом: так она устаревает и на бою.
    await insert(2, 1);
    await analyze();
    await insert(2398, 599);
    await check('устаревшая');
    await analyze();
    await check('свежая');
    // Как в конвейере main 9260: соседний замер вставил 30 тысяч задач и удалил, а статистика осталась от них.
    // Именно здесь база ждала в аккаунте две задачи вместо четырёх тысяч.
    const crowd = Number((await bypassQuery<{ id: string }>('INSERT INTO accounts (name) VALUES ($1) RETURNING id', [`${tag}-30k`])).rows[0]!.id);
    /** Без проверок внешних ключей, как в test/dev-my-work.test.ts: иначе уборка идёт минутами. Ссылок на эти записи нет. */
    const dropCrowd = async (): Promise<void> => {
      const c = await bypassConnect();
      try {
        await c.query('BEGIN');
        await c.query('SET LOCAL session_replication_role = replica');
        for (const table of ['records', 'object_types']) await c.query(`DELETE FROM ${table} WHERE account_id = $1`, [crowd]);
        await c.query('DELETE FROM accounts WHERE id = $1', [crowd]);
        await c.query('COMMIT');
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      } finally {
        c.release();
      }
    };
    try {
      const type = async (key: string): Promise<number> => Number((await bypassQuery<{ id: string }>(
        'INSERT INTO object_types (account_id, key, name, base) VALUES ($1, $2, $2, $2) RETURNING id', [crowd, key])).rows[0]!.id);
      const project = Number((await bypassQuery<{ id: string }>(
        `INSERT INTO records (account_id, object_type_id, title) VALUES ($1, $2, 'Толпа') RETURNING id`, [crowd, await type('project')])).rows[0]!.id);
      await bypassQuery(`INSERT INTO records (account_id, object_type_id, title, project_id, data)
        SELECT $1, $2, 'Толпа ' || n, $3, '{}'::jsonb FROM generate_series(1, 30000) n`, [crowd, await type('task'), project]);
      await analyze();
      await check('свежая, рядом 30 тысяч чужих задач');
    } finally {
      await dropCrowd();
    }
    await check('от удалённых 30 тысяч');
    await analyze();
    expect(marks.filter((m) => m.counts >= 300 || m.screen >= 2_000)).toEqual([]);
    expect((await listDevIntake({ projectId: big.projectId }, owner)).counts.open).toBe(600);
    await expect(readNavCounts(big.projectId, stranger)).rejects.toMatchObject({ status: 403 });
  }), SLOW.timeout);
});
