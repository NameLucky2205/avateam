// Экран «Проекты» (GitLab #389) на настоящей PostgreSQL: числа строки — те же, что на экранах
// проекта, закрытое человеку не видно, число запросов не растёт с числом проектов.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import { createRecord, setStatus, type Viewer } from '../records.js';
import { createBoard } from './boards.js';
import { readNavCounts } from './nav-counts.js';
import { saveRelease, setTaskRelease } from './product-release-actions.js';
import { saveProjectCode } from './project-code.js';
import { readProjectsOverview, versionOfRef } from './projects-overview.js';

const SLOW = 90_000;
const run = <T>(fn: () => Promise<T>): Promise<T> => runWithAccount(1, fn);

it('номер версии берётся только из тега: имя ветки наружу не уходит', () => {
  expect(versionOfRef('v1.2.0')).toBe('1.2.0');
  expect(versionOfRef('0.7.0-rc2')).toBe('0.7.0-rc2');
  for (const ref of ['main', 'release/1.2', '20261214', 'fix-1.2.0']) expect(versionOfRef(ref)).toBeNull();
});

describe('сводка проектов', () => {
  const tag = `povw-${Date.now()}`;
  const users: number[] = [];
  const projects: number[] = [];
  let owner: Viewer;
  let member: Viewer;
  let product: number;
  let part: number;
  let hidden: number;
  let release: { boardId: number; releaseId: number };

  const form = (extra: Record<string, unknown>) => ({ kind: 'internal', codeMode: null, externalUrl: '', repoIds: [], ...extra });
  async function makeProject(title: string, mode: 'all' | 'private'): Promise<number> {
    const id = Number((await createRecord({ objectTypeKey: 'project', title: `${title} ${tag}`, data: {}, assigneeIds: [owner.userId] }, owner.userId)).id);
    projects.push(id);
    await pool.query(
      `INSERT INTO project_access (project_id, account_id, owner_id, mode) VALUES ($1, 1, $2, $3)
       ON CONFLICT (project_id) DO UPDATE SET mode = EXCLUDED.mode`, [id, owner.userId, mode]);
    return id;
  }
  async function task(title: string, projectId: number, opts: { done?: boolean; dueAt?: string; intake?: boolean } = {}): Promise<number> {
    const id = Number((await createRecord({
      objectTypeKey: 'task', title: `${title} ${tag}`, statusKey: 'new', projectId, data: { _dev: true }, assigneeIds: [],
    }, owner.userId)).id);
    if (opts.dueAt) await pool.query('UPDATE records SET due_at = $2 WHERE account_id = 1 AND id = $1', [id, opts.dueAt]);
    if (opts.intake) {
      await pool.query(`INSERT INTO dev_intake_state (record_id, account_id, state) VALUES ($1, 1, 'open')
        ON CONFLICT (record_id) DO UPDATE SET state = 'open'`, [id]);
    }
    if (opts.done) await setStatus(id, 'done', owner.userId, { role: 'owner' });
    return id;
  }
  /** Карточка в первой колонке доски. */
  const place = (recordId: number, boardId: number) => pool.query(
    `INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank, is_primary)
     SELECT 1, $1::bigint, $2::bigint, (SELECT id FROM board_columns WHERE board_id = $2 ORDER BY position LIMIT 1), 1, true
     ON CONFLICT (record_id, board_id) DO NOTHING`, [recordId, boardId]);
  const rowOf = async (id: number, viewer: Viewer) => (await readProjectsOverview(viewer)).projects.find((p) => p.id === id);
  const productOf = async (viewer: Viewer) => (await readProjectsOverview(viewer)).products.find((p) => p.id === product);

  beforeAll(() => run(async () => {
    const boss = (await pool.query<{ id: string }>(
      `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`)).rows[0]!;
    owner = { userId: Number(boss.id), role: 'owner', isStaff: true };
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO users (account_id, login, name, role, status, kind) VALUES (1, $1, 'Участник', 'member', 'active', 'staff') RETURNING id`, [`${tag}-member`]);
    users.push(Number(rows[0]!.id));
    member = { userId: Number(rows[0]!.id), role: 'member', isStaff: true };

    product = await makeProject('Продукт', 'private');
    part = await makeProject('Часть', 'all');
    hidden = await makeProject('Закрытый', 'private');
    await saveProjectCode(product, form({ isProductRoot: true }), owner);
    await saveProjectCode(part, form({ parentId: product }), owner);
    const work = (await createBoard({ name: `Работа ${tag}`, projectId: part }, owner.userId, owner)).id;
    await createBoard({ name: `Тайная ${tag}`, projectId: hidden }, owner.userId, owner);

    await task('Просрочена', part, { dueAt: '2020-01-01T09:00:00Z' });
    await task('Во входящих', part, { intake: true });
    const secret = await task('Тайная', hidden);
    const child = await task('Во входящих, скрыта родителем', part, { intake: true });
    await pool.query('UPDATE records SET parent_id = $2 WHERE account_id = 1 AND id = $1', [child, secret]);
    const queued = await task('В очереди', part);
    await place(queued, work);

    const endsOn = new Date(Date.now() + 28 * 86_400_000).toISOString().slice(0, 10);
    const board = await createBoard({ name: `Выпуск ${tag}`, kind: 'milestones', projectId: product }, owner.userId, owner);
    release = { boardId: board.id, releaseId: (await saveRelease(board.id, { version: '1.0', endsOn }, owner)).id };
    await setTaskRelease([await task('Готовая', part, { done: true }), queued], release.releaseId, owner);
  }), SLOW);

  afterAll(() => run(async () => {
    const recs = (await pool.query<{ id: string }>(
      'SELECT id FROM records WHERE account_id = 1 AND (project_id = ANY($1::bigint[]) OR id = ANY($1::bigint[]))', [projects])).rows.map((r) => Number(r.id));
    await pool.query('UPDATE records SET parent_id = NULL WHERE id = ANY($1::bigint[])', [recs]);
    await pool.query('DELETE FROM dev_releases WHERE board_id IN (SELECT id FROM boards WHERE project_id = ANY($1::bigint[]))', [projects]);
    for (const table of ['record_locations', 'record_assignees', 'record_actions']) {
      await pool.query(`DELETE FROM ${table} WHERE record_id = ANY($1::bigint[])`, [recs]);
    }
    await pool.query('DELETE FROM boards WHERE project_id = ANY($1::bigint[])', [projects]);
    await pool.query('UPDATE project_code SET parent_project_id = NULL WHERE project_id = ANY($1::bigint[])', [projects]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[]) AND NOT id = ANY($2::bigint[])', [recs, projects]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [projects]);
    await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
  }), SLOW);

  it('«Разбор» и «Бэклог» в строке — те же числа, что на вкладках, у каждого человека свои', () => run(async () => {
    for (const viewer of [owner, member]) {
      const { intake, backlog } = await readNavCounts(part, viewer);
      expect(await rowOf(part, viewer)).toMatchObject({ intake, backlog });
    }
    expect((await rowOf(part, owner))!.intake).toBe((await rowOf(part, member))!.intake + 1);
  }), SLOW);

  it('строка и карточка продукта: просрочка, доля в релизе, состав', () => run(async () => {
    const row = (await rowOf(part, owner))!;
    expect(row).toMatchObject({ parentId: product, product: { id: product }, hasOwner: true });
    expect(row.tasks.overdue).toBe(1);
    expect(row.release).toMatchObject({ boardId: release.boardId, total: 2, closed: 1, percent: 50 });
    expect(await productOf(owner)).toMatchObject({
      projects: 2, schemeProjectId: null, stages: [], prod: null, test: null, openReleases: 1, release: { boardId: release.boardId, total: 2, closed: 1 },
    });

    // Схема выкладки только с «prod» отдаёт stages: ['prod'] без шага «test» (GitLab #426).
    await pool.query('INSERT INTO project_deploy_schemes (project_id, account_id, enabled) VALUES ($1, 1, true)', [product]);
    await pool.query("INSERT INTO project_deploy_stages (project_id, account_id, name, kind, position) VALUES ($1, 1, 'Прод', 'prod', 0)", [product]);
    try {
      expect(await productOf(owner)).toMatchObject({ schemeProjectId: product, stages: ['prod'] });
    } finally {
      await pool.query('DELETE FROM project_deploy_stages WHERE account_id = 1 AND project_id = $1', [product]);
      await pool.query('DELETE FROM project_deploy_schemes WHERE account_id = 1 AND project_id = $1', [product]);
    }
  }), SLOW);

  it('нечитаемая оценка — это «без оценки», а не упавший экран', () => run(async () => {
    const id = await makeProject('Спринт', 'all');
    const board = (await createBoard({ name: `Спринт ${tag}`, kind: 'sprint', projectId: id }, owner.userId, owner)).id;
    for (const estimate of ['много', '5']) {
      const card = await task(`Оценка ${estimate}`, id);
      await pool.query(`UPDATE records SET data = data || jsonb_build_object('estimate', $2::text) WHERE account_id = 1 AND id = $1`, [card, estimate]);
      await place(card, board);
    }
    expect((await rowOf(id, owner))!.sprint).toMatchObject({ boardId: board, tasks: 2, points: 5, donePoints: 0 });
  }), SLOW);

  it('закрытый проект, продукт и его релиз участнику не видны ни строкой, ни названием', () => run(async () => {
    const seen = await readProjectsOverview(member);
    expect(seen.projects.map((p) => p.id)).not.toContain(hidden);
    expect(await productOf(member)).toBeUndefined();
    expect(seen.projects.find((p) => p.id === part)).toMatchObject({ parentId: null, product: null, release: null });
    for (const word of ['Продукт', 'Закрытый', 'Выпуск']) expect(JSON.stringify(seen)).not.toContain(`${word} ${tag}`);
  }), SLOW);

  it('число запросов не растёт с числом проектов', () => run(async () => {
    const count = async (): Promise<number> => {
      const spy = vi.spyOn(pool, 'query');
      try { await readProjectsOverview(owner); return spy.mock.calls.length; } finally { spy.mockRestore(); }
    };
    await count();
    const before = await count();
    for (let i = 0; i < 4; i += 1) {
      const id = await makeProject(`Ещё ${i}`, 'all');
      await createBoard({ name: `Доска ${i} ${tag}`, projectId: id }, owner.userId, owner);
      await task('Задача', id);
    }
    // Первое чтение после правок заново наполняет общие справочники — оно не в счёт.
    await count();
    expect(await count()).toBe(before);
  }), SLOW);
});
