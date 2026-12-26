// «Отчёты» на реальной PostgreSQL: числа, списки под ними и права (GitLab #396).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import { createRecord, type Viewer } from '../records.js';
import { createBoard } from './boards.js';
import { readReportMain, readReportTasks, type ReportMain } from './report-main.js';
import { NO_REPORT_FILTER } from './report-slice.js';

const SLOW = { timeout: 90_000 };
const DAY = 86_400_000;
const ago = (days: number): Date => new Date(Date.now() - days * DAY);
const day = (days: number): string => ago(days).toISOString().slice(0, 10);

describe('Отчёты проекта (#396)', () => {
  const tag = `reports-test-${Date.now()}`;
  let owner: Viewer;
  let stranger: Viewer;
  let projectId: number;
  let boardId: number;
  const columns = new Map<string, number>();
  const projects: number[] = [];
  const made: Record<'fast' | 'slow' | 'stuck' | 'design', number> = { fast: 0, slow: 0, stuck: 0, design: 0 };
  const run = <T>(fn: () => Promise<T>): Promise<T> => runWithAccount(1, fn);

  async function task(name: string, status: string, column: string, data: Record<string, unknown>, moves: Array<[daysAgo: number, from: string, to: string]>): Promise<number> {
    const id = Number((await createRecord({
      objectTypeKey: 'task', title: `${name} ${tag}`, statusKey: status, projectId, data: { _dev: true, ...data }, assigneeIds: [owner.userId],
    }, owner.userId)).id);
    await pool.query('INSERT INTO record_locations (account_id, record_id, board_id, column_id, is_primary) VALUES (1, $1, $2, $3, true)', [id, boardId, columns.get(column)]);
    await pool.query("INSERT INTO dev_intake_state (record_id, account_id, state, triaged_at) VALUES ($1, 1, 'accepted', $2) ON CONFLICT (record_id) DO UPDATE SET state = 'accepted', triaged_at = EXCLUDED.triaged_at", [id, ago(26)]);
    await pool.query('DELETE FROM record_actions WHERE record_id = $1', [id]);
    for (const [days, from, to] of moves) {
      await pool.query(
        "INSERT INTO record_actions (record_id, author_id, type, text, payload, created_at) VALUES ($1, $2, 'status_change', '', $3::jsonb, $4)",
        [id, owner.userId, JSON.stringify({ fromKey: from, toKey: to }), ago(days)]);
    }
    await pool.query('UPDATE records SET created_at = $2, status_since = $3 WHERE id = $1', [id, ago(27), ago(moves.at(-1)?.[0] ?? 27)]);
    return id;
  }
  async function sprint(name: string, state: 'active' | 'closed', from: number, to: number, ids: number[], completed: number[]): Promise<void> {
    const id = (await pool.query<{ id: string }>(
      `INSERT INTO dev_board_sprints (account_id, board_id, name, state, starts_on, ends_on, started_at, closed_at, summary)
       VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8::jsonb) RETURNING id`,
      [boardId, name, state, day(from), day(to), ago(from), state === 'closed' ? ago(to) : null, JSON.stringify(state === 'closed' ? { completedRecordIds: completed } : {})])).rows[0]!.id;
    for (const record of ids) {
      await pool.query('INSERT INTO dev_sprint_records (account_id, sprint_id, record_id, added_at) VALUES (1, $1, $2, $3)', [id, record, ago(from)]);
    }
  }
  const report = (over: Partial<Parameters<typeof readReportMain>[0]> = {}): Promise<ReportMain> =>
    readReportMain({ projectId, periods: 6, filter: NO_REPORT_FILTER, ...over }, owner);

  beforeAll(async () => {
    await run(async () => {
      const row = (await pool.query<{ id: number }>("SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1")).rows[0]!;
      owner = { userId: Number(row.id), role: 'owner', isStaff: true };
      const other = (await pool.query<{ id: number }>(
        "INSERT INTO users (account_id, login, name, role, kind, status) VALUES (1, $1, 'Посторонний', 'member', 'client', 'active') RETURNING id", [tag])).rows[0]!;
      stranger = { userId: Number(other.id), role: 'member', isStaff: false };
      projectId = Number((await createRecord({ objectTypeKey: 'project', title: `Отчёты ${tag}`, data: {}, assigneeIds: [] }, owner.userId)).id);
      projects.push(projectId);
      const board = await createBoard({ name: `Доска ${tag}`, projectId }, owner.userId, owner);
      boardId = board.id;
      for (const c of board.columns) if (!columns.has(c.stage)) columns.set(c.stage, c.id);
      const first = board.columns[0]!.id;
      for (const stage of ['backlog', 'active', 'review', 'done']) if (!columns.has(stage)) columns.set(stage, first);
      made.fast = await task('Быстрая', 'done', 'done', { estimate: 3, discipline: 'backend' }, [[20, 'new', 'in_progress'], [18, 'in_progress', 'review'], [17, 'review', 'done']]);
      made.slow = await task('С возвратом', 'done', 'done', { estimate: 5, discipline: 'backend' },
        [[22, 'new', 'in_progress'], [20, 'in_progress', 'review'], [19, 'review', 'in_progress'], [17, 'in_progress', 'review'], [16, 'review', 'done']]);
      made.stuck = await task('Ждёт проверки', 'review', 'review', { estimate: 8, discipline: 'backend' }, [[9, 'new', 'in_progress'], [4, 'in_progress', 'review']]);
      made.design = await task('Макет', 'done', 'done', { estimate: 2, discipline: 'design' }, [[8, 'new', 'in_progress'], [5, 'in_progress', 'done']]);
      await sprint('Спринт 1', 'closed', 24, 14, [made.fast, made.slow], [made.fast, made.slow]);
      await sprint('Спринт 2', 'active', 13, -2, [made.stuck, made.design], []);
    });
  }, SLOW.timeout);

  afterAll(async () => {
    await run(async () => {
      const recs = (await pool.query<{ id: string }>('SELECT id FROM records WHERE account_id = 1 AND (project_id = ANY($1::bigint[]) OR id = ANY($1::bigint[]))', [projects])).rows.map((r) => Number(r.id));
      await pool.query('DELETE FROM dev_board_sprints WHERE account_id = 1 AND board_id IN (SELECT id FROM boards WHERE project_id = ANY($1::bigint[]))', [projects]);
      for (const table of ['dev_intake_state', 'record_locations', 'record_assignees', 'record_actions', 'record_pages']) {
        await pool.query(`DELETE FROM ${table} WHERE record_id = ANY($1::bigint[])`, [recs]);
      }
      await pool.query('DELETE FROM boards WHERE account_id = 1 AND project_id = ANY($1::bigint[])', [projects]);
      await pool.query('DELETE FROM records WHERE account_id = 1 AND id = ANY($1::bigint[]) AND NOT id = ANY($2::bigint[])', [recs, projects]);
      await pool.query('DELETE FROM records WHERE account_id = 1 AND id = ANY($1::bigint[])', [projects]);
      await pool.query('DELETE FROM users WHERE account_id = 1 AND login = $1', [tag]);
    });
  }, SLOW.timeout);

  it('скорость и возвраты по спринтам — с номерами задач под каждым числом', () => run(async () => {
    const r = await report();
    expect(r.mode).toBe('sprints');
    expect(r.speed).toMatchObject({ unit: 'points', average: 8, averageOver: 1, previousAverage: null });
    expect(r.periods.map((p) => [p.name, p.state, p.value, p.returns])).toEqual([['Спринт 1', 'closed', 8, 1], ['Спринт 2', 'active', 2, 0]]);
    expect([...r.periods[0]!.doneIds].sort()).toEqual([made.fast, made.slow].sort());
    expect(r.periods[0]!.returnedIds).toEqual([made.slow]);
    expect(r.returns).toMatchObject({ total: 1, ids: [made.slow], top: { id: made.slow, count: 1 } });
  }), SLOW.timeout);

  it('шаги пути: среднее по прошедшим, отдельно — кто стоит сейчас', () => run(async () => {
    const { path, longest } = await report();
    const step = (key: string) => path.steps.find((s) => s.key === key)!;
    expect(step('triage')).toMatchObject({ avgDays: 1 });
    expect(step('review')).toMatchObject({ avgDays: 1.5, standing: 1, standingTasks: [{ id: made.stuck, days: 4 }] });
    expect(longest.find((t) => t.id === made.stuck)).toMatchObject({ title: `Ждёт проверки ${tag}` });
    expect(path.cycle.toProd).toBe(false);
  }), SLOW.timeout);

  it('срез «без кода» считает только свои задачи', () => run(async () => {
    const r = await report({ filter: { slice: 'nocode', discipline: null } });
    expect(r.periods.flatMap((p) => p.doneIds)).toEqual([made.design]);
    expect(r.returns.total).toBe(0);
  }), SLOW.timeout);

  it('над проектами считает по неделям', () => run(async () => {
    const r = await report({ projectId: null });
    expect(r.mode).toBe('weeks');
    expect(r.periods).toHaveLength(6);
    expect(r.periods.flatMap((p) => p.doneIds)).toEqual(expect.arrayContaining([made.fast, made.slow, made.design]));
  }), SLOW.timeout);

  it('оценка словом и спринт без оценок — считаем задачами и говорим об этом', () => run(async () => {
    await pool.query(`UPDATE records SET data = jsonb_set(data, '{estimate}', '"много"') WHERE id = ANY($1::bigint[])`, [[made.fast, made.slow]]);
    expect((await report()).speed).toMatchObject({ unit: 'tasks', estimated: 'some', average: 2 });
  }), SLOW.timeout);

  it('посторонний: проект — 404, в общем отчёте и списке его задач нет', () => run(async () => {
    await expect(readReportMain({ projectId, periods: 6, filter: NO_REPORT_FILTER }, stranger)).rejects.toMatchObject({ status: 404 });
    const own = await readReportMain({ projectId: null, periods: 6, filter: NO_REPORT_FILTER }, stranger);
    expect(own.speed).toBeNull();
    expect(own.releases).toEqual([]);
    const seen = [...own.returns.ids, ...own.path.steps.flatMap((s) => [...s.passed, ...s.standingTasks].map((t) => t.id)), ...own.periods.flatMap((p) => [...p.doneIds, ...p.returnedIds])];
    for (const id of Object.values(made)) expect(seen).not.toContain(id);
    expect(await readReportTasks(Object.values(made), stranger)).toEqual([]);
    expect((await readReportTasks([made.stuck, made.fast], owner)).map((t) => t.id)).toEqual([made.stuck, made.fast]);
  }), SLOW.timeout);
});
