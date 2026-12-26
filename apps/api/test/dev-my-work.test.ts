// «Моя работа» на живой базе (GitLab #388): из чего складываются блоки, чьи задачи
// в них не попадают, сходятся ли числа отборов со списком и сколько это занимает на
// объёме боевой базы. Правила шага пути — src/dev/my-work-path.test.ts.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bypassConnect, bypassQuery, pool, runWithAccount } from '../src/db.js';
import { boardTaskPage } from '../src/dev/boards.js';
import { readMyWork, withWorkDetails, type MyWork } from '../src/dev/my-work.js';
import type { Viewer } from '../src/records.js';

/*
 * Видимость «как раньше»: полный список записей допущенных проектов (readScopeOf)
 * вместо своих записей и поимённой проверки чужих. Нужна для сверки — ответ обязан
 * совпасть — и для замера старого и нового кода на одних данных.
 */
const full = vi.hoisted(() => ({ mode: null as null | 'экран' | 'список' }));
vi.mock('../src/dev/project-access.js', async (original) => {
  const real = await original<typeof import('../src/dev/project-access.js')>();
  return {
    ...real,
    ownReadScope: (viewer: Viewer) => (full.mode ? real.readScopeOf(viewer) : real.ownReadScope(viewer)),
    memberProjectIdsAmong: async (userId: number, ids: readonly number[]) => {
      if (!full.mode) return real.memberProjectIdsAmong(userId, ids);
      // У экрана полный список уже есть, у страницы списка он считался второй раз — для подробностей.
      return full.mode === 'экран' ? [] : real.memberProjectRecordIds(userId);
    },
  };
});
async function asBefore<T>(mode: 'экран' | 'список', run: () => Promise<T>): Promise<T> {
  full.mode = mode;
  try { return await run(); } finally { full.mode = null; }
}

const MARK = `MYWORK388_${Date.now()}`;
const SLOW = { timeout: 120_000 };
const DAY = 86_400_000;
const day = (shift: number): string => new Date(Date.now() + shift * DAY).toISOString().slice(0, 10);

let acc = 0;
let me: Viewer;
let other = 0;
let taskType = 0;
let project = 0;
let board = 0;
let milestones = 0;
let repo = 0;
const statuses = new Map<string, number>();
const columns = new Map<string, number>();
const ids: Record<string, number> = {};

const one = async (sql: string, params: unknown[]): Promise<number> =>
  Number((await bypassQuery<{ id: string }>(sql, params)).rows[0]!.id);

