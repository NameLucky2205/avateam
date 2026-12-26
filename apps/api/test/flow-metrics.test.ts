import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createBoard } from '../src/dev/boards.js';
import { flowMetrics, managerReport } from '../src/dev/reports.js';
import type { Viewer } from '../src/records.js';
import { testActorId } from './task-fixture.js';

/**
 * Метрики потока считаются по настоящей истории, а не «0 ч».
 *
 * Жучок №166 (QA, 17.10.2026): «Время выполнения 0 ч» при 117 выполненных и
 * «Время цикла —». Здесь четыре задачи, по одной на каждую причину:
 * родилась закрытой, старая история без toKey, доска без проекции статуса
 * (закрыта переносом в «Готово»), переоткрыта и не закрыта.
 */
const MARK = `FLOW-${Date.now()}`;
const SLOW = { timeout: 60000 };
const HOUR = 3600_000;
const DAY = 24 * HOUR;
let acc: number;
let actorId: number;

const at = (base: number, back: number): string => new Date(base - back).toISOString();

async function taskStatuses(): Promise<Record<string, number>> {
  const rows = (await pool.query(
    `SELECT s.id, s.key FROM statuses s JOIN object_types ot ON ot.status_set_id = s.status_set_id
      WHERE ot.account_id = $1 AND ot.key = 'task'`, [acc]
  )).rows as Array<{ id: number; key: string }>;
  return Object.fromEntries(rows.map((r) => [r.key, Number(r.id)]));
}

