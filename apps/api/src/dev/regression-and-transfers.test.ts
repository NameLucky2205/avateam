// Тесты GitLab #416: регрессии с памятью сломавшего релиза (brokenInReleaseId),
// группа «Найдено в релизе» (foundInRelease) и счётчик переносов между релизами (releaseTransferCount).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import { createRecord, getRecord, setStatus, type Viewer } from '../records.js';
import { readBacklog } from './backlog.js';
import { createBoard } from './boards.js';
import { saveRelease, setTaskRelease } from './product-release-actions.js';
import { parseReleaseTransferCount, readFoundInReleaseBugs } from './product-releases.js';
import { saveProjectCode } from './project-code.js';
import { reportTaskRegression } from './regression.js';
import { readReleaseBuild } from './release-build.js';
import { closeReleaseBoard } from './release-close.js';
import { readReleaseCard, startRelease } from './release-passport.js';
import { readReleaseTasks } from './release-tasks.js';

const SLOW = 60_000;
const run = <T>(fn: () => Promise<T>): Promise<T> => runWithAccount(1, fn);

describe('GitLab #416: чистые правила parseReleaseTransferCount', () => {
  it('корректно разбирает счётчик переносов', () => {
    expect(parseReleaseTransferCount(undefined)).toBe(0);
    expect(parseReleaseTransferCount(null)).toBe(0);
    expect(parseReleaseTransferCount('abc')).toBe(0);
    expect(parseReleaseTransferCount(-3)).toBe(0);
    expect(parseReleaseTransferCount('2')).toBe(2);
    expect(parseReleaseTransferCount(3)).toBe(3);
  });
});

