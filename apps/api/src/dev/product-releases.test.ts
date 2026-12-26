// Релизы продукта (GitLab #386): состав из двух проектов, доли, права четырёх ролей во всех
// выдачах, закрытие со скрытыми задачами, замер и откат миграции. На настоящей PostgreSQL.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bypassConnect, bypassQuery, pool, runWithAccount } from '../db.js';
import { accountTimezone } from '../metamodel.js';
import { createRecord, getRecord, setStatus, type Viewer } from '../records.js';
import { recordHistory } from '../records/history.js';
import { MILESTONE_CARD_SQL, RELEASE_OPEN_SQL } from './backlog-sql.js';
import { readBacklog } from './backlog.js';
import { archiveBoards, createBoard, listBoards, unarchiveBoards } from './boards.js';
import { readMyWork } from './my-work.js';
import { releaseDates, saveRelease, setTaskRelease } from './product-release-actions.js';
import { readReleases, releaseCandidates, releaseChangeText, releaseChoices, releasePercent, releasesOfTasks } from './product-releases.js';
import { hiddenProjectRecordIds } from './project-access.js';
import { getProjectCode, saveProjectCode } from './project-code.js';
import { projectDeleteCheck, projectDeleteProblem } from './project-delete.js';
import { closeReleaseBoard, isReleaseCloseQuestion, previewReleaseClose } from './release-close.js';
import { readRoadmap } from './roadmap.js';
import { localDay } from './sprint-due.js';

const SLOW = 90_000;
const run = <T>(fn: () => Promise<T>): Promise<T> => runWithAccount(1, fn);

/*
 * Запросы чтения релиза, какими они были до правки плана. Нужны для сверки — состав обязан
 * совпасть — и для замера старого и нового кода на одних данных.
 */
const OLD_COMPOSITION = `
  SELECT t.release_id, t.record_id FROM dev_release_tasks t
   WHERE t.account_id = $1 AND t.release_id = ANY($2::bigint[]) AND t.removed_at IS NULL
  UNION
  SELECT rel.id, r.id
    FROM dev_releases rel JOIN boards b ON b.id = rel.board_id
    JOIN record_locations l ON l.board_id = b.id AND l.account_id = $1
    JOIN records r ON r.id = l.record_id
   WHERE rel.account_id = $1 AND rel.id = ANY($2::bigint[]) AND r.deleted_at IS NULL AND NOT ${MILESTONE_CARD_SQL}
  UNION
  SELECT rel.id, sub.id
    FROM dev_releases rel JOIN boards b ON b.id = rel.board_id
    JOIN record_locations l ON l.board_id = b.id AND l.account_id = $1
    JOIN records r ON r.id = l.record_id
    JOIN records sub ON sub.parent_id = r.id AND sub.account_id = $1
   WHERE rel.account_id = $1 AND rel.id = ANY($2::bigint[]) AND r.deleted_at IS NULL AND ${MILESTONE_CARD_SQL}`;
const OLD_MEMBERSHIPS = `
  SELECT found.record_id AS "recordId", rel.id AS "releaseId", b.project_id AS "productId",
         ${RELEASE_OPEN_SQL} AS open, min(found.strength) > 0 AS "viaBoard"
    FROM (
      SELECT t.record_id, t.release_id, 0 AS strength FROM dev_release_tasks t
       WHERE t.account_id = $1 AND t.record_id = ANY($2::bigint[]) AND t.removed_at IS NULL
      UNION ALL
      SELECT r.id, rel.id, CASE WHEN ${MILESTONE_CARD_SQL} THEN 3 ELSE 1 END
        FROM records r JOIN record_locations l ON l.record_id = r.id JOIN dev_releases rel ON rel.board_id = l.board_id
        JOIN boards b ON b.id = l.board_id
       WHERE r.account_id = $1 AND r.id = ANY($2::bigint[])
      UNION ALL
      SELECT r.id, rel.id, 2
        FROM records r JOIN records up ON up.id = r.parent_id AND up.deleted_at IS NULL
        JOIN record_locations l ON l.record_id = up.id JOIN dev_releases rel ON rel.board_id = l.board_id
       WHERE r.account_id = $1 AND r.id = ANY($2::bigint[])
         AND NOT EXISTS (SELECT 1 FROM record_locations pl WHERE pl.board_id = l.board_id AND pl.record_id = up.parent_id)
    ) found
    JOIN dev_releases rel ON rel.id = found.release_id
    JOIN boards b ON b.id = rel.board_id AND b.archived_at IS NULL
   GROUP BY found.record_id, rel.id, b.project_id, b.closed_at, b.archived_at
   ORDER BY found.record_id, ${RELEASE_OPEN_SQL} DESC, min(found.strength), rel.id DESC`;
const QUERY_NAMES: ReadonlyArray<readonly [string, string]> = [
  ['состав', 'AS want(id)'], ['чей релиз', 'AS task(id)'], ['доли', 'AS pair(release_id, record_id)'],
];
function oldSql(sql: string): string {
  if (sql.includes('AS want(id)')) return OLD_COMPOSITION;
  if (sql.includes('AS task(id)')) return OLD_MEMBERSHIPS;
  if (!sql.includes('AS pair(release_id, record_id)')) return sql;
  const old = sql
    .replace(/CROSS JOIN LATERAL \(SELECT \* FROM records WHERE id = pair\.record_id[^)]*\) r\n/, 'JOIN records r ON r.id = pair.record_id\n')
    .replace('WHERE NOT EXISTS', 'WHERE r.account_id = $1 AND r.deleted_at IS NULL AND NOT EXISTS');
  expect(old).toContain('JOIN records r ON r.id = pair.record_id\n');
  expect(old).toContain('WHERE r.account_id = $1 AND r.deleted_at IS NULL');
  return old;
}
interface Call { name: string; sql: string; params: unknown[] }
/** Чтение прежними или новыми запросами: ответ, время и сами запросы. */
async function readWith<T>(code: 'прежний' | 'новый', read: () => Promise<T>): Promise<{ answer: T; ms: number; calls: Call[]; replaced: number }> {
  const original = pool.query.bind(pool) as (...args: unknown[]) => unknown;
  const calls: Call[] = [];
  let replaced = 0;
  const spy = vi.spyOn(pool, 'query').mockImplementation(((sql: unknown, ...rest: unknown[]) => {
    if (typeof sql !== 'string') return original(sql, ...rest);
    const text = code === 'прежний' ? oldSql(sql) : sql;
    if (text !== sql) replaced += 1;
    const name = QUERY_NAMES.find(([, mark]) => sql.includes(mark))?.[0] ?? sql.trim().replace(/\s+/g, ' ').slice(0, 40);
    calls.push({ name, sql: text, params: (rest[0] as unknown[] | undefined) ?? [] });
    return original(text, ...rest);
  }) as typeof pool.query);
  try {
    const from = performance.now();
    const answer = await read();
    return { answer, ms: performance.now() - from, calls, replaced };
  } finally {
    spy.mockRestore();
  }
}