async function task(note: string, statusId: number, createdAt: string, columnId: number, boardId: number): Promise<number> {
  const id = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id, status_id, created_at)
     SELECT $1, id, $2, $3, $4, $5 FROM object_types WHERE account_id = $1 AND key = 'task' LIMIT 1
     RETURNING id`,
    [acc, `${MARK} ${note}`, actorId, statusId, createdAt]
  )).rows[0].id);
  await pool.query(
    `INSERT INTO record_locations (account_id, record_id, board_id, column_id, is_primary) VALUES ($1,$2,$3,$4,TRUE)`,
    [acc, id, boardId, columnId]
  );
  return id;
}

async function event(recordId: number, type: string, payload: Record<string, unknown>, createdAt: string): Promise<void> {
  await pool.query(
    `INSERT INTO record_actions (record_id, author_id, type, payload, created_at) VALUES ($1,$2,$3,$4,$5)`,
    [recordId, actorId, type, JSON.stringify(payload), createdAt]
  );
}

beforeAll(async () => {
  acc = await accountId();
  actorId = await testActorId();
});

afterAll(async () => {
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
  await pool.query(`DELETE FROM boards WHERE name LIKE $1 || '%'`, [MARK]);
});

describe('метрики потока доски', () => {
  it('считает по последнему закрытию, понимает старую историю и колонки, не берёт рождённые закрытыми', SLOW, async () => {
    const st = await taskStatuses();
    const board = await createBoard({ name: `${MARK} доска` }, actorId);
    const col = (stage: string) => board.columns.find((c) => c.stage === stage)!.id;
    const base = Date.now();

    // 1. Родилась закрытой (импорт): закрыта в ту же секунду — в выборку не идёт.
    const born = await task('родилась закрытой', st.done!, at(base, HOUR), col('done'), board.id);
    await event(born, 'status_change', { to: st.done, toKey: 'done' }, at(base, HOUR));

    // 2. Старая история: в событиях только номер статуса, без toKey.
    const old = await task('старая история', st.done!, at(base, 3 * DAY), col('done'), board.id);
    await event(old, 'status_change', { to: st.in_progress }, at(base, 2 * DAY));
    await event(old, 'status_change', { to: st.done }, at(base, DAY));

    // 3. Доска без проекции статуса: закрыта переносом карточки в «Готово».
    const moved = await task('по колонкам', st.in_progress!, at(base, 10 * HOUR), col('done'), board.id);
    await event(moved, 'system', { kind: 'column_move', boardId: board.id, columnId: col('active') }, at(base, 5 * HOUR));
    await event(moved, 'system', { kind: 'column_move', boardId: board.id, columnId: col('done') }, at(base, HOUR));

    // 4. Закрыли и переоткрыли — сейчас в работе, сделанной не считается.
    const reopened = await task('переоткрыта', st.new!, at(base, 3 * DAY), col('backlog'), board.id);
    await event(reopened, 'status_change', { to: st.done, toKey: 'done' }, at(base, 2 * DAY));

    const viewer: Viewer = { userId: actorId, role: 'owner', isStaff: true };
    const flow = await flowMetrics(board.id, viewer);

    expect(flow.doneCount, 'закрыто сейчас: 1, 2, 3').toBe(3);
    expect(flow.leadSamples, 'время выполнения — по 2 и 3').toBe(2);
    expect(flow.cycleSamples, 'время цикла — по 2 и 3').toBe(2);
    // Медиана двух: (2 дня + 9 ч) / 2 и (1 день + 4 ч) / 2.
    expect(flow.leadMedianDays).toBeCloseTo((2 + 9 / 24) / 2, 2);
    expect(flow.cycleMedianDays).toBeCloseTo((1 + 4 / 24) / 2, 2);
  });

  it('у закрытых нет истории — прочерк, а не ноль', SLOW, async () => {
    const st = await taskStatuses();
    const board = await createBoard({ name: `${MARK} без истории` }, actorId);
    const done = board.columns.find((c) => c.stage === 'done')!.id;
    await task('без истории', st.done!, new Date().toISOString(), done, board.id);

    const flow = await flowMetrics(board.id, { userId: actorId, role: 'owner', isStaff: true });

    expect(flow.doneCount).toBe(1);
    expect(flow.leadSamples).toBe(0);
    expect(flow.leadMedianDays).toBeNull();
    expect(flow.cycleMedianDays).toBeNull();
  });

  it('срез по коду и направлению; встречи в скорость не входят (GitLab #361)', SLOW, async () => {
    const st = await taskStatuses();
    const board = await createBoard({ name: `${MARK} срез` }, actorId);
    const done = board.columns.find((c) => c.stage === 'done')!.id;
    const base = Date.now();
    const closed = async (note: string, data: Record<string, unknown>): Promise<number> => {
      const id = await task(note, st.done!, at(base, 3 * DAY), done, board.id);
      await pool.query(`UPDATE records SET data = COALESCE(data, '{}'::jsonb) || $2::jsonb WHERE id = $1`, [id, JSON.stringify(data)]);
      await event(id, 'status_change', { to: st.in_progress, toKey: 'in_progress' }, at(base, 2 * DAY));
      await event(id, 'status_change', { to: st.done, toKey: 'done' }, at(base, DAY));
      return id;
    };
    await closed('фронт', { discipline: 'frontend' });
    await closed('дизайн', { discipline: 'design' });
    await closed('встреча', { _weeekType: 'meet' });
    const linked = await closed('без направления, но с веткой', {});
    await closed('не разобрана', {});
    const repoId = Number((await pool.query(
      `INSERT INTO git_repos (account_id, provider, base_url, project_path, title, origin)
       VALUES ($1, 'gitlab', 'https://git.example.test', $2, 'Срез отчётов', 'manual') RETURNING id`,
      [acc, `team/${MARK.toLowerCase()}-slice`])).rows[0].id);
    try {
      await pool.query(
        `INSERT INTO git_links (account_id, record_id, repo_id, kind, ref) VALUES ($1, $2, $3, 'branch', 'feature/x')`,
        [acc, linked, repoId]);
      const viewer: Viewer = { userId: actorId, role: 'owner', isStaff: true };

      const all = await flowMetrics(board.id, viewer);
      expect(all.basis).toEqual({ slice: 'all', discipline: null, tasks: 5, boardTasks: 5, meetings: 1 });
      expect(all.doneCount, 'встреча в выполненные не входит').toBe(4);
      expect(all.leadSamples).toBe(4);

      const code = await flowMetrics(board.id, viewer, { slice: 'code', discipline: null });
      expect(code.basis).toMatchObject({ tasks: 2, boardTasks: 5, meetings: 0 });
      expect(code.doneCount, 'фронт и задача с веткой').toBe(2);

      const nocode = await flowMetrics(board.id, viewer, { slice: 'nocode', discipline: null });
      expect(nocode.basis).toMatchObject({ tasks: 1, meetings: 0 });
      expect(nocode.doneCount).toBe(1);

      const unsorted = await flowMetrics(board.id, viewer, { slice: 'unsorted', discipline: null });
      expect(unsorted.basis, 'встреча и неразобранная').toMatchObject({ tasks: 2, meetings: 1 });
      expect(unsorted.doneCount).toBe(1);

      const design = await flowMetrics(board.id, viewer, { slice: 'all', discipline: 'design' });
      expect(design.basis).toMatchObject({ tasks: 1, discipline: 'design' });

      const manager = await managerReport(board.id, viewer, { slice: 'code', discipline: null });
      expect(manager.basis).toMatchObject({ slice: 'code', tasks: 2, boardTasks: 5 });
      expect(manager.unassigned, 'без исполнителя — только задачи среза').toBe(2);
    } finally {
      await pool.query('DELETE FROM git_links WHERE repo_id = $1', [repoId]);
      await pool.query('DELETE FROM git_repos WHERE id = $1', [repoId]);
    }
  });
});