describe('GitLab #416: регрессии, foundInRelease и releaseTransferCount (PostgreSQL)', () => {
  const tag = `reg-416-${Date.now()}`;
  const users: number[] = [];
  const projects: number[] = [];
  let owner: Viewer;
  let member: Viewer;
  let external: Viewer;
  let product: number;
  let visiblePart: number;
  let hiddenPart: number;

  const due = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const form = (extra: Record<string, unknown>) => ({ kind: 'internal', codeMode: null, externalUrl: '', repoIds: [], ...extra });

  async function makeUser(name: string, role: 'admin' | 'member', isStaff = true): Promise<Viewer> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO users (account_id, login, name, role, status, kind)
       VALUES (1, $1, $2, $3, 'active', $4) RETURNING id`,
      [`${tag}-${name}`, name, role, isStaff ? 'staff' : 'client'],
    );
    const userId = Number(rows[0]!.id);
    users.push(userId);
    return { userId, role, isStaff };
  }

  async function makeProject(title: string, mode: 'all' | 'only_me' = 'all'): Promise<number> {
    const rec = await createRecord({
      objectTypeKey: 'project',
      title,
      data: {},
      assigneeIds: [owner.userId],
    }, owner.userId);
    const id = Number(rec.id);
    projects.push(id);
    if (mode === 'only_me') {
      await pool.query(
        `INSERT INTO project_access (project_id, account_id, owner_id, mode)
         VALUES ($1, 1, $2, 'selected')
         ON CONFLICT (project_id) DO UPDATE SET mode = 'selected'`,
        [id, owner.userId],
      );
    }
    return id;
  }

  async function makeTask(title: string, projectId: number, extraData: Record<string, unknown> = {}): Promise<number> {
    const rec = await createRecord({
      objectTypeKey: 'task',
      title,
      projectId,
      data: { _dev: true, ...extraData },
      assigneeIds: [],
    }, owner.userId);
    return Number(rec.id);
  }

  async function makeRelease(name: string, version: string, start = false): Promise<{ releaseId: number; boardId: number }> {
    const board = await createBoard({ name, kind: 'milestones', projectId: product }, owner.userId, owner);
    const head = await saveRelease(board.id, {
      version,
      endsOn: due,
      why: 'Цель релиза',
      audience: 'Клиенты',
      success: 'Метрика',
      ownerId: owner.userId,
    }, owner);
    if (start) await startRelease(board.id, owner);
    return { releaseId: head.id, boardId: board.id };
  }

  beforeAll(async () => {
    await run(async () => {
      owner = await makeUser('owner', 'admin', true);
      member = await makeUser('member', 'member', true);
      external = await makeUser('ext', 'member', false);

      product = await makeProject(`Продукт ${tag}`);
      visiblePart = await makeProject(`Сервис ${tag}`);
      hiddenPart = await makeProject(`Секретный ${tag}`, 'only_me');

      await saveProjectCode(product, form({ isProductRoot: true }), owner);
      await saveProjectCode(visiblePart, form({ parentId: product }), owner);
      await saveProjectCode(hiddenPart, form({ parentId: product }), owner);

      // Рабочая доска для бэклога
      await createBoard({ name: `Работа ${tag}`, kind: 'standard', projectId: visiblePart }, owner.userId, owner);
    });
  }, 60_000);

  afterAll(async () => {
    await run(async () => {
      if (projects.length) {
        await pool.query('DELETE FROM boards WHERE project_id = ANY($1::bigint[])', [projects]);
        await pool.query('DELETE FROM records WHERE project_id = ANY($1::bigint[])', [projects]);
        await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [projects]);
      }
      if (users.length) {
        await pool.query('DELETE FROM outbox WHERE event_id IN (SELECT id FROM domain_events WHERE actor_id = ANY($1::bigint[]))', [users]);
        await pool.query('DELETE FROM domain_events WHERE actor_id = ANY($1::bigint[])', [users]);
        await pool.query('DELETE FROM notifications WHERE user_id = ANY($1::bigint[])', [users]);
        await pool.query('DELETE FROM record_actions WHERE author_id = ANY($1::bigint[])', [users]);
        await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
      }
    });
  }, 60_000);

  it('увеличивает releaseTransferCount при переносе между релизами (setTaskRelease и закрытие релиза next_release) и отдаёт в backlog & release-build', async () => {
    await run(async () => {
      const r1 = await makeRelease(`Релиз 1.0 ${tag}`, '1.0.0', true);
      const r2 = await makeRelease(`Релиз 1.1 ${tag}`, '1.1.0', false);
      const r3 = await makeRelease(`Релиз 1.2 ${tag}`, '1.2.0', false);

      const taskId = await makeTask(`Переносимая задача ${tag}`, visiblePart);
      // Принимаем в бэклог, чтобы проверить releaseTransferCount в очереди бэклога
      await pool.query(
        `INSERT INTO dev_intake_state (account_id, record_id, state, triaged_by, triaged_at)
         VALUES (1, $1, 'accepted', $2, now())
         ON CONFLICT (record_id) DO UPDATE SET state = 'accepted'`,
        [taskId, owner.userId],
      );
      // Постановка из «без релиза» в r1 НЕ считается переносом (count = 0)
      await setTaskRelease([taskId], r1.releaseId, owner);
      let rec = await getRecord(taskId, owner);
      expect(parseReleaseTransferCount(rec?.data?.releaseTransferCount)).toBe(0);

      // Перенос #1: через закрытие r1 -> next_release r2
      await closeReleaseBoard(r1.boardId, owner.userId, {
        carryoverReleaseId: r2.releaseId,
        decisions: [{ recordId: taskId, action: 'next_release', targetReleaseId: r2.releaseId }],
      }, owner);
      rec = await getRecord(taskId, owner);
      expect(parseReleaseTransferCount(rec?.data?.releaseTransferCount)).toBe(1);

      // Перенос #2: явный move через setTaskRelease (то же вызывает MCP move_release_task) r2 -> r3
      await setTaskRelease([taskId], r3.releaseId, owner, { move: true });
      rec = await getRecord(taskId, owner);
      expect(parseReleaseTransferCount(rec?.data?.releaseTransferCount)).toBe(2);

      // Проверяем releaseTransferCount в backlog, release-tasks и release-build
      const backlog = await readBacklog(visiblePart, owner);
      const backlogItem = backlog.items.find((i) => i.id === taskId);
      expect(backlogItem?.releaseTransferCount).toBe(2);

      const relTasks = await readReleaseTasks(owner, r3.boardId);
      expect(relTasks?.tasks.find((t) => t.id === taskId)?.releaseTransferCount).toBe(2);

      const build = await readReleaseBuild(owner, r3.boardId);
      expect(build?.parts.find((p) => p.id === taskId)?.releaseTransferCount).toBe(2);

      // Снятие из релиза в null не увеличивает счётчик
      await setTaskRelease([taskId], null, owner);
      rec = await getRecord(taskId, owner);
      expect(parseReleaseTransferCount(rec?.data?.releaseTransferCount)).toBe(2);
    });
  }, SLOW);

  it('POST report-regression создаёт баг с auto-brokenInReleaseId + link rel, переоткрывает задачу и заполняет foundInRelease с соблюдением RBAC', async () => {
    await run(async () => {
      const rel = await makeRelease(`Релиз 2.0 ${tag}`, '2.0.0', false);
      const task1 = await makeTask(`Фича оплаты ${tag}`, visiblePart);
      const task2 = await makeTask(`Фича корзины ${tag}`, visiblePart);
      const secretTask = await makeTask(`Секретная фича ${tag}`, hiddenPart);

      await setTaskRelease([task1, task2, secretTask], rel.releaseId, owner);

      // Открытую задачу нельзя отметить регрессией
      await expect(reportTaskRegression(task1, { mode: 'create_bug' }, owner)).rejects.toMatchObject({ status: 400 });
      // Внешнему пользователю запрещено
      await expect(reportTaskRegression(task1, { mode: 'create_bug' }, external)).rejects.toMatchObject({ status: 403 });

      // Закрываем все три задачи
      await setStatus(task1, 'done', owner.userId, { role: 'admin', silent: true });
      await setStatus(task2, 'done', owner.userId, { role: 'admin', silent: true });
      await setStatus(secretTask, 'done', owner.userId, { role: 'admin', silent: true });

      // 1) Режим create_bug: автоподстановка brokenInReleaseId из релиза закрытой задачи + связь rel
      const created = await reportTaskRegression(task1, {
        mode: 'create_bug',
        description: 'После выкладки 2.0.0 падает 500 при оплате картой',
        destination: 'intake',
      }, owner);
      expect(created.mode).toBe('create_bug');
      expect(created.originalTaskId).toBe(task1);
      expect(created.brokenInReleaseId).toBe(rel.releaseId);
      expect(created.brokenInReleaseName).toBe('2.0.0');
      expect(created.linkId).toBeGreaterThan(0);

      const bugRec = await getRecord(created.recordId, owner);
      expect(bugRec?.data?.brokenInReleaseId).toBe(rel.releaseId);
      expect(bugRec?.data?.foundInRelease).toBe('2.0.0');
      const linkRows = (await pool.query(
        'SELECT from_id, to_id, kind FROM record_links WHERE id = $1',
        [created.linkId],
      )).rows;
      expect(linkRows).toEqual([{ from_id: created.recordId, to_id: task1, kind: 'rel' }]);

      // Секретная регрессия в закрытом проекте — не должна утечь member в foundInRelease!
      const secretBug = await reportTaskRegression(secretTask, { mode: 'create_bug' }, owner);
      expect(secretBug.brokenInReleaseId).toBe(rel.releaseId);

      // 2) Режим reopen: переоткрывает task2 и записывает brokenInReleaseId
      const reopened = await reportTaskRegression(task2, {
        mode: 'reopen',
        description: 'Сломалась корзина в 2.0.0',
      }, owner);
      expect(reopened.mode).toBe('reopen');
      expect(reopened.recordId).toBe(task2);
      expect(reopened.brokenInReleaseId).toBe(rel.releaseId);

      const task2After = await getRecord(task2, owner);
      expect(task2After?.statusKey).not.toBe('done');
      expect(task2After?.data?.brokenInReleaseId).toBe(rel.releaseId);

      // 3) foundInRelease в readReleaseCard, readReleaseTasks и readFoundInReleaseBugs
      const ownerCard = await readReleaseCard(owner, rel.boardId);
      const ownerFoundIds = (ownerCard?.foundInRelease ?? []).map((b) => b.id);
      expect(ownerFoundIds).toContain(created.recordId);
      expect(ownerFoundIds).toContain(task2);
      expect(ownerFoundIds).toContain(secretBug.recordId);

      const memberFound = await readFoundInReleaseBugs(member, rel.releaseId);
      const memberFoundIds = memberFound.map((b) => b.id);
      expect(memberFoundIds).toContain(created.recordId);
      expect(memberFoundIds).toContain(task2);
      expect(memberFoundIds).not.toContain(secretBug.recordId);

      const ownerRelTasks = await readReleaseTasks(owner, rel.boardId);
      expect((ownerRelTasks?.foundInRelease ?? []).map((b) => b.id)).toContain(created.recordId);
    });
  }, SLOW);
});