describe('чистые правила', () => {
  it('доля округляется вниз, пустой релиз — ноль', () => {
    expect(releasePercent(999, 1000)).toBe(99);
    expect(releasePercent(0, 0)).toBe(0);
  });
  it('закрытый для человека релиз в строке ленты не упоминается', () => {
    expect(releaseChangeText('А', 'Б')).toBe('релиз задачи: «А» → «Б»');
    expect(releaseChangeText(null, 'Б')).toBe('задача добавлена в релиз «Б»');
    expect(releaseChangeText('А', null)).toBe('задача убрана из релиза «А»');
    expect(releaseChangeText(null, null)).toBe('изменён релиз задачи');
  });
  it('срок релиза: начало ставится само, заданное не меняется, очистка убирает обе даты', () => {
    const today = '2026-12-13';
    expect(releaseDates(null, '2027-01-15', today)).toEqual({ startsOn: today, endsOn: '2027-01-15' });
    expect(releaseDates(null, '2026-12-01', today)).toEqual({ startsOn: '2026-12-01', endsOn: '2026-12-01' });
    expect(releaseDates('2026-11-01', '2026-12-01', today)).toEqual({ startsOn: '2026-11-01', endsOn: '2026-12-01' });
    expect(releaseDates('2026-11-01', null, today)).toEqual({ startsOn: null, endsOn: null });
    expect(() => releaseDates('2026-11-01', '2026-10-31', today)).toThrow('01.11.2026');
  });
});

