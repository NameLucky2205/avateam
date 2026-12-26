// Паспорт релиза, запуск со снимком и «после старта +N / −N» (GitLab #392). На настоящей PostgreSQL.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bypassConnect, pool, runWithAccount } from '../db.js';
import { createRecord, deleteRecord, type Viewer } from '../records.js';
import { archiveBoards, createBoard, unarchiveBoards, updateBoard } from './boards.js';
import { saveRelease, setTaskRelease } from './product-release-actions.js';
import { saveProjectCode } from './project-code.js';
import { closeReleaseBoard, previewReleaseClose } from './release-close.js';
import {
  assertReleaseNotEmptied, missingFields, readReleaseCard, releaseMissing, releaseState, startRelease, type ReleaseFacts,
} from './release-passport.js';
import { createRelease, lacksOf, readReleaseBuild, startAfter, suggestForRelease } from './release-build.js';
import { readReleaseList } from './release-list.js';
import { readReleaseTasks } from './release-tasks.js';

const SLOW = 90_000;
const run = <T>(fn: () => Promise<T>): Promise<T> => runWithAccount(1, fn);

describe('чистые правила', () => {
  const full: ReleaseFacts = {
    why: 'Зачем', audience: 'Кому', success: 'Как', version: '1.0', endsOn: '2027-01-15', ownerId: 1, ownerActive: true,
  };
  it('не хватает пустого, пробелов и ушедшего ответственного; пробел продукта — отдельной строкой', () => {
    expect(missingFields(full)).toEqual([]);
    expect(missingFields({ ...full, why: '  ', endsOn: null, ownerActive: false })).toEqual(['why', 'due', 'owner']);
    expect(releaseMissing({ ...full, version: null }, ['ответственный'])).toEqual([
      { key: 'version', text: 'версия' }, { key: 'product', text: 'у продукта — ответственный' },
    ]);
  });
  it('у запущенного заполненное не стереть, а пустое правке не мешает', () => {
    expect(() => assertReleaseNotEmptied(full, { ...full, why: null, version: null })).toThrow('нельзя стереть: «Зачем», версия');
    const gone = { ...full, ownerActive: false };
    expect(() => assertReleaseNotEmptied(gone, { ...gone, why: 'Иначе' })).not.toThrow();
  });
  it('состояние выводится из дат и закрытия доски', () => {
    const dates = { startedAt: null, releasedAt: null, closedAt: null };
    const now = new Date();
    expect(releaseState(dates, ['версия'])).toBe('draft');
    expect(releaseState(dates, [])).toBe('planned');
    expect(releaseState({ ...dates, startedAt: now }, ['ответственный'])).toBe('active');
    expect(releaseState({ ...dates, startedAt: now, closedAt: now }, [])).toBe('archived');
    expect(releaseState({ startedAt: null, releasedAt: now, closedAt: now }, [])).toBe('released');
  });
});

describe('правила сборки', () => {
  it('работа начинается после релиза, который идёт и выходит раньше', () => {
    const r = (name: string, endsOn: string | null) => ({ name, version: null, endsOn });
    const running = [r('Ранний', '2026-12-20'), r('Ближний', '2027-01-10'), r('Поздний', '2027-03-01'), r('Просрочен', '2026-12-01'), r('Без срока', null)];
    expect(startAfter(running, '2027-02-01', '2026-12-14')).toEqual({ from: '2027-01-10', after: 'Ближний' });
    expect(startAfter([], '2027-02-01', '2026-12-14')).toEqual({ from: '2026-12-14', after: null });
  });
  it('чего не хватает задаче бэклога', () => {
    expect(lacksOf({ estimate: 1, hasDescription: true, hasAcceptance: true, blockers: 0 })).toEqual([]);
    expect(lacksOf({ estimate: null, hasDescription: false, hasAcceptance: true, blockers: 2 })).toEqual(['ждёт другую задачу', 'без оценки', 'без описания']);
  });
});

