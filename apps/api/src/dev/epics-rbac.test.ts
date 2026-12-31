// Интеграционные тесты прав на эпики и задачи релизов на реальной PostgreSQL (#777, #778):
//   - #777 (P1): запуск, добавление и перенос эпика проверяют видимость, право редактирования,
//     принадлежность продукту и конфликты с другими открытыми релизами (как setTaskRelease);
//     addEpicToRelease включает только открытые задачи; carryOverEpic не создаёт двойных связей
//     и не завышает releaseTransferCount.
//   - #778 (P2): наблюдатель (auditor) проекта или продукта получает 403 при создании, изменении,
//     привязке/отвязке задач, запуске, добавлении в релиз, переносе и удалении эпика.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import { createRecord, getRecord, setStatus, type Viewer } from '../records.js';
import { createBoard } from './boards.js';
import {
  addEpicToRelease,
  carryOverEpic,
  createDevEpic,
  deleteDevEpic,
  launchDevEpic,
  linkEpicTasks,
  listDevEpics,
  unlinkEpicTask,
  updateDevEpic,
} from './epics.js';
import { saveRelease, setTaskRelease } from './product-release-actions.js';
import { saveProjectCode } from './project-code.js';

const SLOW = { timeout: 60_000 };
const run = <T>(fn: () => Promise<T>): Promise<T> => runWithAccount(1, fn);

