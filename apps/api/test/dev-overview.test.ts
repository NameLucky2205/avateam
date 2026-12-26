// «Обзор проекта» на живой базе (GitLab #390): сходятся ли числа с вкладками, что
// видит каждый и не растёт ли число запросов с числом задач. Само правило отбора
// «Требует внимания» — src/dev/overview-attention.test.ts.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bypassQuery, pool, runWithAccount } from '../src/db.js';
import { readNavCounts } from '../src/dev/nav-counts.js';
import { readOverview, type ProjectOverview } from '../src/dev/overview.js';
import type { Viewer } from '../src/records.js';

const MARK = `OVERVIEW390_${Date.now()}`;
const SLOW = { timeout: 60_000 };
let acc = 0;
let owner: Viewer;
let outsider: Viewer;
let external: Viewer;
let project = 0;
let board = 0;
let sprint = 0;
let taskType = 0;
const statuses = new Map<string, number>();
const columns = new Map<string, number>();

const one = async (sql: string, params: unknown[]): Promise<number> => Number((await bypassQuery<{ id: string }>(sql, params)).rows[0]!.id);
const day = (shift: number): string => new Date(Date.now() + shift * 86_400_000).toISOString().slice(0, 10);

interface TaskInput { name: string; status?: string; stage?: string | null; inSprint?: boolean; assigned?: boolean; due?: string; age?: number; estimate?: number }
async function task({ name, status = 'in_progress', stage = 'active', inSprint = true, assigned = true, due, age = 0, estimate }: TaskInput): Promise<number> {
  const id = await one(
    `INSERT INTO records (account_id, object_type_id, title, status_id, author_id, project_id, data, due_at, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8, now() - $9 * interval '1 hour') RETURNING id`,
    [acc, taskType, name, statuses.get(status), owner.userId, project, JSON.stringify(estimate ? { estimate } : {}), due ?? null, age]);
  if (stage) {
    await bypassQuery('INSERT INTO record_locations (account_id, record_id, board_id, column_id, is_primary) VALUES ($1,$2,$3,$4,true)', [acc, id, board, columns.get(stage)]);
    if (inSprint) await bypassQuery('INSERT INTO dev_sprint_records (account_id, sprint_id, record_id) VALUES ($1,$2,$3)', [acc, sprint, id]);
  } else {
    await bypassQuery("INSERT INTO dev_intake_state (record_id, account_id, state) VALUES ($1,$2,'open')", [id, acc]);
  }
  if (assigned) await bypassQuery("INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,'assignee')", [id, owner.userId]);
  return id;
}
const read = (viewer: Viewer = owner): Promise<ProjectOverview> => runWithAccount(acc, () => readOverview(project, viewer));