describe('запуск релиза (#392)', () => {
  const tag = `pass-${Date.now()}`;
  const hidden = `Закрытый проект ${tag}`;
  const users: number[] = [];
  const projects: number[] = [];
  /** Видит всё. */
  let owner: Viewer;
  /** Управляет продуктом, но закрытого проекта не видит. */
  let productAdmin: Viewer;
  /** Рядовой участник: видит продукт, закрытого проекта не видит. */
  let member: Viewer;
  /** Видит закрытый проект, но не продукт. */
  let partMember: Viewer;
  /** Внешний участник: исполнитель в открытом всем продукте. */
  let guest: Viewer;
  let product: number;
  let part: number;
  let guestProduct: number;

  const form = (extra: Record<string, unknown>) => ({ kind: 'internal', codeMode: null, externalUrl: '', repoIds: [], ...extra });
  const due = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const passport = () => ({ why: 'Вход без пароля', audience: 'Сотрудники', success: 'Обращений вдвое меньше', version: '1.0', endsOn: due, ownerId: owner.userId });

  async function user(name: string, role: 'admin' | 'member', kind: 'staff' | 'client'): Promise<Viewer> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO users (account_id, login, name, role, status, kind) VALUES (1, $1, $2, $3, 'active', $4) RETURNING id`,
      [`${tag}-${name}`, name, role, kind]);
    users.push(Number(rows[0]!.id));
    return { userId: Number(rows[0]!.id), role, isStaff: kind === 'staff' };
  }
  async function makeProject(title: string, allowed: readonly Viewer[], assigneeIds = [owner.userId], mode: 'selected' | 'all' = 'selected'): Promise<number> {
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
  async function task(title: string, projectId: number, parentId?: number, estimate?: unknown): Promise<number> {
    const id = Number((await createRecord({
      objectTypeKey: 'task', title: `${title} ${tag}`, statusKey: 'new', projectId, parentId, data: { _dev: true }, assigneeIds: [],
    }, owner.userId)).id);
    // Мимо проверки поля: в старых записях оценка бывает и строкой, и словом.
    if (estimate !== undefined) await pool.query(`UPDATE records SET data = data || jsonb_build_object('estimate', $2::jsonb) WHERE id = $1`, [id, JSON.stringify(estimate)]);
    return id;
  }
  async function makeRelease(name: string, projectId = product): Promise<{ boardId: number; id: number }> {
    const board = await createBoard({ name: `${name} ${tag}`, kind: 'milestones', projectId }, owner.userId, owner);
    return { boardId: board.id, id: (await saveRelease(board.id, {}, owner)).id };
  }
  const ready = async (name: string): Promise<{ boardId: number; id: number }> => {
    const made = await makeRelease(name);
    await saveRelease(made.boardId, passport(), owner);
    return made;
  };
  const place = (recordId: number, boardId: number) => pool.query(
    `INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank, is_primary)
     SELECT 1, $1::bigint, $2::bigint, (SELECT id FROM board_columns WHERE board_id = $2 ORDER BY position LIMIT 1), 1, true`, [recordId, boardId]);
  const stored = async (id: number) => (await pool.query<{ startedAt: Date | null; startedBy: number | null; releasedAt: Date | null; rows: number }>(
    `SELECT started_at AS "startedAt", started_by::int AS "startedBy", released_at AS "releasedAt",
            (SELECT count(*)::int FROM dev_release_scope s WHERE s.release_id = rel.id AND s.planned) AS rows
       FROM dev_releases rel WHERE rel.id = $1`, [id])).rows[0]!;
  /** Ставит действия в очередь за доской по одному и отпускает: порядок между ними известен. */
  async function queuedOn(boardId: number, acts: ReadonlyArray<() => Promise<unknown>>): Promise<PromiseSettledResult<unknown>[]> {
    const holder = await pool.connect();
    const started: Array<Promise<unknown>> = [];
    try {
      await holder.query('BEGIN');
      const { pid } = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!;
      await holder.query('SELECT 1 FROM boards WHERE id = $1 FOR UPDATE', [boardId]);
      for (const act of acts) {
        const running = act();
        running.catch(() => undefined);
        started.push(running);
        await waitForQueue(pid, started.length);
      }
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    return Promise.allSettled(started);
  }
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

  beforeAll(() => run(async () => {
    const boss = (await pool.query<{ id: string }>(
      `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`)).rows[0]!;
    owner = { userId: Number(boss.id), role: 'owner', isStaff: true };
    productAdmin = await user('Ведущий продукта', 'admin', 'staff');
    member = await user('Участник продукта', 'member', 'staff');
    partMember = await user('Участник проекта', 'member', 'staff');
    guest = await user('Заказчик', 'member', 'client');
    product = await makeProject(`Продукт ${tag}`, [productAdmin, member]);
    part = await makeProject(hidden, [partMember]);
    await saveProjectCode(product, form({ isProductRoot: true }), owner);
    await saveProjectCode(part, form({ parentId: product }), owner);
    guestProduct = await makeProject(`Общий продукт ${tag}`, [], [owner.userId, guest.userId], 'all');
    await saveProjectCode(guestProduct, form({ isProductRoot: true }), owner);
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
    await pool.query('DELETE FROM outbox WHERE event_id IN (SELECT id FROM domain_events WHERE actor_id = ANY($1::bigint[]))', [users]);
    await pool.query('DELETE FROM domain_events WHERE actor_id = ANY($1::bigint[])', [users]);
    await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
  }), SLOW);

  it('без обязательного не запускается; отказ не говорит о скрытых задачах и проектах', () => run(async () => {
    const release = await makeRelease('Пустой');
    await setTaskRelease([await task('Скрытая', part)], release.id, owner);
    const refusal = await startRelease(release.boardId, productAdmin).then(() => null, (e: Error) => e);
    expect(refusal).toMatchObject({ status: 400, code: 'release_incomplete' });
    expect(refusal!.message).toBe('Чтобы запустить релиз, заполните: «Зачем», «Для кого», «Как поймём», версия, срок, ответственный');
    expect(await readReleaseCard(productAdmin, release.boardId)).toMatchObject({ state: 'draft', total: 0, changes: null });
    expect((await stored(release.id)).startedAt).toBeNull();

    await saveRelease(release.boardId, passport(), productAdmin);
    expect(await readReleaseCard(productAdmin, release.boardId)).toMatchObject({
      state: 'planned', missing: [], why: 'Вход без пароля', owner: { id: owner.userId, active: true },
    });
    // Не указанное в правке остаётся, пустая строка — стирает.
    await saveRelease(release.boardId, { audience: ' ' }, owner);
    expect(await readReleaseCard(owner, release.boardId)).toMatchObject({ state: 'draft', why: 'Вход без пароля', audience: null, version: '1.0', endsOn: due });
    await expect(saveRelease(release.boardId, { ownerId: guest.userId }, owner)).rejects.toMatchObject({ status: 400 });
  }), SLOW);

  it('«+N / −N» у каждого свои: владелец, ведущий и участник без закрытого проекта, чужой и внешний', () => run(async () => {
    const release = await ready('Основной');
    const milestone = await task('Веха', product);
    await place(milestone, release.boardId);
    const own = await task('Своя', product, milestone, 3);
    const [leaves, stays, joins] = [await task('Уйдёт', part, undefined, '5'), await task('Останется', part, undefined, 'много'), await task('Придёт', part)];
    await setTaskRelease([leaves, stays], release.id, owner);
    // Запускает тот, кто закрытого проекта не видит, а снимок всё равно полный.
    await startRelease(release.boardId, productAdmin);
    const snapshot = (await pool.query<{ id: string; estimate: number | null }>(
      'SELECT record_id AS id, estimate FROM dev_release_scope WHERE release_id = $1 ORDER BY record_id', [release.id])).rows;
    expect(snapshot.map((r) => [Number(r.id), r.estimate])).toEqual([[own, 3], [leaves, 5], [stays, null]]);

    const changes = async (viewer: Viewer) => (await readReleaseCard(viewer, release.boardId))?.changes;
    expect(await changes(owner)).toEqual({ planned: 3, added: 0, removed: 0 });
    for (const viewer of [productAdmin, member]) expect(await changes(viewer)).toEqual({ planned: 1, added: 0, removed: 0 });

    await setTaskRelease([leaves], null, owner);
    await setTaskRelease([joins], release.id, owner);
    const late = await task('Добавлена под веху', product, milestone);
    expect(await changes(owner)).toEqual({ planned: 3, added: 2, removed: 1 });
    for (const viewer of [productAdmin, member]) {
      const card = (await readReleaseCard(viewer, release.boardId))!;
      expect(card).toMatchObject({ state: 'active', total: 2, changes: { planned: 1, added: 1, removed: 0 } });
      expect(JSON.stringify(card)).not.toContain(hidden);
    }
    // Удалённая задача ушла из релиза: сейчас в нём planned + added − removed.
    await deleteRecord(own, owner);
    const card = (await readReleaseCard(owner, release.boardId))!;
    expect(card.changes).toEqual({ planned: 3, added: 2, removed: 2 });
    expect(card.total).toBe(3);
    expect(late).toBeGreaterThan(0);

    for (const viewer of [partMember, guest]) {
      expect(await readReleaseCard(viewer, release.boardId)).toBeNull();
      await expect(startRelease(release.boardId, viewer)).rejects.toMatchObject({ status: expect.any(Number) });
    }
    await expect(startRelease(release.boardId, member)).rejects.toMatchObject({ status: 403 });
  }), SLOW);

  it('внешний участник релиз не запустит и паспорта не увидит, даже управляя доской', () => run(async () => {
    const release = await makeRelease('Внутренний', guestProduct);
    await saveRelease(release.boardId, passport(), owner);
    await pool.query('UPDATE boards SET created_by = $2 WHERE id = $1', [release.boardId, guest.userId]);
    await expect(startRelease(release.boardId, guest)).rejects.toMatchObject({ status: 403 });
    expect(await readReleaseCard(guest, release.boardId)).toBeNull();
    expect((await stored(release.id)).startedAt).toBeNull();
  }), SLOW);

  it('ответственный правит паспорт и запускает без права на доску, но не передаёт релиз и не трогает доску', () => run(async () => {
    const release = await ready('Ответственного');
    const refused = { status: 403 };
    // Назначить ответственным себя, чтобы получить право, нельзя.
    await expect(saveRelease(release.boardId, { ownerId: member.userId }, member)).rejects.toMatchObject(refused);
    await expect(saveRelease(release.boardId, { why: 'Чужое' }, member)).rejects.toMatchObject(refused);
    expect((await readReleaseCard(member, release.boardId))!.canRun).toBe(false);

    await saveRelease(release.boardId, { ownerId: member.userId }, owner);
    expect((await readReleaseCard(member, release.boardId))!.canRun).toBe(true);
    await saveRelease(release.boardId, { why: 'Правка ответственного', version: '1.1', ownerId: member.userId }, member);
    for (const ownerId of [owner.userId, null]) {
      await expect(saveRelease(release.boardId, { ownerId, why: 'Не сохранится' }, member)).rejects.toMatchObject(refused);
    }
    await expect(updateBoard(release.boardId, { name: `Иначе ${tag}` }, member)).rejects.toMatchObject(refused);
    const plain = await createBoard({ name: `Вехи ${tag}`, kind: 'milestones', projectId: product }, owner.userId, owner);
    await expect(saveRelease(plain.id, passport(), member)).rejects.toMatchObject(refused);
    await startRelease(release.boardId, member);
    expect(await stored(release.id)).toMatchObject({ startedBy: member.userId });
    expect(await readReleaseCard(member, release.boardId)).toMatchObject({ state: 'active', why: 'Правка ответственного', version: '1.1', owner: { id: member.userId } });

    // Бывший ответственный права теряет.
    await saveRelease(release.boardId, { ownerId: owner.userId }, productAdmin);
    await expect(saveRelease(release.boardId, { why: 'Бывший' }, member)).rejects.toMatchObject(refused);
    expect((await readReleaseCard(member, release.boardId))!.canRun).toBe(false);
  }), SLOW);

  it('ответственного сменили, пока он ждал доску: запуск отклонён', () => run(async () => {
    const release = await ready('Переданный');
    await saveRelease(release.boardId, { ownerId: member.userId }, owner);
    const [handed, started] = await queuedOn(release.boardId, [
      () => saveRelease(release.boardId, { ownerId: owner.userId }, owner), () => startRelease(release.boardId, member),
    ]);
    expect(handed!.status).toBe('fulfilled');
    expect(started).toMatchObject({ status: 'rejected', reason: { status: 403 } });
    expect((await stored(release.id)).startedAt).toBeNull();
  }), SLOW);

  it('уволенный, внешний и тот, кому закрыт продукт, ответственными права не получают', () => run(async () => {
    const release = await ready('Без прав');
    const setOwner = (boardId: number, userId: number) => pool.query('UPDATE dev_releases SET owner_id = $2 WHERE board_id = $1', [boardId, userId]);
    const refusedFor = async (boardId: number, viewer: Viewer): Promise<void> => {
      for (const act of [() => startRelease(boardId, viewer), () => saveRelease(boardId, { why: 'Чужое' }, viewer)]) {
        const error = await act().then(() => null, (e: { status?: number }) => e);
        expect([403, 404]).toContain(error?.status);
      }
      expect(await readReleaseCard(owner, boardId)).toMatchObject({ startedAt: null, why: 'Вход без пароля' });
    };
    await setOwner(release.boardId, member.userId);
    await pool.query(`UPDATE users SET status = 'blocked' WHERE id = $1`, [member.userId]);
    try {
      await refusedFor(release.boardId, member);
    } finally {
      await pool.query(`UPDATE users SET status = 'active' WHERE id = $1`, [member.userId]);
    }
    await setOwner(release.boardId, partMember.userId);
    await refusedFor(release.boardId, partMember);
    expect(await readReleaseCard(partMember, release.boardId)).toBeNull();

    const open = await makeRelease('Внешнего', guestProduct);
    await saveRelease(open.boardId, passport(), owner);
    await setOwner(open.boardId, guest.userId);
    await refusedFor(open.boardId, guest);
    expect(await readReleaseCard(guest, open.boardId)).toBeNull();
  }), SLOW);

  it('два запуска сразу и повторный запуск дают один снимок', () => run(async () => {
    const release = await ready('Двойной');
    const first = await task('Первая', product);
    await setTaskRelease([first], release.id, owner);
    const results = await queuedOn(release.boardId, [() => startRelease(release.boardId, owner), () => startRelease(release.boardId, productAdmin)]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    const before = await stored(release.id);
    expect(before).toMatchObject({ startedBy: owner.userId, rows: 1 });
    await setTaskRelease([await task('Вторая', product)], release.id, owner);
    await startRelease(release.boardId, productAdmin);
    expect(await stored(release.id)).toEqual(before);
    expect((await readReleaseCard(owner, release.boardId))!.changes).toEqual({ planned: 1, added: 1, removed: 0 });
  }), SLOW);

  it('у запущенного обязательное не стереть ни карточкой, ни настройками доски, ни одновременно с запуском', () => run(async () => {
    const release = await ready('Защищённый');
    const [started, erased] = await queuedOn(release.boardId, [
      () => startRelease(release.boardId, owner), () => updateBoard(release.boardId, { startsOn: null, endsOn: null }, owner),
    ]);
    expect(started!.status).toBe('fulfilled');
    expect(erased).toMatchObject({ status: 'rejected', reason: { status: 400, message: expect.stringContaining('срок') } });

    for (const input of [{ why: '' }, { audience: null }, { success: ' ' }, { version: null }, { endsOn: null }, { ownerId: null }]) {
      await expect(saveRelease(release.boardId, input, owner)).rejects.toMatchObject({ status: 400, code: 'release_incomplete' });
    }
    await expect(updateBoard(release.boardId, { startsOn: null, endsOn: null }, owner)).rejects.toMatchObject({ status: 400 });
    expect(await readReleaseCard(owner, release.boardId)).toMatchObject({ state: 'active', missing: [], endsOn: due, version: '1.0' });

    // Менять можно: и карточкой, и настройками доски.
    const later = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
    await updateBoard(release.boardId, { endsOn: later, goal: null }, owner);
    await saveRelease(release.boardId, { why: 'Иначе', ownerId: productAdmin.userId }, owner);
    expect(await readReleaseCard(owner, release.boardId)).toMatchObject({ endsOn: later, why: 'Иначе', owner: { id: productAdmin.userId } });
    // У незапущенного срок по-прежнему можно очистить.
    const draft = await ready('Черновик');
    await updateBoard(draft.boardId, { startsOn: null, endsOn: null }, owner);
    expect(await readReleaseCard(owner, draft.boardId)).toMatchObject({ state: 'draft', endsOn: null });
  }), SLOW);

  it('выпуск ставит дату, возврат снимает, архив не ставит; после возврата релиз закрывается снова', () => run(async () => {
    const release = await ready('Выпускаемый');
    await startRelease(release.boardId, owner);
    const state = async () => (await readReleaseCard(owner, release.boardId))!.state;
    const close = () => closeReleaseBoard(release.boardId, owner.userId, { carryoverReleaseId: null }, owner);

    await archiveBoards([release.boardId], owner.userId, owner);
    expect((await stored(release.id)).releasedAt).toBeNull();
    expect(await state()).toBe('archived');
    await unarchiveBoards([release.boardId], owner.userId, owner);
    expect(await state()).toBe('active');

    await close();
    expect((await stored(release.id)).releasedAt).not.toBeNull();
    expect(await readReleaseCard(owner, release.boardId)).toMatchObject({ state: 'released', changes: null, missing: [] });
    await expect(startRelease(release.boardId, owner)).rejects.toMatchObject({ status: 409 });

    await unarchiveBoards([release.boardId], owner.userId, owner);
    expect((await stored(release.id)).releasedAt).toBeNull();
    expect(await state()).toBe('active');
    await close();
    expect(await state()).toBe('released');
  }), SLOW);

  it('закрывает ответственный без права на доску — и только запущенный релиз', () => run(async () => {
    const release = await ready('Закрывает ответственный');
    const next = await ready('Следующий за ним');
    await saveRelease(release.boardId, { ownerId: member.userId }, owner);
    const close = (viewer: Viewer) => closeReleaseBoard(release.boardId, viewer.userId, { carryoverReleaseId: next.id }, viewer);
    for (const viewer of [member, owner]) {
      await expect(close(viewer)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('только запущенный') });
      await expect(previewReleaseClose(release.boardId, viewer)).rejects.toMatchObject({ status: 409 });
    }
    await startRelease(release.boardId, member);
    // Бывший ответственный уже не закроет.
    await saveRelease(release.boardId, { ownerId: owner.userId }, owner);
    await expect(close(member)).rejects.toMatchObject({ status: 403 });
    await saveRelease(release.boardId, { ownerId: member.userId }, owner);
    await close(member);
    expect(await readReleaseCard(owner, release.boardId)).toMatchObject({ state: 'released' });
    const plain = await createBoard({ name: `Обычные вехи ${tag}`, kind: 'milestones', projectId: product }, owner.userId, owner);
    await expect(closeReleaseBoard(plain.id, member.userId, {}, member)).rejects.toMatchObject({ status: 403 });
  }), SLOW);

  it('из карточки идущего релиза без причины не добавить; в остальных местах причину не требуем', () => run(async () => {
    const release = await ready('С причинами');
    const [early, urgent, quiet] = [await task('До старта', product), await task('Срочная', product), await task('Из бэклога', product)];
    await setTaskRelease([early], release.id, owner, { fromCard: true });
    await startRelease(release.boardId, owner);
    await expect(setTaskRelease([urgent], release.id, owner, { fromCard: true, reason: '  ' })).rejects.toMatchObject({ status: 400, code: 'release_reason_required' });
    await setTaskRelease([urgent], release.id, owner, { fromCard: true, reason: ' Ломает вход ' });
    await setTaskRelease([quiet], release.id, owner);
    const { tasks } = (await readReleaseTasks(owner, release.boardId))!;
    expect(new Map(tasks.map((t) => [t.id, [t.planned, t.reason]]))).toEqual(new Map([
      [early, [true, null]], [urgent, [false, 'Ломает вход']], [quiet, [false, null]],
    ]));
  }), SLOW);

  it('задачи релиза: скрытых нет, ушедшее видно, перенос помнит прежний релиз, подзадача закрытой вехи не теряется', () => run(async () => {
    const release = await ready('С задачами');
    const next = await makeRelease('Приёмник');
    const [own, secret, gone] = [await task('Своя', product, undefined, 3), await task('Скрытая', part), await task('Уйдёт', product)];
    const milestone = await task('Закрытая веха', product);
    const orphan = await task('Открытая подзадача', product, milestone);
    await place(milestone, release.boardId);
    await setTaskRelease([own, secret, gone], release.id, owner);
    await startRelease(release.boardId, owner);
    await setTaskRelease([gone], next.id, owner, { move: true });

    const seen = async (viewer: Viewer, boardId: number) => (await readReleaseTasks(viewer, boardId))!;
    expect((await seen(owner, release.boardId)).tasks.map((t) => t.id).sort()).toEqual([own, secret, orphan].sort());
    const partial = await seen(productAdmin, release.boardId);
    expect(partial.tasks.map((t) => t.id).sort()).toEqual([own, orphan].sort());
    expect(JSON.stringify(partial)).not.toContain('Скрытая');
    expect(partial.tasks.find((t) => t.id === own)).toMatchObject({ planned: true, estimate: 3, plannedEstimate: 3, carriedFrom: null });
    expect(partial.gone).toEqual([expect.objectContaining({ id: gone, why: 'moved', movedTo: `Приёмник ${tag}` })]);
    expect(await readReleaseTasks(partMember, release.boardId)).toBeNull();
    expect(await readReleaseTasks(guest, release.boardId)).toBeNull();

    await pool.query(
      `UPDATE records r SET status_id = (SELECT s.id FROM statuses s JOIN object_types ot ON ot.status_set_id = s.status_set_id
                                          WHERE ot.id = r.object_type_id AND s.active IS FALSE AND s.key = 'done' LIMIT 1) WHERE r.id = $1`, [milestone]);
    await closeReleaseBoard(release.boardId, owner.userId, { carryoverReleaseId: next.id }, owner);
    const carried = new Map((await seen(owner, next.boardId)).tasks.map((t) => [t.id, t.carriedFrom?.name ?? null]));
    expect(carried).toEqual(new Map([[own, '1.0'], [secret, '1.0'], [orphan, '1.0'], [gone, null]]));
  }), SLOW);

  it('список релизов: состояния, прогноз как в карточке, чужим ни релизов, ни продукта', () => run(async () => {
    // Восемь недель по задаче: темп виден, прогноз есть.
    for (let week = 1; week <= 8; week += 1) {
      const id = await task(`История ${week}`, product);
      await pool.query(
        `UPDATE records r SET status_id = (SELECT s.id FROM statuses s JOIN object_types ot ON ot.status_set_id = s.status_set_id
                                            WHERE ot.id = r.object_type_id AND s.active IS FALSE AND s.key = 'done' LIMIT 1) WHERE r.id = $1`, [id]);
      await pool.query(`UPDATE records SET status_since = now() - $2 * interval '7 days' WHERE id = $1`, [id, week]);
    }
    const active = await ready('Список идёт');
    await setTaskRelease([await task('Открытая', product), await task('Скрытая в списке', part)], active.id, owner);
    await startRelease(active.boardId, owner);
    const planned = await ready('Список впереди');
    const draft = await makeRelease('Список черновик');

    const listed = async (viewer: Viewer, projectId: number | null) => {
      const { product: found, items } = await readReleaseList(viewer, projectId);
      return { product: found, of: (boardId: number) => items.find((r) => r.boardId === boardId) };
    };
    const full = await listed(owner, part);
    expect(full.product).toMatchObject({ id: product });
    expect([active, planned, draft].map((r) => full.of(r.boardId)?.state)).toEqual(['active', 'planned', 'draft']);
    expect(full.of(active.boardId)).toMatchObject({ total: 2, closed: 0 });
    expect(full.of(active.boardId)!.forecast?.p50).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await readReleaseCard(owner, active.boardId))!.forecast).toEqual(full.of(active.boardId)!.forecast);
    expect(full.of(planned.boardId)!.forecast).toBeNull();

    expect((await listed(productAdmin, null)).of(active.boardId)).toMatchObject({ total: 1 });
    // Проект не виден — не говорим, что он в продукте; продукт не виден — нет и релизов.
    expect(await readReleaseList(productAdmin, part)).toEqual({ product: null, items: [], creatable: [] });
    expect(await readReleaseList(partMember, part)).toEqual({ product: null, items: [], creatable: [] });
    expect((await readReleaseList(guest, null)).items).toEqual([]);
  }), SLOW);

  it('новый релиз и сборка: веха, чужая блокировка и бэклог — только видимое', () => run(async () => {
    await expect(createRelease({ productId: product, name: 'Чужой' }, member)).rejects.toMatchObject({ status: 403 });
    const made = await createRelease({ productId: product, name: `Сборка ${tag}`, version: '2.0', endsOn: due }, owner);
    expect(made).toMatchObject({ productId: product, version: '2.0', endsOn: due });

    const mine = await task('В сборке', product);
    const secret = await task('Секретный блокер', part);
    await setTaskRelease([mine], made.id, owner);
    await pool.query(`INSERT INTO record_links (from_id, to_id, kind) VALUES ($1, $2, 'blocks')`, [secret, mine]);

    const full = (await readReleaseBuild(owner, made.boardId))!;
    expect(full.parts).toMatchObject([{ id: mine, milestoneId: null, viaBoard: false, canChange: true, waits: [{ id: secret }] }]);
    expect(full.capacity.workDays).toBeGreaterThanOrEqual(0);
    expect((await readReleaseBuild(productAdmin, made.boardId))!.parts).toMatchObject([{ id: mine, waits: [] }]);
    expect(await readReleaseBuild(guest, made.boardId)).toBeNull();

    // Взятой в релиз среди предложений нет, а новая задача бэклога появляется.
    const before = await suggestForRelease(owner, made.boardId);
    expect(before.items.map((i) => i.id)).not.toContain(mine);
    const queued = await task('Ждёт в бэклоге', product);
    // В бэклог попадает только то, что прошло «Разбор».
    await pool.query(`INSERT INTO dev_intake_state (record_id, account_id, state, triaged_at) VALUES ($1, 1, 'accepted', now())
                      ON CONFLICT (record_id) DO UPDATE SET state = 'accepted', triaged_at = now()`, [queued]);
    expect((await suggestForRelease(owner, made.boardId)).total).toBe(before.total + 1);
    expect((await suggestForRelease(productAdmin, made.boardId)).items.map((i) => i.id)).not.toContain(secret);
  }), SLOW);
});

const migDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../packages/db/migrations');
const hasMigration0333And0334 =
  existsSync(resolve(migDir, '0333_dev_product_releases.sql'))
  && existsSync(resolve(migDir, '0334_dev_release_passport.sql'));

describe.runIf(hasMigration0333And0334)('миграция 0334', () => {
  const read = (name: string): string => readFileSync(resolve(migDir, name), 'utf8');
  const sql = hasMigration0333And0334 ? read('0334_dev_release_passport.sql') : '';
  const rollback = sql.split('\n').filter((line) => /^--\s+(DROP|ALTER) TABLE/.test(line)).map((line) => line.replace(/^--\s+/, '')).join('\n');

  // Своя схема с заглушками: откат на общих таблицах запер бы соседние тесты.
  it('применяется дважды и после отката; дату выпуска получает только релиз, закрытый с итогом', async () => {
    const schema = `m0334_${Date.now()}`;
    const client = await bypassConnect();
    try {
      await client.query(`CREATE SCHEMA ${schema}`);
      await client.query(`SET search_path TO ${schema}`);
      await client.query(`SELECT set_config('app.current_account', '1', false)`);
      await client.query(`
        CREATE TABLE accounts (id bigint PRIMARY KEY);
        CREATE TABLE users (id bigint PRIMARY KEY);
        CREATE TABLE records (id bigint PRIMARY KEY);
        CREATE TABLE boards (id bigint PRIMARY KEY, closed_at timestamptz);
        CREATE TABLE board_results (board_id bigint PRIMARY KEY, closed_at timestamptz NOT NULL);
        CREATE TABLE project_code (project_id bigint PRIMARY KEY, parent_project_id bigint);
        INSERT INTO accounts VALUES (1); INSERT INTO records VALUES (12);
        INSERT INTO boards VALUES (1, NULL), (2, '2026-12-01'), (3, '2026-12-02'), (4, '2026-12-05');
        INSERT INTO board_results VALUES (2, '2026-12-01'), (4, '2026-12-03');`);
      await client.query(read('0333_dev_product_releases.sql'));
      await client.query(`INSERT INTO dev_releases (account_id, board_id, version) SELECT 1, id, '1.0' FROM boards`);
      const released = async () => (await client.query(
        'SELECT board_id::int AS id FROM dev_releases WHERE released_at IS NOT NULL ORDER BY 1')).rows.map((r) => r.id);

      await client.query(sql);
      await client.query(sql);
      expect(await released()).toEqual([2]);
      expect((await client.query('SELECT count(*)::int AS n FROM dev_releases WHERE started_at IS NULL')).rows[0].n).toBe(4);
      await client.query('INSERT INTO dev_release_scope (account_id, release_id, record_id, planned) SELECT 1, id, 12, true FROM dev_releases WHERE board_id = 1');
      await expect(client.query('INSERT INTO dev_release_scope (account_id, release_id, record_id) SELECT 1, id, 12 FROM dev_releases WHERE board_id = 1')).rejects.toMatchObject({ code: '23505' });

      expect(rollback.split('\n')).toHaveLength(2);
      await client.query(rollback);
      const left = (await client.query(
        `SELECT column_name AS c FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'dev_releases' ORDER BY ordinal_position`, [schema])).rows.map((r) => r.c);
      expect(left).toEqual(['id', 'account_id', 'board_id', 'version', 'created_by', 'created_at', 'updated_at']);
      expect((await client.query(`SELECT count(*)::int AS n FROM dev_releases WHERE version = '1.0'`)).rows[0].n).toBe(4);
      await client.query(sql);
      expect(await released()).toEqual([2]);
    } finally {
      await client.query('RESET search_path').catch(() => undefined);
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined);
      await client.query(`SELECT set_config('app.current_account', '', false)`).catch(() => undefined);
      client.release();
    }
  }, SLOW);
});