describe('релизы продукта (#386)', () => {
  const tag = `prel-${Date.now()}`;
  const secret = `Секретный продукт ${tag}`;
  const part = `Проект-часть ${tag}`;
  const users: number[] = [];
  const projects: number[] = [];
  /** Видит всё. */
  let owner: Viewer;
  /** Видит продукт, но не проект Б: вправе управлять досками продукта. */
  let productAdmin: Viewer;
  /** Видит проект Б, но не продукт. */
  let partMember: Viewer;
  /**
   * Внешний участник. В список доступа закрытого проекта база его не пускает, поэтому у него
   * свои продукт и проект: открыты всем, а он в них исполнитель.
   */
  let guest: Viewer;
  let guestProduct: number;
  let guestProject: number;
  let guestTask: number;
  let guestRelease: { boardId: number; releaseId: number };
  let product: number;
  let project: number;
  let first: { boardId: number; releaseId: number };
  let second: { boardId: number; releaseId: number };
  let ownOpen: number;
  let partOpen: number;
  let partDone: number;

  const form = (extra: Record<string, unknown>) => ({ kind: 'internal', codeMode: null, externalUrl: '', repoIds: [], ...extra });
  async function user(name: string, role: 'admin' | 'member', kind: 'staff' | 'client'): Promise<Viewer> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO users (account_id, login, name, role, status, kind) VALUES (1, $1, $2, $3, 'active', $4) RETURNING id`,
      [`${tag}-${name}`, name, role, kind]);
    users.push(Number(rows[0]!.id));
    return { userId: Number(rows[0]!.id), role, isStaff: kind === 'staff' };
  }
  async function makeProject(title: string, allowed: readonly Viewer[], assigneeIds: number[] = [owner.userId], mode: 'selected' | 'all' = 'selected'): Promise<number> {
    const id = Number((await createRecord({ objectTypeKey: 'project', title, data: {}, assigneeIds }, owner.userId)).id);
    projects.push(id);
    await pool.query(
      `INSERT INTO project_access (project_id, account_id, owner_id, mode) VALUES ($1, 1, $2, $3)
       ON CONFLICT (project_id) DO UPDATE SET mode = EXCLUDED.mode`, [id, owner.userId, mode]);
    for (const viewer of allowed) {
      await pool.query('INSERT INTO project_access_users (project_id, user_id, account_id) VALUES ($1, $2, 1) ON CONFLICT DO NOTHING', [id, viewer.userId]);
    }
    return id;
  }
  async function task(title: string, projectId: number, opts: { parentId?: number; assigneeIds?: number[]; done?: boolean } = {}): Promise<number> {
    const id = Number((await createRecord({
      objectTypeKey: 'task', title: `${title} ${tag}`, statusKey: 'new', projectId, parentId: opts.parentId,
      data: { _dev: true }, assigneeIds: opts.assigneeIds ?? [],
    }, owner.userId)).id);
    if (opts.done) await setStatus(id, 'done', owner.userId, { role: 'owner' });
    return id;
  }
  /** Тем же путём, что человек: доска вех без дат, затем «Сделать релизом» с версией и сроком. */
  async function makeRelease(name: string, projectId: number, version: string | null = null): Promise<{ boardId: number; releaseId: number }> {
    const endsOn = new Date(Date.now() - 28 * 86_400_000).toISOString().slice(0, 10);
    const board = await createBoard({ name: `${name} ${tag}`, kind: 'milestones', projectId }, owner.userId, owner);
    return { boardId: board.id, releaseId: (await saveRelease(board.id, { version, endsOn }, owner)).id };
  }
  /** Закрыть можно только запущенный релиз; паспорт и снимок здесь не нужны. */
  const launch = (boardId: number) => pool.query('UPDATE dev_releases SET started_at = now() WHERE board_id = $1', [boardId]);
  const releaseOf = async (viewer: Viewer, boardId = first.boardId) => (await readReleases(viewer, { boardIds: [boardId] }))[0];
  /** Поставить карточку в первую колонку доски. */
  const place = (recordId: number, boardId: number, primary = false) => pool.query(
    `INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank, is_primary)
     SELECT 1, $1::bigint, $2::bigint, (SELECT id FROM board_columns WHERE board_id = $2 ORDER BY position LIMIT 1), 1, $3::boolean
     ON CONFLICT (record_id, board_id) DO NOTHING`, [recordId, boardId, primary]);
  /** Номера релизов, где у задачи есть действующая связь. */
  const linksOf = async (recordId: number): Promise<number[]> => (await pool.query<{ id: string }>(
    'SELECT release_id AS id FROM dev_release_tasks WHERE record_id = $1 AND removed_at IS NULL ORDER BY 1', [recordId])).rows.map((x) => Number(x.id));
  /** Ждёт, пока за соединением pid — прямо или по цепочке — встанут в очередь n других. */
  async function waitForQueue(pid: number, n: number): Promise<void> {
    for (let i = 0; i < 400; i += 1) {
      const { rows } = await pool.query<{ pid: number; by: number[] }>(
        'SELECT pid, pg_blocking_pids(pid) AS by FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0');
      const queue = new Set([pid]);
      for (let grown = true; grown;) {
        grown = false;
        for (const row of rows) if (!queue.has(row.pid) && row.by.some((b) => queue.has(b))) { queue.add(row.pid); grown = true; }
      }
      if (queue.size > n) return;
      await new Promise((done) => setTimeout(done, 25));
    }
    throw new Error(`За соединением ${pid} не встали в очередь ${n} — блокировки нет`);
  }
  const feedOf = async (viewer: Viewer, id: number): Promise<string> =>
    JSON.stringify([await getRecord(id, viewer), await recordHistory(id, viewer)]);

  beforeAll(() => run(async () => {
    const boss = (await pool.query<{ id: string }>(
      `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`)).rows[0]!;
    owner = { userId: Number(boss.id), role: 'owner', isStaff: true };
    productAdmin = await user('Ведущий продукта', 'admin', 'staff');
    partMember = await user('Участник проекта', 'member', 'staff');
    guest = await user('Заказчик', 'member', 'client');

    product = await makeProject(secret, [productAdmin]);
    project = await makeProject(part, [partMember]);
    await saveProjectCode(product, form({ isProductRoot: true }), owner);
    await saveProjectCode(project, form({ parentId: product }), owner);
    await createBoard({ name: `Работа ${tag}`, projectId: project }, owner.userId, owner);
    first = await makeRelease('Весенний выпуск', product, '1.0');
    second = await makeRelease('Летний выпуск', product);

    const milestone = await task('Веха', product);
    await place(milestone, first.boardId, true);
    ownOpen = await task('Своя открытая', product, { parentId: milestone });
    await task('Своя готовая', product, { parentId: milestone, done: true });
    partOpen = await task('Чужая открытая', project, { assigneeIds: [partMember.userId] });
    partDone = await task('Чужая готовая', project, { done: true });
    await setTaskRelease([partOpen, partDone], first.releaseId, owner);

    guestProduct = await makeProject(`Общий продукт ${tag}`, [], [owner.userId, guest.userId], 'all');
    guestProject = await makeProject(`Общий проект ${tag}`, [], [owner.userId, guest.userId], 'all');
    await saveProjectCode(guestProduct, form({ isProductRoot: true }), owner);
    await saveProjectCode(guestProject, form({ parentId: guestProduct }), owner);
    guestRelease = await makeRelease('Внутренний выпуск', guestProduct);
    guestTask = await task('Задача заказчика', guestProject, { assigneeIds: [guest.userId] });
    await setTaskRelease([guestTask], guestRelease.releaseId, owner);
  }), SLOW);

  afterAll(() => run(async () => {
    const recs = (await pool.query<{ id: string }>(
      'SELECT id FROM records WHERE account_id = 1 AND (project_id = ANY($1::bigint[]) OR id = ANY($1::bigint[]))', [projects])).rows.map((r) => Number(r.id));
    await pool.query('UPDATE records SET parent_id = NULL WHERE id = ANY($1::bigint[])', [recs]);
    await pool.query('DELETE FROM dev_releases WHERE board_id IN (SELECT id FROM boards WHERE project_id = ANY($1::bigint[]))', [projects]);
    for (const table of ['record_locations', 'record_assignees', 'record_actions']) {
      await pool.query(`DELETE FROM ${table} WHERE record_id = ANY($1::bigint[])`, [recs]);
    }
    await pool.query('DELETE FROM board_results WHERE board_id IN (SELECT id FROM boards WHERE project_id = ANY($1::bigint[]))', [projects]);
    await pool.query('DELETE FROM boards WHERE project_id = ANY($1::bigint[])', [projects]);
    await pool.query('UPDATE project_code SET parent_project_id = NULL WHERE project_id = ANY($1::bigint[])', [projects]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[]) AND NOT id = ANY($2::bigint[])', [recs, projects]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [projects]);
    // Журнал событий ссылается на автора без каскада.
    await pool.query('DELETE FROM outbox WHERE event_id IN (SELECT id FROM domain_events WHERE actor_id = ANY($1::bigint[]))', [users]);
    await pool.query('DELETE FROM domain_events WHERE actor_id = ANY($1::bigint[])', [users]);
    await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
  }), SLOW);

  it('отметка: без ответственного и с родителем нельзя, с незакрытыми релизами не снять', () => run(async () => {
    const bare = await makeProject(`Без ответственного ${tag}`, [], []);
    await expect(saveProjectCode(bare, form({ isProductRoot: true }), owner)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('ответственный') });
    expect((await getProjectCode(bare, owner)).isProductRoot).toBe(false);
    await expect(saveProjectCode(project, form({ isProductRoot: true }), owner)).rejects.toMatchObject({ status: 400 });
    await expect(saveProjectCode(product, form({ isProductRoot: false }), owner)).rejects.toMatchObject({ status: 409 });
    // Форма без поля (старый клиент) отметку не снимает.
    expect((await saveProjectCode(product, form({}), owner)).isProductRoot).toBe(true);
  }), SLOW);

  it('релиз заводят только на доске вех отмеченного продукта', () => run(async () => {
    const plain = await createBoard({ name: `Вехи проекта ${tag}`, kind: 'milestones', projectId: project }, owner.userId, owner);
    await expect(saveRelease(plain.id, {}, owner)).rejects.toMatchObject({ status: 400 });
    const work = await createBoard({ name: `Поток ${tag}`, projectId: product }, owner.userId, owner);
    await expect(saveRelease(work.id, {}, owner)).rejects.toMatchObject({ status: 400 });
    // Доска вех без строки релиза живёт как раньше.
    expect((await listBoards(project, owner)).find((b) => b.id === plain.id)?.release).toBeNull();
  }), SLOW);

  it('версия и срок сохраняются вместе; сроки задач и заданное начало не сдвигаются', () => run(async () => {
    const today = localDay(new Date(), await accountTimezone());
    const day = (shift: number) => new Date(Date.parse(today) + shift * 86_400_000).toISOString().slice(0, 10);
    const stored = async (boardId: number) => (await pool.query<{ startsOn: string | null; endsOn: string | null; version: string | null; release: boolean; shifts: number }>(
      `SELECT to_char(b.starts_on, 'YYYY-MM-DD') AS "startsOn", to_char(b.ends_on, 'YYYY-MM-DD') AS "endsOn", rel.version, rel.id IS NOT NULL AS release,
              (SELECT count(*)::int FROM dev_project_history h WHERE h.project_id = b.project_id AND h.kind = 'milestone_shift'
                  AND (h.payload->>'boardId')::bigint = b.id) AS shifts
         FROM boards b LEFT JOIN dev_releases rel ON rel.board_id = b.id WHERE b.id = $1`, [boardId])).rows[0]!;

    // Доска без дат: начало — сегодня, сроки карточек на ней прежние.
    const bare = await createBoard({ name: `Без дат ${tag}`, kind: 'milestones', projectId: product }, owner.userId, owner);
    const [noDue, lateDue] = [await task('Без срока', product), await task('Со сроком позже', product)];
    await pool.query(`UPDATE records SET due_at = now() + interval '400 days' WHERE id = $1`, [lateDue]);
    await place(noDue, bare.id);
    await place(lateDue, bare.id);
    const dues = async () => (await pool.query('SELECT id, due_at FROM records WHERE id = ANY($1::bigint[]) ORDER BY id', [[noDue, lateDue]])).rows;
    const before = await dues();
    expect(await saveRelease(bare.id, { version: '1.0', endsOn: day(30) }, owner)).toMatchObject({ version: '1.0', endsOn: day(30) });
    expect(await stored(bare.id)).toEqual({ startsOn: today, endsOn: day(30), version: '1.0', release: true, shifts: 1 });
    // Другой срок начала не меняет, тот же срок истории не пишет.
    await saveRelease(bare.id, { endsOn: day(45) }, owner);
    await saveRelease(bare.id, { endsOn: day(45), version: '1.1' }, owner);
    expect(await stored(bare.id)).toEqual({ startsOn: today, endsOn: day(45), version: '1.1', release: true, shifts: 2 });
    // Срок раньше начала: отказ по-русски, версия из той же формы не сохранилась.
    await expect(saveRelease(bare.id, { version: '9.9', endsOn: day(-1) }, owner)).rejects.toMatchObject({ status: 400, message: expect.stringContaining('раньше его начала') });
    expect(await stored(bare.id)).toMatchObject({ startsOn: today, endsOn: day(45), version: '1.1' });
    // Очистка убирает обе даты, после неё можно задать и прошедший срок.
    expect((await saveRelease(bare.id, { endsOn: null }, owner)).endsOn).toBeNull();
    expect(await stored(bare.id)).toMatchObject({ startsOn: null, endsOn: null, version: '1.1', release: true });
    await saveRelease(bare.id, { endsOn: day(-5) }, owner);
    expect(await stored(bare.id)).toMatchObject({ startsOn: day(-5), endsOn: day(-5) });
    expect(await dues()).toEqual(before);

    // Доска с датами: отказ не оставляет её релизом, подходящий срок начала не трогает.
    const dated = await createBoard({ name: `С датами ${tag}`, kind: 'milestones', projectId: product, startsOn: day(10), endsOn: day(20) }, owner.userId, owner);
    await expect(saveRelease(dated.id, { version: '2.0', endsOn: day(5) }, owner)).rejects.toMatchObject({ status: 400 });
    expect(await stored(dated.id)).toEqual({ startsOn: day(10), endsOn: day(20), version: null, release: false, shifts: 0 });
    await saveRelease(dated.id, { version: '2.0', endsOn: day(25) }, owner);
    expect(await stored(dated.id)).toEqual({ startsOn: day(10), endsOn: day(25), version: '2.0', release: true, shifts: 1 });
  }), SLOW);

  it('видит всё: доля готовности по каждому проекту, одна и та же во всех выдачах', () => run(async () => {
    const release = (await releaseOf(owner))!;
    expect(release).toMatchObject({ version: '1.0', productId: product, total: 4, closed: 2, percent: 50 });
    expect(release.projects).toEqual([
      { projectId: product, projectName: secret, total: 2, closed: 1, percent: 50 },
      { projectId: project, projectName: part, total: 2, closed: 1, percent: 50 },
    ]);
    expect((await readRoadmap(owner)).releases.find((r) => r.id === release.id)).toEqual(release);
    expect((await readBacklog(project, owner)).releases.map((r) => r.id)).toEqual(expect.arrayContaining([first.releaseId, second.releaseId]));
    expect((await releasesOfTasks(owner, [partOpen, ownOpen])).get(partOpen)).toMatchObject({ id: first.releaseId, viaBoard: false });
    expect((await releasesOfTasks(owner, [ownOpen])).get(ownOpen)).toMatchObject({ id: first.releaseId, viaBoard: true });
    const board = (await listBoards(null, owner)).find((b) => b.projectId === project);
    expect(board).toMatchObject({ projectParentId: product, projectProduct: { id: product, title: secret } });
    expect(await feedOf(owner, partOpen)).toContain('задача добавлена в релиз «Весенний выпуск');
  }), SLOW);

  it('видит продукт без проекта Б: ни строки, ни числа о закрытом проекте', () => run(async () => {
    const release = (await releaseOf(productAdmin))!;
    expect(release).toMatchObject({ total: 2, closed: 1, percent: 50 });
    expect(release.projects.map((p) => p.projectId)).toEqual([product]);
    const roadmap = (await readRoadmap(productAdmin)).releases.find((r) => r.id === first.releaseId);
    expect(roadmap).toEqual(release);
    const work = (await readMyWork(productAdmin)).releases.find((r) => r.kind === 'release' && r.id === first.releaseId);
    if (work) expect(work).toMatchObject({ total: 2, completed: 1 });
    expect(await releaseCandidates(productAdmin, first.releaseId, 'Чужая')).toEqual([]);
    expect(JSON.stringify([release, roadmap, work, await listBoards(null, productAdmin)])).not.toContain(part);
    await expect(getRecord(partOpen, productAdmin)).resolves.toBeNull();
    await expect(setTaskRelease([partOpen], second.releaseId, productAdmin)).rejects.toMatchObject({ status: 404 });
  }), SLOW);

  it('видит проект Б без продукта: продукта и релиза нет нигде', () => run(async () => {
    expect(await readReleases(partMember, 'all').then((all) => all.filter((r) => r.productId === product))).toEqual([]);
    expect((await releasesOfTasks(partMember, [partOpen])).size).toBe(0);
    expect(await releaseChoices(partMember, project)).toEqual([]);
    const backlog = await readBacklog(project, partMember);
    expect(backlog.releases).toEqual([]);
    expect(backlog.items.every((i) => i.release === null)).toBe(true);
    const boards = await listBoards(null, partMember);
    const own = boards.find((b) => b.projectId === project);
    expect(own).toMatchObject({ projectParentId: null, projectProduct: null });
    const code = await getProjectCode(project, partMember);
    expect(code).toMatchObject({ parentId: null, product: null });
    const feed = await feedOf(partMember, partOpen);
    expect(feed).toContain('изменён релиз задачи');
    const everything = JSON.stringify([backlog, boards, code, await readRoadmap(partMember), await readMyWork(partMember)]) + feed;
    for (const word of [secret, 'Весенний выпуск', 'Летний выпуск', `"${first.releaseId}"`]) expect(everything).not.toContain(word);
    // Релиз закрытого продукта для него не существует — ни добавить, ни узнать.
    await expect(setTaskRelease([partOpen], first.releaseId, partMember)).rejects.toMatchObject({ status: 404, message: 'Релиз не найден' });
    expect(await setTaskRelease([partOpen], null, partMember)).toEqual({ changed: 0 });
    expect((await releasesOfTasks(owner, [partOpen])).get(partOpen)?.id).toBe(first.releaseId);
  }), SLOW);

  it('внешний участник: релизов нет нигде, и лента о них молчит', () => run(async () => {
    expect(await readReleases(guest, 'all')).toEqual([]);
    expect((await releasesOfTasks(guest, [guestTask])).size).toBe(0);
    expect(await releaseChoices(guest, guestProject)).toEqual([]);
    expect(await releaseCandidates(guest, guestRelease.releaseId, 'Задача')).toEqual([]);
    // Саму доску он видит, но не то, что она релиз.
    expect((await listBoards(null, guest)).find((b) => b.id === guestRelease.boardId)).toMatchObject({ release: null });
    const feed = await feedOf(guest, guestTask);
    expect(feed).toContain('Задача заказчика');
    expect(feed).not.toContain('релиз');
    expect(feed).not.toContain('product_release');
    expect(await feedOf(owner, guestTask)).toContain('«Внутренний выпуск');
    await expect(setTaskRelease([guestTask], guestRelease.releaseId, guest)).rejects.toMatchObject({ status: 403 });
    await expect(readRoadmap(guest)).rejects.toMatchObject({ status: 403 });
    await expect(readBacklog(guestProject, guest)).rejects.toMatchObject({ status: 403 });
  }), SLOW);

  it('задача — в одном незакрытом релизе: видимый назван, невидимый — нет', () => run(async () => {
    await expect(setTaskRelease([partOpen], second.releaseId, owner)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('Весенний выпуск') });
    await setTaskRelease([partOpen], second.releaseId, owner, { move: true });
    expect((await releaseOf(owner))!.total).toBe(3);
    await setTaskRelease([partOpen], first.releaseId, owner, { move: true });
    await expect(setTaskRelease([ownOpen], second.releaseId, owner, { move: true })).rejects.toMatchObject({ status: 409, message: expect.stringContaining('доске релиза') });

    // Проект перешёл в открытый участнику продукт, а задача осталась в релизе закрытого.
    const openProduct = await makeProject(`Открытый продукт ${tag}`, [partMember]);
    await saveProjectCode(openProduct, form({ isProductRoot: true }), owner);
    await saveProjectCode(project, form({ parentId: openProduct }), owner);
    const visible = await makeRelease('Открытый выпуск', openProduct);
    const refusal = await setTaskRelease([partOpen], visible.releaseId, partMember, { move: true }).then(() => null, (e: Error) => e);
    expect(refusal).toMatchObject({ status: 409, message: `Задача «Чужая открытая ${tag}» уже в другом релизе` });
    expect((await releasesOfTasks(partMember, [partOpen])).size).toBe(0);
    await saveProjectCode(project, form({ parentId: product }), owner);
  }), SLOW);

  it('продукт, в релизах которого есть чужие задачи, не удалить, и сколько их — не сказано', () => run(async () => {
    const check = await projectDeleteCheck(product);
    expect(check.releaseTasks).toBe(true);
    expect(projectDeleteProblem({ tasks: 0, children: 0, releaseTasks: true })).not.toMatch(/\d/);
  }), SLOW);

  it('закрытие: вопрос задаётся всегда, скрытые задачи переходят, а в ответе их нет', () => run(async () => {
    await launch(first.boardId);
    const preview = await previewReleaseClose(first.boardId, productAdmin);
    expect(preview.release).toMatchObject({ id: first.releaseId, openVisible: 1 });
    expect(preview.release!.targets.map((t) => t.id)).toContain(second.releaseId);
    const asked = await closeReleaseBoard(first.boardId, productAdmin.userId, { carryoverBoardId: second.boardId }, productAdmin).then(() => null, (e: unknown) => e);
    expect(isReleaseCloseQuestion(asked)).toBe(true);
    expect(asked).toMatchObject({ code: 'RELEASE_CARRY_REQUIRED' });
    expect((asked as Error).message).not.toMatch(/\d/);

    const result = await closeReleaseBoard(first.boardId, productAdmin.userId, {
      carryoverBoardId: second.boardId, carryoverReleaseId: second.releaseId,
    }, productAdmin);
    // Перенесена одна карточка доски — веха. О задаче закрытого проекта ответ молчит.
    expect(result.carriedCards).toBe(1);
    expect(JSON.stringify([preview, result])).not.toContain('Чужая');

    const where = await releasesOfTasks(owner, [partOpen, partDone, ownOpen]);
    expect(where.get(partOpen)?.id).toBe(second.releaseId);
    expect(where.get(ownOpen)?.id).toBe(second.releaseId);
    expect(where.get(partDone)?.id).toBe(first.releaseId);
    expect(await feedOf(owner, partOpen)).toContain('«Летний выпуск');
    expect(await feedOf(partMember, partOpen)).not.toContain('выпуск');
    // Задача осталась в своём проекте, под своим родителем и вне досок продукта.
    const kept = (await pool.query<{ project_id: string; parent_id: string | null; n: number }>(
      `SELECT r.project_id, r.parent_id, (SELECT count(*)::int FROM record_locations l JOIN boards b ON b.id = l.board_id
                WHERE l.record_id = r.id AND b.project_id = $2) AS n FROM records r WHERE r.id = $1`, [partOpen, product])).rows[0]!;
    expect({ project: Number(kept.project_id), parent: kept.parent_id, onProductBoards: kept.n }).toEqual({ project, parent: null, onProductBoards: 0 });
  }), SLOW);

  it.each(['закрытие первым', 'перенос первым'] as const)('закрытие релиза и перенос его задачи одновременно, %s: задача в одном релизе', (order) => run(async () => {
    const from = await makeRelease(`Закрываемый, ${order}`, product);
    const picked = await makeRelease(`Выбранный человеком, ${order}`, product);
    const next = await makeRelease(`Следующий, ${order}`, product);
    await launch(from.boardId);
    const id = await task(`Спорная, ${order}`, project);
    await setTaskRelease([id], from.releaseId, owner);

    // Третье соединение держит запись задачи: обе стороны дойдут до неё и встанут в очередь.
    const holder = await pool.connect();
    const close = () => closeReleaseBoard(from.boardId, owner.userId, { carryoverReleaseId: next.releaseId }, owner);
    const move = () => setTaskRelease([id], picked.releaseId, owner, { move: true });
    const started: Array<Promise<unknown>> = [];
    try {
      await holder.query('BEGIN');
      const { pid } = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!;
      await holder.query('SELECT 1 FROM records WHERE id = $1 FOR UPDATE', [id]);
      for (const [i, act] of (order === 'закрытие первым' ? [close, move] : [move, close]).entries()) {
        const running = act();
        running.catch(() => undefined);
        started.push(running);
        await waitForQueue(pid, i + 1);
      }
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    const [one, two] = await Promise.allSettled(started);
    expect(one!.status).toBe('fulfilled');
    if (order === 'закрытие первым') {
      // Перенос перечитал состав и увидел, что задача уже в следующем релизе.
      expect(two).toMatchObject({ status: 'rejected', reason: { status: 409 } });
      expect(await linksOf(id)).toEqual([next.releaseId]);
    } else {
      // Закрытие перечитало состав: задачи в релизе уже нет, переносить нечего.
      expect(two!.status).toBe('fulfilled');
      expect(await linksOf(id)).toEqual([picked.releaseId]);
    }
  }), SLOW);

  it('кто релиза не видит, закрыть его не может: состав цел; обычная доска вех закрывается как раньше', () => run(async () => {
    const refusal = { status: 403, message: 'Закрыть эту доску может сотрудник с доступом к продукту' };
    // Внешний участник завёл доску сам, поэтому вправе ею управлять.
    const ownedByGuest = (boardId: number) => pool.query('UPDATE boards SET created_by = $2 WHERE id = $1', [boardId, guest.userId]);
    await ownedByGuest(guestRelease.boardId);
    await expect(closeReleaseBoard(guestRelease.boardId, guest.userId, {}, guest)).rejects.toMatchObject(refusal);
    await expect(closeReleaseBoard(guestRelease.boardId, guest.userId, { carryoverReleaseId: null }, guest)).rejects.toMatchObject(refusal);
    // Вызов без человека.
    await expect(closeReleaseBoard(guestRelease.boardId, owner.userId, {})).rejects.toMatchObject(refusal);
    expect(await linksOf(guestTask)).toEqual([guestRelease.releaseId]);
    expect((await releaseOf(owner, guestRelease.boardId))!.closedAt).toBeNull();

    for (const viewer of [undefined, guest]) {
      const plain = await createBoard({ name: `Обычные вехи ${viewer ? 1 : 2} ${tag}`, kind: 'milestones', projectId: guestProduct }, owner.userId, owner);
      await ownedByGuest(plain.id);
      expect((await closeReleaseBoard(plain.id, owner.userId, {}, viewer)).boardId).toBe(plain.id);
    }
  }), SLOW);

  it('релиз из архива не вернуть, пока проект не отмечен «Сам продукт»', () => run(async () => {
    const former = await makeProject(`Бывший продукт ${tag}`, []);
    await saveProjectCode(former, form({ isProductRoot: true }), owner);
    const shelved = await makeRelease('Отложенный', former);
    await archiveBoards([shelved.boardId], owner.userId, owner);
    // В архиве релиз отметку не держит: проект перестаёт быть продуктом и входит в другой.
    await saveProjectCode(former, form({ isProductRoot: false, parentId: product }), owner);
    await expect(unarchiveBoards([shelved.boardId], owner.userId, owner)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('Сам продукт') });
    const closedAt = async () => (await pool.query<{ closed_at: Date | null }>('SELECT closed_at FROM boards WHERE id = $1', [shelved.boardId])).rows[0]!.closed_at;
    expect(await closedAt()).not.toBeNull();

    await saveProjectCode(former, form({ isProductRoot: true, parentId: null }), owner);
    expect((await unarchiveBoards([shelved.boardId], owner.userId, owner)).boards).toBe(1);
    expect(await closedAt()).toBeNull();
    await expect(saveProjectCode(former, form({ isProductRoot: false }), owner)).rejects.toMatchObject({ status: 409 });
  }), SLOW);

  it('подзадача вехи одного релиза стоит карточкой на доске другого: считается там, где стоит сама', () => run(async () => {
    const viaMilestone = await makeRelease('Через веху', product);
    const viaCard = await makeRelease('Своей карточкой', product);
    const work = await createBoard({ name: `Рабочая ${tag}`, projectId: product }, owner.userId, owner);
    const milestone = await task('Веха двух релизов', product);
    const id = await task('На двух досках', product, { parentId: milestone });
    await place(milestone, viaMilestone.boardId);
    await place(id, work.id);
    await place(id, viaCard.boardId);
    const totals = async () => [(await releaseOf(owner, viaMilestone.boardId))!.total, (await releaseOf(owner, viaCard.boardId))!.total];
    expect(await totals()).toEqual([0, 1]);
    expect((await releasesOfTasks(owner, [id])).get(id)).toMatchObject({ id: viaCard.releaseId, viaBoard: true });

    // Закрытый релиз состав не теряет, а незакрытым для задачи становится второй.
    await launch(viaCard.boardId);
    await closeReleaseBoard(viaCard.boardId, owner.userId, { carryoverReleaseId: null, forceLeaveOpen: true }, owner);
    expect(await totals()).toEqual([1, 1]);
    expect((await releasesOfTasks(owner, [id])).get(id)?.id).toBe(viaMilestone.releaseId);
  }), SLOW);

  it('состав, доли и релиз задачи — те же, что у прежних запросов', () => run(async () => {
    const products = [product, guestProduct];
    const ids = (await pool.query<{ id: string }>(
      'SELECT id FROM records WHERE account_id = 1 AND project_id = ANY($1::bigint[]) ORDER BY id', [projects])).rows.map((r) => Number(r.id));
    for (const viewer of [owner, productAdmin, partMember]) {
      const releases = () => readReleases(viewer, { productIds: products });
      const tasks = async () => [...await releasesOfTasks(viewer, ids)].sort(([x], [y]) => x - y);
      for (const read of [releases, tasks] as Array<() => Promise<unknown[]>>) {
        const before = await readWith('прежний', read);
        const after = await readWith('новый', read);
        expect(after.answer).toEqual(before.answer);
        expect(before.replaced).toBeGreaterThan(0);
        if (viewer === owner) expect(after.answer.length).toBeGreaterThan(1);
      }
    }
  }), SLOW);

  it('1200 задач из двух проектов: запросов столько же, сколько у пустого релиза, и чтение быстрое при любой статистике', () => run(async () => {
    const big = await makeRelease('Большой выпуск', product);
    const insert = (projectId: number, n: number) => pool.query(
      `WITH made AS (
         INSERT INTO records (account_id, object_type_id, title, status_id, project_id, author_id, data)
         SELECT 1, ot.id, 'Задача ' || n, (SELECT s.id FROM statuses s WHERE s.status_set_id = ot.status_set_id AND s.key = 'new' LIMIT 1),
                $1::bigint, $2::bigint, '{"_dev": true}'::jsonb
           FROM object_types ot, generate_series(1, $4::int) n WHERE ot.account_id = 1 AND ot.key = 'task'
         RETURNING id)
       INSERT INTO dev_release_tasks (account_id, release_id, record_id, added_by) SELECT 1, $3::bigint, id, $2::bigint FROM made`,
      [projectId, owner.userId, big.releaseId, n]);
    /** Половина задач стоит ещё и карточками на доске релиза: состав от этого не меняется, а запросам есть что читать. */
    const placeHalf = () => pool.query(
      `INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank)
       SELECT 1, t.record_id, $2::bigint, (SELECT id FROM board_columns WHERE board_id = $2 ORDER BY position LIMIT 1), t.id
         FROM dev_release_tasks t JOIN records r ON r.id = t.record_id WHERE t.release_id = $1 AND r.project_id = $3
       ON CONFLICT (record_id, board_id) DO NOTHING`, [big.releaseId, big.boardId, project]);
    const analyze = async (): Promise<void> => {
      for (const table of ['records', 'record_locations', 'boards', 'dev_releases', 'dev_release_tasks']) await bypassQuery(`ANALYZE ${table}`);
    };

    // Соседняя большая вставка в чужом аккаунте: статистика таблиц становится её статистикой.
    const crowd = Number((await bypassQuery<{ id: string }>('INSERT INTO accounts (name) VALUES ($1) RETURNING id', [`${tag}-30k`])).rows[0]!.id);
    const one = async (sql: string, params: unknown[]): Promise<number> => Number((await bypassQuery<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]!.id);
    const crowdType = await one(`INSERT INTO object_types (account_id, key, name, base) VALUES ($1, 'task', 'Задача', 'task')`, [crowd]);
    const crowdBoard = await one(`INSERT INTO boards (account_id, name, kind) VALUES ($1, 'Толпа', 'milestones')`, [crowd]);
    const crowdColumn = await one(
      `INSERT INTO board_columns (account_id, board_id, name, position, stage, status_key) VALUES ($1, $2, 'Толпа', 0, 'active', 'new')`, [crowd, crowdBoard]);
    const crowdRelease = await one('INSERT INTO dev_releases (account_id, board_id) VALUES ($1, $2)', [crowd, crowdBoard]);
    const addCrowd = async (): Promise<void> => {
      await bypassQuery(`INSERT INTO records (account_id, object_type_id, title, data) SELECT $1, $2, 'Толпа ' || n, '{}'::jsonb FROM generate_series(1, 30000) n`, [crowd, crowdType]);
      await bypassQuery(`INSERT INTO record_locations (account_id, record_id, board_id, column_id)
        SELECT $1, id, $2, $3 FROM records WHERE account_id = $1 ORDER BY id LIMIT 5000`, [crowd, crowdBoard, crowdColumn]);
      await bypassQuery(`INSERT INTO dev_release_tasks (account_id, release_id, record_id)
        SELECT $1, $2, id FROM records WHERE account_id = $1 ORDER BY id LIMIT 5000`, [crowd, crowdRelease]);
    };
    /** Без проверок внешних ключей, как в test/dev-my-work.test.ts: иначе уборка идёт минутами. Ссылок на эти записи нет. */
    const dropCrowd = async (all = false): Promise<void> => {
      const c = await bypassConnect();
      try {
        await c.query('BEGIN');
        await c.query('SET LOCAL session_replication_role = replica');
        const tables = ['dev_release_tasks', 'record_locations', 'records', ...(all ? ['dev_releases', 'board_columns', 'boards', 'object_types'] : [])];
        for (const table of tables) await c.query(`DELETE FROM ${table} WHERE account_id = $1`, [crowd]);
        if (all) await c.query('DELETE FROM accounts WHERE id = $1', [crowd]);
        await c.query('COMMIT');
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      } finally {
        c.release();
      }
    };

    const read = () => releaseOf(owner, big.boardId);
    /** Время и план каждого запроса — той же ролью, что и само чтение. */
    const plansOf = async (calls: readonly Call[]): Promise<Array<{ name: string; ms: number; text: string }>> => {
      const plans = [];
      for (const { name, sql, params } of calls) {
        if (!/^\s*(SELECT|WITH)\b/i.test(sql)) continue;
        const lines = (await pool.query(`EXPLAIN (ANALYZE, BUFFERS) ${sql}`, params)).rows.map((row) => String((row as Record<string, unknown>)['QUERY PLAN']));
        plans.push({ name, ms: lines.reduce((sum, line) => sum + Number(/^(?:Planning|Execution) Time: ([\d.]+)/.exec(line)?.[1] ?? 0), 0), text: lines.join('\n') });
      }
      return plans.sort((x, y) => y.ms - x.ms);
    };
    const results: Array<{ ms: number; queries: number }> = [];
    const measure = async (stats: string): Promise<void> => {
      const before = await readWith('прежний', read);
      const runs = [];
      for (let i = 0; i < 5; i += 1) runs.push(await readWith('новый', read));
      for (const { answer } of runs) expect(answer).toEqual(before.answer);
      expect(before.answer!.total).toBe(1200);
      const all = runs.map((x) => Math.round(x.ms));
      const ms = [...all].sort((x, y) => x - y)[2]!;
      // Закрытые проекты считает отдельная транзакция: в список запросов она не попадает.
      const from = performance.now();
      const hidden = (await hiddenProjectRecordIds(owner.userId)).length;
      const lines = [`[замер] релиз из 1200 задач, статистика ${stats}: новый код — медиана ${ms} мс, все ${all.join('/')} мс; прежний — ${Math.round(before.ms)} мс; `
        + `запросов ${runs[0]!.calls.length}; закрытые проекты ${Math.round(performance.now() - from)} мс, записей в них ${hidden}`];
      for (const [code, calls] of [['прежний', before.calls], ['новый', runs[4]!.calls]] as const) {
        const plans = await plansOf(calls);
        lines.push(`${code} код по запросам: ${plans.map((x) => `${x.name} ${x.ms.toFixed(1)}`).join(' | ')}`, `${code} код, самый долгий — ${plans[0]!.name}:\n${plans[0]!.text}`);
      }
      // eslint-disable-next-line no-console -- числа и планы нужны в журнале CI
      console.info(lines.join('\n'));
      results.push({ ms, queries: runs[0]!.calls.length });
    };

    let small = 0;
    try {
      await insert(product, 1);
      await insert(project, 1);
      const first = await readWith('новый', read);
      expect(first.answer!.total).toBe(2);
      small = first.calls.length;
      // Статистика собрана, когда в релизе было две задачи, а рядом — 30 тысяч чужих; чужие удалены, свои вставлены.
      await addCrowd();
      await analyze();
      await dropCrowd();
      await insert(product, 599);
      await insert(project, 599);
      await placeHalf();
      await measure('от удалённых 30 тысяч, собрана до вставки');
      await analyze();
      await measure('свежая');
      await addCrowd();
      await analyze();
      await measure('свежая, рядом 30 тысяч чужих задач');
      await dropCrowd();
      await measure('от удалённых 30 тысяч, собрана после вставки');
    } finally {
      await dropCrowd(true);
      await analyze();
    }
    expect(results).toHaveLength(4);
    for (const { ms, queries } of results) {
      expect(queries).toBe(small);
      expect(ms).toBeLessThan(2_000);
    }
  }), 240_000);
});

const migration0333Path = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../packages/db/migrations/0333_dev_product_releases.sql');

describe.runIf(existsSync(migration0333Path))('миграция 0333', () => {
  const sql = existsSync(migration0333Path) ? readFileSync(migration0333Path, 'utf8') : '';
  /** Команды отката — из комментария самой миграции: проверяем то, что там написано. */
  const rollback = sql.split('\n').filter((line) => /^--\s+(DROP|ALTER) TABLE/.test(line)).map((line) => line.replace(/^--\s+/, '')).join('\n');

  // Своя схема с заглушками: откат на общих таблицах запер бы соседние тесты.
  it('применяется дважды, откатывается командами из своего комментария и применяется снова; проекты целы', async () => {
    const schema = `m0333_${Date.now()}`;
    const client = await bypassConnect();
    try {
      await client.query(`CREATE SCHEMA ${schema}`);
      await client.query(`SET search_path TO ${schema}`);
      await client.query(`
        CREATE TABLE accounts (id bigint PRIMARY KEY);
        CREATE TABLE users (id bigint PRIMARY KEY);
        CREATE TABLE records (id bigint PRIMARY KEY);
        CREATE TABLE boards (id bigint PRIMARY KEY);
        CREATE TABLE project_code (project_id bigint PRIMARY KEY, parent_project_id bigint);
        INSERT INTO accounts VALUES (1); INSERT INTO records VALUES (10), (11), (12); INSERT INTO boards VALUES (5);
        INSERT INTO project_code VALUES (10, NULL), (11, 10);`);
      const codes = async () => (await client.query('SELECT project_id::int AS id, parent_project_id::int AS parent FROM project_code ORDER BY 1')).rows;
      const before = await codes();
      const exists = async () => (await client.query(
        `SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = $1 AND table_name LIKE 'dev_release%'`, [schema])).rows[0].n;

      await client.query(sql);
      await client.query(sql);
      expect(await exists()).toBe(2);
      expect((await client.query('SELECT count(*)::int AS n FROM project_code WHERE is_product_root')).rows[0].n).toBe(0);
      await client.query('UPDATE project_code SET is_product_root = true WHERE project_id = 10');
      await expect(client.query('UPDATE project_code SET is_product_root = true WHERE project_id = 11')).rejects.toMatchObject({ code: '23514' });
      await client.query(`SELECT set_config('app.current_account', '1', false)`);
      await client.query(`INSERT INTO dev_releases (account_id, board_id) VALUES (1, 5)`);
      await client.query(`INSERT INTO dev_release_tasks (account_id, release_id, record_id) SELECT 1, id, 12 FROM dev_releases`);
      await expect(client.query(`INSERT INTO dev_release_tasks (account_id, release_id, record_id) SELECT 1, id, 12 FROM dev_releases`)).rejects.toMatchObject({ code: '23505' });

      expect(rollback.split('\n')).toHaveLength(3);
      await client.query(rollback);
      expect(await exists()).toBe(0);
      expect(await codes()).toEqual(before);
      expect((await client.query('SELECT count(*)::int AS n FROM records')).rows[0].n).toBe(3);
      await client.query(sql);
      expect(await exists()).toBe(2);
    } finally {
      await client.query('RESET search_path').catch(() => undefined);
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined);
      await client.query(`SELECT set_config('app.current_account', '', false)`).catch(() => undefined);
      client.release();
    }
  }, SLOW);
});