async function makeBoard(name: string, kind: string): Promise<number> {
  const id = await one('INSERT INTO boards (account_id, project_id, name, kind) VALUES ($1,$2,$3,$4) RETURNING id', [acc, project, name, kind]);
  for (const [i, [stage, status]] of ([['backlog', 'new'], ['active', 'in_progress'], ['review', 'review'], ['done', 'done']] as const).entries()) {
    columns.set(`${id}:${stage}`, await one(
      'INSERT INTO board_columns (account_id, board_id, name, position, stage, status_key) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [acc, id, stage, i, stage, status]));
  }
  return id;
}

interface TaskInput {
  name: string; status?: string; stage?: string; on?: number | null; author?: number; assignee?: number | null;
  data?: Record<string, unknown>; due?: string | null; parent?: number | null;
}
async function task(input: TaskInput): Promise<number> {
  const { name, status = 'in_progress', stage = 'active', on = board, author = other, assignee = me.userId, data = {}, due = null, parent = null } = input;
  const id = await one(
    `INSERT INTO records (account_id, object_type_id, title, status_id, author_id, project_id, data, due_at, parent_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9) RETURNING id`,
    [acc, taskType, name, statuses.get(status), author, project, JSON.stringify(data), due, parent]);
  if (on) {
    await bypassQuery('INSERT INTO record_locations (account_id, record_id, board_id, column_id, is_primary) VALUES ($1,$2,$3,$4,true)',
      [acc, id, on, columns.get(`${on}:${stage}`)]);
  }
  if (assignee) await bypassQuery("INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,'assignee')", [id, assignee]);
  ids[name] = id;
  return id;
}

const read = (viewer: Viewer = me): Promise<MyWork> => runWithAccount(acc, () => readMyWork(viewer));
const names = (items: ReadonlyArray<{ title: string }>): string[] => items.map((t) => t.title);

beforeAll(async () => {
  acc = await one(`INSERT INTO accounts (name, timezone) VALUES ($1, 'Europe/Moscow') RETURNING id`, [MARK]);
  const user = (login: string, role: string): Promise<number> => one(
    'INSERT INTO users (account_id, login, name, role) VALUES ($1,$2,$3,$4) RETURNING id', [acc, `${MARK}-${login}`, login, role]);
  me = { userId: await user('Я', 'member'), role: 'member', isStaff: true };
  other = await user('Коллега', 'member');
  const set = await one('INSERT INTO status_sets (account_id, name) VALUES ($1,$2) RETURNING id', [acc, MARK]);
  for (const [i, [key, active]] of ([['new', true], ['in_progress', true], ['review', true], ['done', false], ['cancelled', false]] as const).entries()) {
    statuses.set(key, await one(
      'INSERT INTO statuses (status_set_id, key, name, active, is_initial, position) VALUES ($1,$2,$2,$3,$4,$5) RETURNING id',
      [set, key, active, i === 0, i]));
  }
  taskType = await one(`INSERT INTO object_types (account_id, key, name, base, status_set_id) VALUES ($1,'task','Задача','task',$2) RETURNING id`, [acc, set]);
  const projectType = await one(`INSERT INTO object_types (account_id, key, name, base) VALUES ($1,'project','Проект','project') RETURNING id`, [acc]);
  project = await one('INSERT INTO records (account_id, object_type_id, title, author_id) VALUES ($1,$2,$3,$4) RETURNING id',
    [acc, projectType, `${MARK} проект`, other]);
  // Открытый проект: иначе участник видел бы только задачи, к которым причастен сам.
  await bypassQuery("INSERT INTO project_access (project_id, account_id, mode, owner_id) VALUES ($1,$2,'all',$3)", [project, acc, other]);
  board = await makeBoard('Разработка', 'standard');
  milestones = await makeBoard('Вехи', 'milestones');

  const release = await task({ name: 'Релиз 3.5', on: milestones, status: 'new', stage: 'backlog', assignee: other, due: new Date(Date.now() + 5 * DAY).toISOString() });
  await task({ name: 'делаю', data: { estimate: 3 }, parent: release });
  await task({ name: 'вернули', data: { estimate: 1 } });
  await task({ name: 'сделал', status: 'done', stage: 'done', data: { estimate: 4 } });
  await task({ name: 'не в спринте' });
  await task({ name: 'на проде', status: 'review', stage: 'review' });
  await task({ name: 'на проде, но вернули в работу' });
  await task({ name: 'чужая в спринте', assignee: other });
  await task({ name: 'жду проверки', author: me.userId, assignee: other, status: 'review', stage: 'review' });
  await task({ name: 'жду, без исполнителя', author: me.userId, assignee: null });
  await task({ name: 'жду, заблокирована', author: me.userId, assignee: other });
  await task({ name: 'лежит в бэклоге', author: me.userId, assignee: other, status: 'new', stage: 'backlog' });
  await task({ name: 'разобрать', status: 'new', on: null });
  await task({ name: 'просят удалить', author: me.userId, assignee: other, status: 'new', stage: 'backlog' });
  await task({ name: 'наблюдаю', assignee: other });
  // Чужие записи, видные мне только через проект: задача релиза и блокер моей задачи.
  await task({ name: 'чужая в релизе', assignee: other, parent: release, on: null });
  await bypassQuery("INSERT INTO record_links (from_id, to_id, kind) VALUES ($1,$2,'blocks')", [ids['чужая в спринте'], ids['делаю']]);

  await bypassQuery("INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,'auditor')", [ids['наблюдаю'], me.userId]);
  await bypassQuery("INSERT INTO record_links (from_id, to_id, kind) VALUES ($1,$2,'blocks')", [ids['не в спринте'], ids['жду, заблокирована']]);
  await bypassQuery("INSERT INTO dev_intake_state (record_id, account_id, state) VALUES ($1,$2,'open')", [ids['разобрать'], acc]);
  await bypassQuery('UPDATE records SET delete_requested_at=now(), delete_requested_by=$2 WHERE id=$1', [ids['просят удалить'], other]);
  for (const [name, from, to] of [['делаю', 'new', 'in_progress'], ['вернули', 'review', 'in_progress'], ['на проде', 'in_progress', 'review']] as const) {
    await bypassQuery("INSERT INTO record_actions (record_id, author_id, type, text, payload) VALUES ($1,$2,'status_change','',$3::jsonb)",
      [ids[name], other, JSON.stringify({ fromKey: from, toKey: to })]);
  }
  const sprint = await one(
    `INSERT INTO dev_board_sprints (account_id, board_id, name, starts_on, ends_on, state) VALUES ($1,$2,'Спринт 24',$3,$4,'active') RETURNING id`,
    [acc, board, day(-5), day(5)]);
  for (const name of ['делаю', 'вернули', 'сделал', 'на проде', 'на проде, но вернули в работу', 'чужая в спринте']) {
    await bypassQuery('INSERT INTO dev_sprint_records (account_id, sprint_id, record_id) VALUES ($1,$2,$3)', [acc, sprint, ids[name]]);
  }
  repo = await one(`INSERT INTO git_repos (account_id, base_url, project_path) VALUES ($1,'https://git.test.local',$2) RETURNING id`, [acc, `${MARK}/app`]);
  for (const name of ['на проде', 'на проде, но вернули в работу']) {
    await bypassQuery(
      `INSERT INTO git_record_deliveries (account_id, record_id, repo_id, environment, stage, sha, deployed_at)
       VALUES ($1,$2,$3,'production','prod',$4, now() - interval '1 day')`, [acc, ids[name], repo, 'a1'.repeat(20)]);
  }
}, 120_000);

/*
 * Записи замера — отдельно и без проверок внешних ключей. У records.counterparty_id
 * нет индекса, и обычный DELETE на каждую из 30 тысяч строк перечитывал всю таблицу
 * (5,5 мс на запись в CI) — уборка не укладывалась в две минуты.
 * Всё, что на них ссылается, создал сам замер, — удаляем явно.
 */
async function dropVolume(): Promise<void> {
  const c = await bypassConnect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL session_replication_role = replica');
    await c.query("CREATE TEMP TABLE volume ON COMMIT DROP AS SELECT id FROM records WHERE account_id=$1 AND title LIKE 'Объём %'", [acc]);
    for (const table of ['record_actions', 'record_assignees', 'dev_sprint_records', 'record_locations']) {
      await c.query(`DELETE FROM ${table} WHERE record_id IN (SELECT id FROM volume)`);
    }
    await c.query('DELETE FROM records WHERE id IN (SELECT id FROM volume)');
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

afterAll(async () => {
  await dropVolume();
  await bypassQuery('DELETE FROM git_record_deliveries WHERE account_id=$1', [acc]);
  await bypassQuery('DELETE FROM git_repos WHERE account_id=$1', [acc]);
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
}, 120_000);

describe('блоки «Моей работы»', () => {
  it('мои задачи спринта: возвращённая сверху, чужие и доехавшие не попадают', SLOW, async () => {
    const work = await read();
    expect(names(work.sprint.items)).toEqual(['вернули', 'делаю', 'на проде, но вернули в работу']);
    expect(work.sprint.items[0]).toMatchObject({ returned: true, sprintName: 'Спринт 24' });
    const doing = work.sprint.items[1]!;
    expect(doing).toMatchObject({ returned: false, estimate: 3, release: { id: ids['Релиз 3.5'], title: 'Релиз 3.5' } });
    expect(doing.path).toEqual({ steps: ['К работе', 'В работе', 'На проверке', 'Готово'], current: 1 });
    expect(doing.since).not.toBeNull();
    expect(work.sprints).toEqual([expect.objectContaining({ name: 'Спринт 24', boardId: board, tasks: 5, doneTasks: 1, points: 8, donePoints: 4 })]);
  });

  it('на проде — только сданная работа; вернули в работу — путь честно «В работе»', SLOW, async () => {
    const work = await read();
    expect(names(work.released.items)).toEqual(['на проде']);
    expect(work.released.items[0]!.path).toEqual({ steps: ['К работе', 'В работе', 'На проверке', 'На проде'], current: 3 });
    expect(work.released.items[0]!.onProdSince).not.toBeNull();
    expect(work.sprint.items.find((t) => t.id === ids['на проде, но вернули в работу'])!.path.current).toBe(1);
  });

  it('жду от других: заблокированная, затем без исполнителя, затем на проверке; бэклог не ждём', SLOW, async () => {
    const work = await read();
    expect(names(work.waiting.items)).toEqual(['жду, заблокирована', 'жду, без исполнителя', 'жду проверки']);
    expect(work.waiting.total).toBe(3);
    expect(work.waiting.items[0]!.blockedBy).toEqual([expect.objectContaining({ id: ids['не в спринте'] })]);
    expect(work.waiting.items[1]!.assignees).toEqual([]);
    expect(work.waiting.items[2]!.assignees).toEqual([{ id: other, name: expect.stringContaining('Коллега') }]);
  });

  it('решения: просьба удалить мою задачу и разбор на мне', SLOW, async () => {
    const { decisions } = await read();
    expect(decisions.total).toBe(2);
    expect(decisions.items.map((d) => [d.kind, d.title])).toEqual([['delete', 'просят удалить'], ['intake', 'разобрать']]);
    expect(decisions.items[0]!.by).toContain('Коллега');
  });

  it('вехи со сроком и готовностью идут отдельно от релизов продуктов (GitLab #425)', SLOW, async () => {
    const { releases, milestones } = await read();
    expect(releases).toEqual([]);
    expect(milestones).toEqual([expect.objectContaining({ id: ids['Релиз 3.5'], kind: 'milestone', projectId: project, total: 2, completed: 0 })]);
  });

  it('чужой блокер назван, а ответ тот же, что с полным списком допущенных записей', SLOW, async () => {
    const work = await read();
    expect(work.sprint.items.find((t) => t.id === ids['делаю'])!.blockedBy).toEqual([expect.objectContaining({ id: ids['чужая в спринте'] })]);
    expect(work).toEqual(await asBefore('экран', () => read()));
  });

  it('у человека без дел все блоки пусты, а коллега видит своё', SLOW, async () => {
    const idle = await one(`INSERT INTO users (account_id, login, name, role) VALUES ($1,$2,'Новичок','member') RETURNING id`, [acc, `${MARK}-idle`]);
    const work = await read({ userId: idle, role: 'member', isStaff: true });
    expect([work.sprint.total, work.waiting.total, work.released.total, work.decisions.total, work.sprints.length]).toEqual([0, 0, 0, 0, 0]);
    expect(work.counts).toEqual({ mine: 0, created: 0, watching: 0 });
    expect(names((await read({ userId: other, role: 'member', isStaff: true })).sprint.items)).toEqual(['чужая в спринте']);
  });

  it('закрытый проект не виден ни в одном блоке', SLOW, async () => {
    await bypassQuery("UPDATE project_access SET mode='private' WHERE project_id=$1", [project]);
    try {
      const work = await read();
      expect([work.sprint.total, work.waiting.total, work.released.total, work.decisions.total, work.releases.length, work.milestones.length]).toEqual([0, 0, 0, 0, 0, 0]);
      expect(work.counts).toEqual({ mine: 0, created: 0, watching: 0 });
    } finally {
      await bypassQuery("UPDATE project_access SET mode='all' WHERE project_id=$1", [project]);
    }
  });
});

describe('отборы', () => {
  it.each(['mine', 'created', 'watching'] as const)('число на отборе «%s» равно длине списка', SLOW, async (scope) => {
    const { counts } = await read();
    const page = await runWithAccount(acc, () => boardTaskPage(me, { scope, includeDone: false, offset: 0 }));
    expect(page.total).toBe(counts[scope]);
    expect(page.total).toBeGreaterThan(0);
  });

  it('показанное блоками второй раз в списке не идёт, подробности дочитываются', SLOW, async () => {
    const all = await runWithAccount(acc, () => boardTaskPage(me, { scope: 'mine', includeDone: false, offset: 0 }));
    const rest = await runWithAccount(acc, () => boardTaskPage(me, { scope: 'mine', includeDone: false, offset: 0, exclude: [ids['делаю']!] }));
    expect(rest.total).toBe(all.total - 1);
    const rows = await runWithAccount(acc, () => withWorkDetails(me, all.items));
    expect(rows.find((r) => r.id === ids['делаю'])).toMatchObject({ columnName: 'active', columnStage: 'active', estimate: 3, path: { current: 1 }, release: { title: 'Релиз 3.5' } });
  });
});

describe('замер', () => {
  it('30 тысяч задач, 5 тысяч на досках, 600 своих — экран отвечает без долгих запросов', SLOW, async () => {
    await bypassQuery(
      `INSERT INTO records (account_id, object_type_id, title, status_id, author_id, project_id, data, due_at)
       SELECT $1, $2, 'Объём ' || i, CASE WHEN i % 3 = 0 THEN $3::bigint ELSE $4::bigint END,
              CASE WHEN i % 20 = 0 THEN $5::bigint ELSE $6::bigint END, $7, jsonb_build_object('estimate', i % 8, 'priority', i % 4), now() + (i % 60) * interval '1 day'
         FROM generate_series(1, 30000) i`,
      [acc, taskType, statuses.get('done'), statuses.get('in_progress'), me.userId, other, project]);
    await bypassQuery(
      `INSERT INTO record_locations (account_id, record_id, board_id, column_id, is_primary)
       SELECT $1, r.id, $2, $3, true FROM records r WHERE r.account_id=$1 AND r.title LIKE 'Объём %' ORDER BY r.id LIMIT 5000`,
      [acc, board, columns.get(`${board}:active`)]);
    await bypassQuery(
      `INSERT INTO record_assignees (record_id, user_id, role)
       SELECT r.id, CASE WHEN r.id % 8 = 0 THEN $2::bigint ELSE $3::bigint END, 'assignee' FROM records r WHERE r.account_id=$1 AND r.title LIKE 'Объём %'`,
      [acc, me.userId, other]);
    await bypassQuery(
      `INSERT INTO dev_sprint_records (account_id, sprint_id, record_id)
       SELECT $1, (SELECT id FROM dev_board_sprints WHERE account_id=$1), l.record_id FROM record_locations l
        WHERE l.account_id=$1 AND l.board_id=$2 ON CONFLICT DO NOTHING`, [acc, board]);
    await bypassQuery(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload)
       SELECT l.record_id, $2, 'status_change', '', '{"fromKey":"new","toKey":"in_progress"}'::jsonb
         FROM record_locations l, generate_series(1, 5) WHERE l.account_id=$1`, [acc, other]);
    for (const table of ['records', 'record_locations', 'record_assignees', 'dev_sprint_records', 'record_actions']) await bypassQuery(`ANALYZE ${table}`);

    const median = (ms: readonly number[]): number => Math.round([...ms].sort((a, b) => a - b)[Math.floor(ms.length / 2)]!);
    const page = (): ReturnType<typeof boardTaskPage> => boardTaskPage(me, { scope: 'mine', includeDone: false, offset: 0 });
    const lines: string[] = [];
    /** Старый и новый код по очереди: соседние тесты мешают обоим одинаково. Ответы обязаны совпасть. */
    const compare = async (name: string, mode: 'экран' | 'список', run: () => Promise<unknown>): Promise<number[]> => {
      const ms: Record<'старый' | 'новый', number[]> = { старый: [], новый: [] };
      let bytes = 0;
      for (let i = 0; i < 7; i += 1) {
        let started = performance.now();
        const old = await asBefore(mode, run);
        ms.старый.push(performance.now() - started);
        started = performance.now();
        const fresh = await run();
        ms.новый.push(performance.now() - started);
        bytes = Buffer.byteLength(JSON.stringify(fresh));
        expect(fresh).toEqual(old);
      }
      for (const [code, all] of Object.entries(ms)) {
        lines.push(`[замер #388] ${name}, ${code} код: медиана ${median(all)} мс, все ${all.map(Math.round).join('/')} мс`);
      }
      lines.push(`[замер #388] ${name}: ответ ${Math.round(bytes / 1024)} КБ`);
      return ms.новый;
    };

    const fresh = await compare('экран', 'экран', () => read());
    const detailed = (): Promise<unknown> => runWithAccount(acc, async () => withWorkDetails(me, (await page()).items));
    await compare('список с подробностями', 'список', detailed);
    const plain = (): Promise<unknown> => runWithAccount(acc, page);
    await compare('список без подробностей', 'список', plain);
    console.log(lines.join('\n'));
    expect((await read()).sprint.items.length).toBeLessThanOrEqual(50);
    expect(Math.min(...fresh)).toBeLessThan(3000);
  });
});