describe('dev/epics RBAC и состав релизов (#777, #778) на реальной PostgreSQL', () => {
  const tag = `epic-rbac-${Date.now()}`;
  const users: number[] = [];
  const projects: number[] = [];
  const epics: number[] = [];
  let owner: Viewer;
  let memberU: Viewer;
  let colleague: Viewer;
  let observerU: Viewer;

  let product1: number;
  let product2: number;
  let secretProject: number;
  let obsProject: number;
  let obsProduct: number;

  let r1: { id: number; boardId: number };
  let r2: { id: number; boardId: number };
  let r3: { id: number; boardId: number };
  let rObs: { id: number; boardId: number };

  const form = (extra: Record<string, unknown>) => ({
    kind: 'internal', codeMode: null, externalUrl: '', repoIds: [], ...extra,
  });
  const due = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

  async function makeUser(name: string, role: 'admin' | 'member' = 'member'): Promise<Viewer> {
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
    const id = Number((await createRecord(
      { objectTypeKey: 'project', title: `${title} ${tag}`, data: {}, assigneeIds: [owner.userId] },
      owner.userId,
    )).id);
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
    assigneeIds: number[],
    opts: { done?: boolean; authorId?: number } = {},
  ): Promise<number> {
    const id = Number((await createRecord(
      {
        objectTypeKey: 'task',
        title: `${title} ${tag}`,
        statusKey: 'in_progress',
        projectId,
        data: { _dev: true },
        assigneeIds,
      },
      opts.authorId ?? owner.userId,
    )).id);
    if (opts.done) await setStatus(id, 'done', owner.userId, { role: 'owner' });
    return id;
  }

  async function makeRelease(name: string, version: string, productId: number): Promise<{ id: number; boardId: number }> {
    const board = await createBoard({ name: `${name} ${tag}`, kind: 'milestones', projectId: productId }, owner.userId, owner);
    const head = await saveRelease(board.id, { version, endsOn: due }, owner);
    return { id: head.id, boardId: board.id };
  }

  async function activeReleaseIdsOf(recordId: number): Promise<number[]> {
    const { rows } = await pool.query<{ release_id: string }>(
      `SELECT release_id FROM dev_release_tasks WHERE account_id = 1 AND record_id = $1 AND removed_at IS NULL ORDER BY release_id`,
      [recordId],
    );
    return rows.map((r) => Number(r.release_id));
  }

  beforeAll(() => run(async () => {
    const boss = (await pool.query<{ id: string }>(
      `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`,
    )).rows[0]!;
    owner = { userId: Number(boss.id), role: 'owner', isStaff: true };
    memberU = await makeUser('member-u');
    colleague = await makeUser('colleague');
    observerU = await makeUser('observer-u');

    product1 = await makeProject('Продукт 1', [memberU, colleague]);
    product2 = await makeProject('Продукт 2', [memberU, colleague]);
    secretProject = await makeProject('Секретный проект', []);
    obsProject = await makeProject('QA-TEST наблюдатель', [observerU]);
    obsProduct = await makeProject('Продукт наблюдатель', [observerU]);

    await saveProjectCode(product1, form({ isProductRoot: true }), owner);
    await saveProjectCode(product2, form({ isProductRoot: true }), owner);
    await saveProjectCode(secretProject, form({ parentId: product1 }), owner);
    await saveProjectCode(obsProduct, form({ isProductRoot: true }), owner);

    // Назначаем observerU наблюдателем (auditor) на obsProject и obsProduct.
    await pool.query(
      `INSERT INTO record_assignees (record_id, user_id, role)
       VALUES ($1, $3, 'auditor'), ($2, $3, 'auditor')
       ON CONFLICT DO NOTHING`,
      [obsProject, obsProduct, observerU.userId],
    );

    r1 = await makeRelease('Релиз R1', '1.0', product1);
    r2 = await makeRelease('Релиз R2', '1.1', product1);
    r3 = await makeRelease('Релиз R3', '1.2', product1);
    rObs = await makeRelease('Релиз наблюдателя', '1.0', obsProduct);
  }), SLOW.timeout);

  afterAll(() => run(async () => {
    if (epics.length) {
      await pool.query('DELETE FROM dev_epic_tasks WHERE account_id = 1 AND epic_id = ANY($1::bigint[])', [epics]);
      await pool.query('DELETE FROM dev_epics WHERE account_id = 1 AND id = ANY($1::bigint[])', [epics]);
    }
    const recs = (await pool.query<{ id: string }>(
      'SELECT id FROM records WHERE account_id = 1 AND (project_id = ANY($1::bigint[]) OR id = ANY($1::bigint[]))',
      [projects],
    )).rows.map((r) => Number(r.id));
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
    if (projects.length) {
      await pool.query('DELETE FROM project_access WHERE project_id = ANY($1::bigint[])', [projects]);
      await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [projects]);
    }
    if (users.length) {
      await pool.query('DELETE FROM outbox WHERE event_id IN (SELECT id FROM domain_events WHERE actor_id = ANY($1::bigint[]))', [users]);
      await pool.query('DELETE FROM domain_events WHERE actor_id = ANY($1::bigint[])', [users]);
      await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
    }
  }), SLOW.timeout);

  it('#777: launch, addToRelease и carryOver соблюдают права на задачи, продукт, конфликты релизов и фильтр открытых задач', () => run(async () => {
    // T1: открытая чужая задача (colleague), уже в R1; memberU её видит, но менять не имеет права.
    const tForeign = await makeTask('Чужая в R1', product1, [colleague.userId]);
    await setTaskRelease([tForeign], r1.id, owner);

    // T2: закрытая чужая задача (colleague) — не должна попадать в релиз при addEpicToRelease.
    const tClosed = await makeTask('Закрытая чужая', product1, [colleague.userId], { done: true });

    // T3: открытая задача memberU, свободная.
    const tOwnFree = await makeTask('Своя свободная', product1, [memberU.userId], { authorId: memberU.userId });

    // T4: открытая задача memberU, уже в открытом R1.
    const tOwnInR1 = await makeTask('Своя в R1', product1, [memberU.userId], { authorId: memberU.userId });
    await setTaskRelease([tOwnInR1], r1.id, memberU);

    // T5: открытая задача memberU, но другого продукта (product2).
    const tOtherProduct = await makeTask('Чужой продукт', product2, [memberU.userId], { authorId: memberU.userId });

    // T6: скрытая открытая задача (secretProject), недоступная memberU.
    const tSecret = await makeTask('Секретная задача', secretProject, [owner.userId]);

    // Убеждаемся, что прямое включение чужой T1 в R2 для memberU запрещено (403).
    await expect(setTaskRelease([tForeign], r2.id, memberU, { move: true })).rejects.toMatchObject({ status: 403 });

    // 1. launchDevEpic с чужой задачей T1 → 403, эпик остаётся draft, T1 остаётся только в R1.
    const epicForeign = await createDevEpic({
      releaseId: r2.id,
      title: `Эпик с чужой ${tag}`,
      outcomeDescription: 'Ожидаемый результат',
      recordIds: [tForeign, tClosed],
    }, memberU);
    epics.push(epicForeign.id);

    await expect(launchDevEpic(epicForeign.id, memberU)).rejects.toMatchObject({ status: 403 });
    expect(await activeReleaseIdsOf(tForeign)).toEqual([r1.id]);
    const rawAfterFail = (await pool.query<{ status: string }>('SELECT status FROM dev_epics WHERE id = $1', [epicForeign.id])).rows[0]!;
    expect(rawAfterFail.status).toBe('draft');

    // 2. addEpicToRelease с чужой задачей T1 → 403; с собственной открытой T3 + закрытой T2 → успех, в R2 попадает ТОЛЬКО T3!
    const epicAddForeign = await createDevEpic({
      projectId: product1,
      title: `Эпик add чужая ${tag}`,
      recordIds: [tForeign, tClosed],
    }, memberU);
    epics.push(epicAddForeign.id);
    await expect(addEpicToRelease(epicAddForeign.id, r2.id, memberU)).rejects.toMatchObject({ status: 403 });
    expect(await activeReleaseIdsOf(tForeign)).toEqual([r1.id]);

    const epicAddMixed = await createDevEpic({
      projectId: product1,
      title: `Эпик add открытая+закрытая ${tag}`,
      recordIds: [tOwnFree, tClosed],
    }, memberU);
    epics.push(epicAddMixed.id);
    const added = await addEpicToRelease(epicAddMixed.id, r2.id, memberU);
    expect(added.releaseId).toBe(r2.id);
    expect(await activeReleaseIdsOf(tOwnFree)).toEqual([r2.id]);
    expect(await activeReleaseIdsOf(tClosed)).toEqual([]);

    // 3. launchDevEpic с задачей, уже находящейся в другом открытом релизе R1 → 409, двойных связей не создаётся.
    const epicConflict = await createDevEpic({
      releaseId: r2.id,
      title: `Эпик конфликт R1 ${tag}`,
      outcomeDescription: 'Результат',
      recordIds: [tOwnInR1],
    }, memberU);
    epics.push(epicConflict.id);
    await expect(launchDevEpic(epicConflict.id, memberU)).rejects.toMatchObject({ status: 409 });
    expect(await activeReleaseIdsOf(tOwnInR1)).toEqual([r1.id]);

    // 4. launchDevEpic с задачей другого продукта → 400.
    const epicWrongProd = await createDevEpic({
      releaseId: r2.id,
      title: `Эпик чужой продукт ${tag}`,
      outcomeDescription: 'Результат',
      recordIds: [tOtherProduct],
    }, memberU);
    epics.push(epicWrongProd.id);
    await expect(launchDevEpic(epicWrongProd.id, memberU)).rejects.toMatchObject({ status: 400 });
    expect(await activeReleaseIdsOf(tOtherProduct)).toEqual([]);

    // 5. launchDevEpic со скрытой задачей, ранее привязанной администратором → 404.
    const epicSecret = await createDevEpic({
      releaseId: r2.id,
      title: `Эпик со скрытой ${tag}`,
      outcomeDescription: 'Результат',
      recordIds: [tSecret],
    }, owner);
    epics.push(epicSecret.id);
    await expect(launchDevEpic(epicSecret.id, memberU)).rejects.toMatchObject({ status: 404 });
    expect(await activeReleaseIdsOf(tSecret)).toEqual([]);

    // 6. carryOverEpic с чужой задачей T1 → 403, связь T1 с R1 не снята.
    const epicCarryForeign = await createDevEpic({
      releaseId: r1.id,
      title: `Эпик carry чужая ${tag}`,
      outcomeDescription: 'Результат',
      recordIds: [tForeign],
    }, memberU);
    epics.push(epicCarryForeign.id);
    await expect(carryOverEpic(epicCarryForeign.id, r2.id, memberU)).rejects.toMatchObject({ status: 403 });
    expect(await activeReleaseIdsOf(tForeign)).toEqual([r1.id]);

    // 7. carryOverEpic с задачей из ДРУГОГО открытого релиза (эпик в R2, задача в R1, перенос в R3) → 409.
    const epicCarryThirdRel = await createDevEpic({
      releaseId: r2.id,
      title: `Эпик carry третий релиз ${tag}`,
      outcomeDescription: 'Результат',
      recordIds: [tOwnInR1],
    }, memberU);
    epics.push(epicCarryThirdRel.id);
    await expect(carryOverEpic(epicCarryThirdRel.id, r3.id, memberU)).rejects.toMatchObject({ status: 409 });
    expect(await activeReleaseIdsOf(tOwnInR1)).toEqual([r1.id]);

    // 8. Легитимный carryOverEpic: своя задача в R1 + закрытая задача в R1 → переносится в R3 чисто,
    // прежняя связь с R1 закрывается, releaseTransferCount увеличивается ровно на 1.
    await setTaskRelease([tClosed], r1.id, owner);
    const epicCarryOk = await createDevEpic({
      releaseId: r1.id,
      title: `Эпик carry ОК ${tag}`,
      outcomeDescription: 'Результат',
      recordIds: [tOwnInR1, tClosed],
    }, memberU);
    epics.push(epicCarryOk.id);

    const carried = await carryOverEpic(epicCarryOk.id, r3.id, memberU);
    expect(carried.movedTaskIds).toEqual([tOwnInR1]);
    expect(carried.keptClosedTaskIds).toEqual([tClosed]);
    expect(await activeReleaseIdsOf(tOwnInR1)).toEqual([r3.id]);
    expect(await activeReleaseIdsOf(tClosed)).toEqual([r1.id]);
    const recAfter = await getRecord(tOwnInR1, owner);
    expect(recAfter?.data?.releaseTransferCount).toBe(1);
  }), SLOW.timeout);

  it('#778: наблюдатель (auditor) проекта или продукта получает 403 при любых изменениях эпиков', () => run(async () => {
    const visTask = await makeTask('Видимая задача QA-TEST', obsProject, [observerU.userId]);
    const existingEpic = await createDevEpic({
      projectId: obsProject,
      title: `Эпик в QA-TEST ${tag}`,
      outcomeDescription: 'Результат',
      ownerId: observerU.userId,
    }, owner);
    epics.push(existingEpic.id);

    const existingRelEpic = await createDevEpic({
      releaseId: rObs.id,
      title: `Эпик релиза наблюдателя ${tag}`,
      outcomeDescription: 'Результат',
      ownerId: observerU.userId,
    }, owner);
    epics.push(existingRelEpic.id);
    const rObs2 = await makeRelease('Релиз наблюдателя 2', '1.1', obsProduct);

    // Чтение разрешено, но canManage = false.
    const listedProj = await listDevEpics(observerU, { projectId: obsProject });
    expect(listedProj.canManage).toBe(false);
    expect(listedProj.items.some((e) => e.id === existingEpic.id)).toBe(true);

    const listedRel = await listDevEpics(observerU, { releaseId: rObs.id });
    expect(listedRel.canManage).toBe(false);

    // Все изменяющие операции возвращают 403.
    await expect(createDevEpic({ projectId: obsProject, title: 'Новый эпик наблюдателя' }, observerU))
      .rejects.toMatchObject({ status: 403 });
    await expect(createDevEpic({ releaseId: rObs.id, title: 'Новый эпик релиза наблюдателя' }, observerU))
      .rejects.toMatchObject({ status: 403 });
    await expect(updateDevEpic(existingEpic.id, { title: 'Переименовано наблюдателем' }, observerU))
      .rejects.toMatchObject({ status: 403 });
    await expect(linkEpicTasks(existingEpic.id, [visTask], observerU))
      .rejects.toMatchObject({ status: 403 });
    await expect(unlinkEpicTask(existingEpic.id, visTask, observerU))
      .rejects.toMatchObject({ status: 403 });
    await expect(launchDevEpic(existingRelEpic.id, observerU))
      .rejects.toMatchObject({ status: 403 });
    await expect(addEpicToRelease(existingEpic.id, rObs.id, observerU))
      .rejects.toMatchObject({ status: 403 });
    await expect(carryOverEpic(existingRelEpic.id, rObs2.id, observerU))
      .rejects.toMatchObject({ status: 403 });
    // Даже будучи ownerId эпика, наблюдатель проекта не может удалить эпик.
    await expect(deleteDevEpic(existingEpic.id, observerU))
      .rejects.toMatchObject({ status: 403 });
    await expect(deleteDevEpic(existingRelEpic.id, observerU))
      .rejects.toMatchObject({ status: 403 });
  }), SLOW.timeout);
});