beforeAll(async () => {
  acc = await one(`INSERT INTO accounts (name, timezone) VALUES ($1, 'Europe/Moscow') RETURNING id`, [MARK]);
  const user = (login: string, role: string): Promise<number> => one(
    'INSERT INTO users (account_id, login, name, role) VALUES ($1,$2,$3,$4) RETURNING id', [acc, `${MARK}-${login}`, login, role]);
  owner = { userId: await user('Владелец', 'owner'), role: 'owner', isStaff: true };
  outsider = { userId: await user('Посторонний', 'member'), role: 'member', isStaff: true };
  external = { ...owner, isStaff: false };
  const set = await one('INSERT INTO status_sets (account_id, name) VALUES ($1,$2) RETURNING id', [acc, MARK]);
  for (const [i, [key, active]] of ([['new', true], ['in_progress', true], ['review', true], ['done', false]] as const).entries()) {
    statuses.set(key, await one(
      'INSERT INTO statuses (status_set_id, key, name, active, is_initial, position) VALUES ($1,$2,$2,$3,$4,$5) RETURNING id', [set, key, active, i === 0, i]));
  }
  taskType = await one(`INSERT INTO object_types (account_id, key, name, base, status_set_id) VALUES ($1,'task','Задача','task',$2) RETURNING id`, [acc, set]);
  const projectType = await one(`INSERT INTO object_types (account_id, key, name, base) VALUES ($1,'project','Проект','project') RETURNING id`, [acc]);
  project = await one('INSERT INTO records (account_id, object_type_id, title, author_id) VALUES ($1,$2,$3,$4) RETURNING id', [acc, projectType, `${MARK} проект`, owner.userId]);
  await bypassQuery("INSERT INTO project_access (project_id, account_id, mode, owner_id) VALUES ($1,$2,'selected',$3)", [project, acc, owner.userId]);
  board = await one("INSERT INTO boards (account_id, project_id, name, kind) VALUES ($1,$2,'Разработка','standard') RETURNING id", [acc, project]);
  for (const [i, [stage, status]] of ([['backlog', 'new'], ['active', 'in_progress'], ['review', 'review'], ['done', 'done']] as const).entries()) {
    columns.set(stage, await one(
      'INSERT INTO board_columns (account_id, board_id, name, position, stage, status_key) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [acc, board, stage, i, stage, status]));
  }
  sprint = await one(
    `INSERT INTO dev_board_sprints (account_id, board_id, name, goal, starts_on, ends_on, state) VALUES ($1,$2,'Спринт 24','Цель',$3,$4,'active') RETURNING id`,
    [acc, board, day(-5), day(5)]);

  await task({ name: 'сделана', status: 'done', stage: 'done', estimate: 5 });
  await task({ name: 'спокойная', estimate: 2 });
  await task({ name: 'никого', assigned: false, estimate: 1 });
  await task({ name: 'просрочена', due: `${day(-3)}T09:00:00Z` });
  const blocked = await task({ name: 'ждёт' });
  const blocker = await task({ name: 'блокер', inSprint: false });
  await bypassQuery("INSERT INTO record_links (from_id, to_id, kind) VALUES ($1,$2,'blocks')", [blocker, blocked]);
  const returned = await task({ name: 'вернули' });
  for (const [from, to] of [['in_progress', 'review'], ['review', 'in_progress']]) {
    await bypassQuery("INSERT INTO record_actions (record_id, author_id, type, text, payload) VALUES ($1,$2,'status_change','',$3::jsonb)",
      [returned, owner.userId, JSON.stringify({ fromKey: from, toKey: to })]);
  }
  await task({ name: 'в бэклоге', status: 'new', stage: 'backlog', inSprint: false });
  await task({ name: 'свежая в разборе', status: 'new', stage: null, age: 1 });
  await task({ name: 'лежит в разборе', status: 'new', stage: null, age: 30 });
  const page = await one(
    `INSERT INTO dev_wiki_pages (account_id, title, blocks) VALUES ($1,'Как храним файлы',$2::jsonb) RETURNING id`,
    [acc, JSON.stringify([{ type: 'text', html: '<h2>Контекст</h2><p></p><h2>Принятое решение</h2><p>Вне базы</p>' }])]);
  const plain = await one(`INSERT INTO dev_wiki_pages (account_id, title) VALUES ($1,'Просто заметка') RETURNING id`, [acc]);
  for (const id of [page, plain]) await bypassQuery("INSERT INTO dev_wiki_links (account_id, from_page_id, to_record_id, kind) VALUES ($1,$2,$3,'manual')", [acc, id, project]);
}, 120_000);

afterAll(async () => {
  await bypassQuery('DELETE FROM dev_wiki_pages WHERE account_id=$1', [acc]);
  await bypassQuery('DELETE FROM dev_sprint_records WHERE account_id=$1', [acc]);
  await bypassQuery('DELETE FROM dev_board_sprints WHERE account_id=$1', [acc]);
  await bypassQuery('DELETE FROM boards WHERE account_id=$1', [acc]);
  await bypassQuery('UPDATE records SET parent_id=NULL, project_id=NULL WHERE account_id=$1', [acc]);
  await bypassQuery('DELETE FROM records WHERE account_id=$1', [acc]);
  await bypassQuery('DELETE FROM object_types WHERE account_id=$1', [acc]);
  await bypassQuery('DELETE FROM status_sets WHERE account_id=$1', [acc]);
  await bypassQuery('DELETE FROM users WHERE account_id=$1', [acc]);
  await bypassQuery('DELETE FROM accounts WHERE id=$1', [acc]);
  await pool.end();
}, 60_000);

describe('«Обзор проекта»', () => {
  it('числа полосы — те же, что на вкладках; спринт и внимание собраны из его задач', SLOW, async () => {
    const o = await read();
    const nav = await runWithAccount(acc, () => readNavCounts(project, owner));
    expect([o.intake?.total, o.backlog?.total]).toEqual([nav.intake, nav.backlog]);
    expect(o.intake).toMatchObject({ total: 2, stale: 1 });
    expect(o.attention.map((t) => [t.title, t.reasons[0]])).toEqual([
      ['вернули', 'returned'], ['ждёт', 'blocked'], ['просрочена', 'overdue'], ['никого', 'unassigned']]);
    expect(o.sprints).toHaveLength(1);
    expect(o.sprints[0]).toMatchObject({ name: 'Спринт 24', goal: 'Цель', tasks: 6, doneTasks: 1, points: 8, donePoints: 5, openPoints: 3, unestimated: 3 });
    expect(o.sprints[0]!.steps).toEqual([{ key: 'done', name: 'Готово', tasks: 1, points: 5 }, { key: 'active', name: 'В работе', tasks: 5, points: 3 }]);
    expect(o.events.map((e) => e.kind)).toEqual(expect.arrayContaining(['review', 'returned', 'intake']));
    expect(o.decisions.map((d) => d.title)).toEqual(['Как храним файлы']);
  });

  it('закрытый проект постороннему не отдаётся; внешнему участнику — без внутреннего планирования', SLOW, async () => {
    await expect(read(outsider)).rejects.toMatchObject({ status: expect.any(Number) });
    expect(await read(external)).toMatchObject({ intake: null, backlog: null, sprints: [], attention: [], release: null, events: [], decisions: [] });
  });

  it('задач больше — запросов столько же', SLOW, async () => {
    const query = vi.spyOn(pool, 'query');
    await read();
    const before = query.mock.calls.length;
    for (let i = 0; i < 12; i += 1) await task({ name: `ещё ${i}`, assigned: false });
    query.mockClear();
    const o = await read();
    expect(o.attention).toHaveLength(16);
    expect(query.mock.calls.length).toBeLessThanOrEqual(before);
    query.mockRestore();
  });

  it('у проекта с двумя ответственными оба попадают в team.leads (GitLab #426)', SLOW, async () => {
    const second = await one(
      'INSERT INTO users (account_id, login, name, role) VALUES ($1,$2,$3,$4) RETURNING id',
      [acc, `${MARK}-owner2`, 'Второй ответственный', 'admin'],
    );
    try {
      await bypassQuery("INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,'assignee'),($1,$3,'assignee')", [project, owner.userId, second]);
      const o = await read();
      expect(o.team.leads.map((l) => l.name)).toEqual(['Владелец', 'Второй ответственный']);
      expect(o.team.leads.every((l) => l.role === 'owner')).toBe(true);
    } finally {
      await bypassQuery('DELETE FROM record_assignees WHERE record_id=$1 AND user_id=ANY($2::bigint[])', [project, [owner.userId, second]]);
      await bypassQuery('DELETE FROM users WHERE id=$1', [second]);
    }
  });
});
