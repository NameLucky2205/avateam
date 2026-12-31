// Тесты очереди QA «Проверка» и индикатора unverifiedCount в релизах (GitLab #429):
// модульные проверки + интеграция на реальной PostgreSQL.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import type { DeliveryView } from '../git/deployments.js';
import { createRecord, getRecord, setStatus, type Viewer } from '../records.js';
import { createBoard, moveRecord } from './boards.js';
import { saveRelease, setTaskRelease } from './product-release-actions.js';
import { saveProjectCode } from './project-code.js';
import {
  approveQaTask,
  classifyQaEnvironment,
  computeWaitingHours,
  normalizeQaEnvironment,
  QA_OVERDUE_HOURS,
  readQaQueue,
  returnQaTask,
  summarizeQaQueue,
} from './qa-queue.js';
import { readReleaseList } from './release-list.js';
import { readReleaseCard, startRelease } from './release-passport.js';

const SLOW = { timeout: 60_000 };
const run = <T>(fn: () => Promise<T>): Promise<T> => runWithAccount(1, fn);

describe('GitLab #429: чистые правила очереди QA', () => {
  const delivery = (over: Partial<DeliveryView>): DeliveryView => ({
    environment: 'staging',
    stage: 'test',
    stageId: null,
    repo: 'org/app',
    sha: 'abc1234',
    url: null,
    deployedAt: '2026-12-15T10:00:00.000Z',
    failedSha: null,
    failedAt: null,
    failedLast: false,
    ...over,
  });

  it('нормализует окружения в prod / staging / test / none', () => {
    expect(normalizeQaEnvironment('prod', 'production')).toBe('prod');
    expect(normalizeQaEnvironment('preprod', 'stage-1')).toBe('staging');
    expect(normalizeQaEnvironment('test', 'staging')).toBe('staging');
    expect(normalizeQaEnvironment('test', 'qa-stand')).toBe('test');
    expect(normalizeQaEnvironment('', '')).toBe('none');
  });

  it('выбирает старшее успешное окружение или статус сбоя выкладки', () => {
    expect(classifyQaEnvironment([])).toEqual({
      environment: 'none', environmentName: null, deployStatus: 'none', deployedAt: null,
    });
    expect(classifyQaEnvironment([
      delivery({ environment: 'qa', stage: 'test', deployedAt: '2026-12-15T08:00:00.000Z' }),
      delivery({ environment: 'staging', stage: 'preprod', deployedAt: '2026-12-15T09:00:00.000Z' }),
    ])).toMatchObject({ environment: 'staging', deployStatus: 'success', environmentName: 'staging' });

    expect(classifyQaEnvironment([
      delivery({ environment: 'production', stage: 'prod', deployedAt: '2026-12-15T10:00:00.000Z' }),
      delivery({ environment: 'staging', stage: 'preprod', deployedAt: '2026-12-15T11:00:00.000Z' }),
    ])).toMatchObject({ environment: 'prod', deployStatus: 'success' });

    expect(classifyQaEnvironment([
      delivery({ environment: 'staging', stage: 'preprod', deployedAt: null, failedAt: '2026-12-15T12:00:00.000Z', failedLast: true }),
    ])).toMatchObject({ environment: 'staging', deployStatus: 'failed' });
  });

  it('считает часы ожидания и сводку по очереди', () => {
    const now = Date.parse('2026-12-15T12:00:00.000Z');
    expect(computeWaitingHours('2026-12-15T06:00:00.000Z', now)).toBe(6);
    expect(computeWaitingHours('2026-12-16T00:00:00.000Z', now)).toBe(0);
    expect(computeWaitingHours(null, now)).toBe(0);

    expect(summarizeQaQueue([
      { overdue: true, environment: 'staging' },
      { overdue: false, environment: 'staging' },
      { overdue: true, environment: 'none' },
      { overdue: false, environment: 'prod' },
    ])).toEqual({
      total: 4,
      overdue: 2,
      byEnv: { prod: 1, staging: 2, test: 0, none: 1 },
    });
  });
});

describe('GitLab #429: интеграция очереди QA, RBAC, unverifiedCount и быстрых действий', () => {
  const tag = `qa-429-${Date.now()}`;
  const users: number[] = [];
  const projects: number[] = [];
  const repoIds: number[] = [];
  let owner: Viewer;
  let qaMember: Viewer;
  let devMember: Viewer;
  let product: number;
  let visibleProject: number;
  let secretProject: number;
  let repoId: number;

  const form = (extra: Record<string, unknown>) => ({ kind: 'internal', codeMode: null, externalUrl: '', repoIds: [], ...extra });
  const due = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

  async function makeUser(name: string, role: 'admin' | 'member'): Promise<Viewer> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO users (account_id, login, name, role, status, kind)
       VALUES (1, $1, $2, $3, 'active', 'staff') RETURNING id`,
      [`${tag}-${name}`, name, role],
    );
    const id = Number(rows[0]!.id);
    users.push(id);
    return { userId: id, role, isStaff: true };
  }

  async function makeProject(title: string, allowed: readonly Viewer[]): Promise<number> {
    const id = Number((await createRecord({ objectTypeKey: 'project', title, data: {}, assigneeIds: [owner.userId] }, owner.userId)).id);
    projects.push(id);
    await pool.query(
      `INSERT INTO project_access (project_id, account_id, owner_id, mode) VALUES ($1, 1, $2, 'selected')
       ON CONFLICT (project_id) DO UPDATE SET mode = 'selected'`,
      [id, owner.userId],
    );
    for (const v of allowed) {
      await pool.query(
        'INSERT INTO project_access_users (project_id, user_id, account_id) VALUES ($1, $2, 1) ON CONFLICT DO NOTHING',
        [id, v.userId],
      );
    }
    return id;
  }

  async function makeTask(
    title: string,
    projectId: number,
    opts: { statusKey?: string; assigneeIds?: number[]; data?: Record<string, unknown> } = {},
  ): Promise<number> {
    return Number((await createRecord({
      objectTypeKey: 'task',
      title: `${title} ${tag}`,
      statusKey: opts.statusKey ?? 'in_progress',
      projectId,
      data: { _dev: true, ...(opts.data ?? {}) },
      assigneeIds: opts.assigneeIds ?? [devMember.userId],
    }, owner.userId)).id);
  }

  beforeAll(() => run(async () => {
    const boss = (await pool.query<{ id: string }>(
      `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`,
    )).rows[0]!;
    owner = { userId: Number(boss.id), role: 'owner', isStaff: true };
    qaMember = await makeUser('qa', 'member');
    devMember = await makeUser('dev', 'member');

    product = await makeProject(`Продукт QA ${tag}`, [qaMember, devMember]);
    visibleProject = await makeProject(`Проект QA ${tag}`, [qaMember, devMember]);
    secretProject = await makeProject(`Секретный QA ${tag}`, []);
    await saveProjectCode(product, form({ isProductRoot: true }), owner);
    await saveProjectCode(visibleProject, form({ parentId: product }), owner);
    await saveProjectCode(secretProject, form({ parentId: product }), owner);

    const repoRow = (await pool.query<{ id: string }>(
      `INSERT INTO git_repos (account_id, provider, base_url, project_path, title)
       VALUES (1, 'gitlab', 'https://git.example.test', $1, $2) RETURNING id`,
      [`org/qa-${tag}`, `Repo ${tag}`],
    )).rows[0]!;
    repoId = Number(repoRow.id);
    repoIds.push(repoId);
  }), SLOW.timeout);

  afterAll(() => run(async () => {
    const recs = (await pool.query<{ id: string }>(
      'SELECT id FROM records WHERE account_id = 1 AND (project_id = ANY($1::bigint[]) OR id = ANY($1::bigint[]))',
      [projects],
    )).rows.map((r) => Number(r.id));
    if (recs.length) {
      await pool.query('DELETE FROM git_record_deliveries WHERE record_id = ANY($1::bigint[])', [recs]);
      await pool.query('UPDATE records SET parent_id = NULL WHERE id = ANY($1::bigint[])', [recs]);
    }
    await pool.query('DELETE FROM dev_releases WHERE board_id IN (SELECT id FROM boards WHERE project_id = ANY($1::bigint[]))', [projects]);
    for (const table of ['record_locations', 'record_assignees', 'record_actions']) {
      if (recs.length) await pool.query(`DELETE FROM ${table} WHERE record_id = ANY($1::bigint[])`, [recs]);
    }
    await pool.query('DELETE FROM board_results WHERE board_id IN (SELECT id FROM boards WHERE project_id = ANY($1::bigint[]))', [projects]);
    await pool.query('DELETE FROM boards WHERE project_id = ANY($1::bigint[])', [projects]);
    await pool.query('UPDATE project_code SET parent_project_id = NULL WHERE project_id = ANY($1::bigint[])', [projects]);
    if (recs.length) {
      await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[]) AND NOT id = ANY($2::bigint[])', [recs, projects]);
    }
    if (projects.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [projects]);
    if (repoIds.length) await pool.query('DELETE FROM git_repos WHERE id = ANY($1::bigint[])', [repoIds]);
    if (users.length) {
      await pool.query('DELETE FROM outbox WHERE event_id IN (SELECT id FROM domain_events WHERE actor_id = ANY($1::bigint[]))', [users]);
      await pool.query('DELETE FROM domain_events WHERE actor_id = ANY($1::bigint[])', [users]);
      await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
    }
  }), SLOW.timeout);

  it('возвращает задачи на проверке с окружением, ожиданием, релизом, RBAC и unverifiedCount', () => run(async () => {
    const relBoard = await createBoard({ name: `Релиз QA ${tag}`, kind: 'milestones', projectId: product }, owner.userId, owner);
    const rel = await saveRelease(relBoard.id, {
      why: 'Проверка QA', audience: 'Все', success: '0 багов', version: '3.0', endsOn: due, ownerId: owner.userId,
    }, owner);
    await startRelease(relBoard.id, owner);

    const stdBoard = await createBoard({ name: `Доска QA ${tag}`, kind: 'standard', projectId: visibleProject }, owner.userId, owner);
    const reviewCol = stdBoard.columns.find((c) => c.stage === 'review' || c.statusKey === 'review')!;

    // 1. Задача в статусе review (просроченная > 24 ч) с выкладкой на staging и серьёзностью P1.
    const tReview = await makeTask('На проверке staging', visibleProject, {
      statusKey: 'review',
      assigneeIds: [devMember.userId],
      data: { severity: 'P1' },
    });
    await setTaskRelease([tReview], rel.id, owner);
    await pool.query(
      `UPDATE records SET status_since = now() - interval '30 hours' WHERE id = $1`,
      [tReview],
    );
    await pool.query(
      `INSERT INTO git_record_deliveries (account_id, record_id, repo_id, environment, stage, sha, deployed_at)
       VALUES (1, $1, $2, 'staging', 'preprod', '111122223333', now() - interval '2 hours')`,
      [tReview, repoId],
    );

    // 2. Задача на доске в колонке проверки (через moveRecord), без выкладки.
    const tColReview = await makeTask('Колонка проверки', visibleProject, {
      statusKey: 'in_progress',
      assigneeIds: [qaMember.userId],
    });
    await moveRecord(tColReview, reviewCol.id, owner.userId, 1, undefined, owner);

    // 3. Обычная задача в работе и закрытая — НЕ должны попасть в очередь QA.
    const tInProgress = await makeTask('В работе', visibleProject, { statusKey: 'in_progress' });
    const tDone = await makeTask('Готовая', visibleProject, { statusKey: 'done' });
    await setTaskRelease([tInProgress, tDone], rel.id, owner);

    // 4. Секретная задача в review в закрытом проекте и в том же релизе.
    const tSecret = await makeTask('Секретная проверка', secretProject, { statusKey: 'review' });
    await setTaskRelease([tSecret], rel.id, owner);

    // Владелец видит обе видимые + секретную, и unverifiedCount = 2 в релизе (tReview + tSecret).
    const ownerQueue = await readQaQueue(owner, { productId: product });
    const ownerIds = ownerQueue.items.map((i) => i.id);
    expect(ownerIds).toContain(tReview);
    expect(ownerIds).toContain(tColReview);
    expect(ownerIds).toContain(tSecret);
    expect(ownerIds).not.toContain(tInProgress);
    expect(ownerIds).not.toContain(tDone);

    const reviewItem = ownerQueue.items.find((i) => i.id === tReview)!;
    expect(reviewItem).toMatchObject({
      environment: 'staging',
      deployStatus: 'success',
      overdue: true,
      severity: 'P1',
      releaseId: rel.id,
      projectId: visibleProject,
    });
    expect(reviewItem.waitingHours).toBeGreaterThanOrEqual(QA_OVERDUE_HOURS);

    // Фильтр по релизу отдаёт только задачи релиза (tReview и tSecret для owner).
    const byReleaseOwner = await readQaQueue(owner, { releaseId: rel.id });
    expect(byReleaseOwner.items.map((i) => i.id).sort((a, b) => a - b))
      .toEqual([tReview, tSecret].sort((a, b) => a - b));
    expect(byReleaseOwner.summary).toMatchObject({
      total: 2,
      byEnv: { prod: 0, staging: 1, test: 0, none: 1 },
    });

    // Фильтр по исполнителю и проекту.
    const byAssignee = await readQaQueue(owner, { projectId: visibleProject, assigneeId: qaMember.userId });
    expect(byAssignee.items.map((i) => i.id)).toEqual([tColReview]);

    // RBAC: qaMember НЕ видит tSecret ни в очереди QA, ни в unverifiedCount релиза!
    const memberQueue = await readQaQueue(qaMember, { releaseId: rel.id });
    expect(memberQueue.items.map((i) => i.id)).toEqual([tReview]);
    expect(JSON.stringify(memberQueue)).not.toContain('Секретная');

    const ownerCard = (await readReleaseCard(owner, relBoard.id))!;
    const memberCard = (await readReleaseCard(qaMember, relBoard.id))!;
    expect(ownerCard.unverifiedCount).toBe(2);
    expect(memberCard.unverifiedCount).toBe(1);

    const memberList = await readReleaseList(qaMember, visibleProject);
    expect(memberList.items.find((r) => r.id === rel.id)?.unverifiedCount).toBe(1);

    // Быстрое действие «Вернуть с причиной» (#404): причина 'other' без пояснения → 400.
    await expect(returnQaTask(tReview, owner, { returnReason: 'other' })).rejects.toMatchObject({ status: 400 });

    // Валидный возврат → статус in_progress, запись причины и выход из очереди QA.
    const ret = await returnQaTask(tReview, owner, { returnReason: 'not_working', returnNote: 'Ошибка 500 на /export' });
    expect(ret).toEqual({ ok: true, recordId: tReview, statusKey: 'in_progress' });
    const returnedRec = await getRecord(tReview, owner);
    expect(returnedRec?.statusKey).toBe('in_progress');
    expect(returnedRec?.data?.lastReturnReason).toBe('not_working');
    expect(returnedRec?.data?.lastReturnNote).toBe('Ошибка 500 на /export');

    // После возврата задача ушла из очереди, а unverifiedCount у member упал до 0.
    expect((await readQaQueue(qaMember, { releaseId: rel.id })).items).toHaveLength(0);
    expect((await readReleaseCard(qaMember, relBoard.id))!.unverifiedCount).toBe(0);

    // Повторная отправка на проверку → возвращается в очередь с returnCount >= 1.
    await setStatus(tReview, 'review', owner.userId, { role: 'owner' });
    const reReviewed = (await readQaQueue(owner, { releaseId: rel.id })).items.find((i) => i.id === tReview)!;
    expect(reReviewed.returnCount).toBeGreaterThanOrEqual(1);

    // Быстрое действие «Принять» → статус done, уходит из очереди, unverifiedCount = 0.
    const approved = await approveQaTask(tReview, owner, { comment: 'Проверено на staging' });
    expect(approved).toEqual({ ok: true, recordId: tReview, statusKey: 'done' });
    expect((await getRecord(tReview, owner))?.statusKey).toBe('done');
    expect((await readQaQueue(qaMember, { releaseId: rel.id })).items).toHaveLength(0);
    expect((await readReleaseCard(qaMember, relBoard.id))!.unverifiedCount).toBe(0);
  }), SLOW.timeout);

  it('#740: при усечении очереди отдаёт честные total/truncated/summary/projects и фильтрует productId/projectIds на сервере с RBAC', () => run(async () => {
    const productA = await makeProject(`Продукт A ${tag}`, [qaMember]);
    const projA = await makeProject(`Проект A ${tag}`, [qaMember]);
    const productB = await makeProject(`Продукт B ${tag}`, [qaMember]);
    const projB = await makeProject(`Проект B ${tag}`, [qaMember]);
    const secretB = await makeProject(`Скрытый B ${tag}`, []);
    await saveProjectCode(productA, form({ isProductRoot: true }), owner);
    await saveProjectCode(projA, form({ parentId: productA }), owner);
    await saveProjectCode(productB, form({ isProductRoot: true }), owner);
    await saveProjectCode(projB, form({ parentId: productB }), owner);
    await saveProjectCode(secretB, form({ parentId: productB }), owner);

    const tA1 = await makeTask('QA A1', projA, { statusKey: 'review' });
    const tA2 = await makeTask('QA A2', projA, { statusKey: 'review' });
    const tB1 = await makeTask('QA B1', projB, { statusKey: 'review' });
    const tSecretB = await makeTask('QA Secret B', secretB, { statusKey: 'review' });

    // A1 и A2 старее B1 → при limit=2 в items попадут только A1 и A2, а B1 окажется за порогом усечения.
    await pool.query(`UPDATE records SET status_since = now() - interval '40 hours' WHERE id = $1`, [tA1]);
    await pool.query(`UPDATE records SET status_since = now() - interval '30 hours' WHERE id = $1`, [tA2]);
    await pool.query(`UPDATE records SET status_since = now() - interval '2 hours' WHERE id = $1`, [tB1]);
    await pool.query(`UPDATE records SET status_since = now() - interval '1 hour' WHERE id = $1`, [tSecretB]);
    await pool.query(
      `INSERT INTO git_record_deliveries (account_id, record_id, repo_id, environment, stage, sha, deployed_at)
       VALUES (1, $1, $2, 'staging', 'preprod', 'aaaa11112222', now() - interval '1 hour')`,
      [tB1, repoId],
    );

    const truncated = await readQaQueue(qaMember, { projectIds: [projA, projB, secretB], limit: 2 });
    expect(truncated.items.map((i) => i.id)).toEqual([tA1, tA2]);
    expect(truncated.total).toBe(3);
    expect(truncated.limit).toBe(2);
    expect(truncated.truncated).toBe(true);
    // Сводка и список проектов построены по всей выборке (включая усечённую B1 на staging), но без secretB!
    expect(truncated.summary).toEqual({
      total: 3,
      overdue: 2,
      byEnv: { prod: 0, staging: 1, test: 0, none: 2 },
    });
    expect(truncated.projects.map((p) => p.id).sort((a, b) => a - b)).toEqual([projA, projB].sort((a, b) => a - b));
    expect(JSON.stringify(truncated)).not.toContain('Скрытый B');

    // Серверная фильтрация по productId находит B1 (и не сливает secretB для qaMember).
    const onlyB = await readQaQueue(qaMember, { productId: productB, limit: 2 });
    expect(onlyB.items.map((i) => i.id)).toEqual([tB1]);
    expect(onlyB.total).toBe(1);
    expect(onlyB.truncated).toBe(false);
    expect(onlyB.summary).toEqual({
      total: 1,
      overdue: 0,
      byEnv: { prod: 0, staging: 1, test: 0, none: 0 },
    });
    expect(onlyB.projects.map((p) => p.id)).toEqual([projB]);

    // Только скрытый проект в projectIds → пустая очередь без утечки.
    const hiddenOnly = await readQaQueue(qaMember, { projectIds: [secretB], limit: 2 });
    expect(hiddenOnly.items).toEqual([]);
    expect(hiddenOnly.total).toBe(0);
    expect(hiddenOnly.truncated).toBe(false);
  }), SLOW.timeout);
});
