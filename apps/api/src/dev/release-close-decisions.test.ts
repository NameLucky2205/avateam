// Тесты закрытия релиза с решением по каждой задаче (GitLab #427):
// модульные проверки валидации/нормализации + интеграция на реальной PostgreSQL.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import { createRecord, getRecord, setStatus, type Viewer } from '../records.js';
import { BACKLOG_ARCHIVE_KIND } from './backlog.js';
import { createBoard, deleteBoard, moveRecord } from './boards.js';
import {
  normalizeCloseDecisionsSnapshot,
  saveRelease,
  setTaskRelease,
  validateReleaseDecisions,
} from './product-release-actions.js';
import { releasesOfTasks } from './product-releases.js';
import { saveProjectCode } from './project-code.js';
import {
  closeReleaseBoard,
  isReleaseCloseQuestion,
  previewReleaseClose,
  validateDefaultReleaseDecision,
} from './release-close.js';
import { readReleaseCard, startRelease } from './release-passport.js';

const SLOW = { timeout: 60_000 };
const run = <T>(fn: () => Promise<T>): Promise<T> => runWithAccount(1, fn);

describe('GitLab #427: чистые правила решений закрытия релиза', () => {
  it('валидирует дубли и обязательную причину для «Не делаем»', () => {
    expect(() => validateReleaseDecisions([
      { recordId: 10, action: 'backlog' },
      { recordId: 10, action: 'next_release', targetReleaseId: 2 },
    ])).toThrow('два решения');

    expect(() => validateReleaseDecisions([
      { recordId: 11, action: 'drop' },
    ])).toThrow('почему задачу не делаем');

    expect(() => validateReleaseDecisions([
      { recordId: 11, action: 'drop', dropReason: 'invalid' as never },
    ])).toThrow('почему задачу не делаем');

    const map = validateReleaseDecisions([
      { recordId: 1, action: 'next_release', targetReleaseId: 5 },
      { recordId: 2, action: 'backlog' },
      { recordId: 3, action: 'drop', dropReason: 'other', dropNote: '  перенесено в другой продукт  ' },
    ]);
    expect(map.size).toBe(3);
    expect(map.get(3)).toMatchObject({ action: 'drop', dropReason: 'other', dropNote: 'перенесено в другой продукт' });
  });

  it('#660: validateDefaultReleaseDecision валидирует причину отмены и пропускает backlog/next_release', () => {
    expect(validateDefaultReleaseDecision(null)).toBeNull();
    expect(validateDefaultReleaseDecision(undefined)).toBeNull();
    expect(validateDefaultReleaseDecision({ action: 'backlog' })).toEqual({ action: 'backlog' });
    expect(validateDefaultReleaseDecision({ action: 'next_release', targetReleaseId: 9 }))
      .toEqual({ action: 'next_release', targetReleaseId: 9 });
    expect(() => validateDefaultReleaseDecision({ action: 'drop' })).toThrow('почему задачу не делаем');
    expect(validateDefaultReleaseDecision({ action: 'drop', dropReason: 'outdated', dropNote: '  не нужно  ' }))
      .toMatchObject({ action: 'drop', dropReason: 'outdated', dropNote: 'не нужно' });
  });

  it('нормализует снимок close_decisions и отбрасывает битые записи', () => {
    expect(normalizeCloseDecisionsSnapshot(null)).toBeNull();
    expect(normalizeCloseDecisionsSnapshot([])).toBeNull();
    const snap = normalizeCloseDecisionsSnapshot({
      decisions: [
        { recordId: 10, title: 'A', action: 'next_release', targetReleaseId: 2, targetReleaseName: 'v2.0' },
        { recordId: 11, title: 'B', action: 'backlog' },
        { recordId: 12, title: 'C', action: 'drop', dropReason: 'outdated', dropNote: 'устарело' },
        { recordId: -1, title: 'bad', action: 'backlog' },
        { recordId: 13, title: 'bad2', action: 'unknown' },
      ],
      summary: { done: 4, movedToNext: 1, returnedToBacklog: 1, dropped: 1 },
      closedAt: '2026-12-15T12:00:00.000Z',
      closedBy: 1,
    });
    expect(snap).toEqual({
      decisions: [
        { recordId: 10, title: 'A', action: 'next_release', targetReleaseId: 2, targetReleaseName: 'v2.0' },
        { recordId: 11, title: 'B', action: 'backlog' },
        { recordId: 12, title: 'C', action: 'drop', dropReason: 'outdated', dropNote: 'устарело' },
      ],
      summary: { done: 4, movedToNext: 1, returnedToBacklog: 1, dropped: 1 },
      closedAt: '2026-12-15T12:00:00.000Z',
      closedBy: 1,
    });
  });
});

describe('GitLab #427: интеграция закрытия релиза с решениями по задачам', () => {
  const tag = `rel-427-${Date.now()}`;
  const users: number[] = [];
  const projects: number[] = [];
  let owner: Viewer;
  let productAdmin: Viewer;
  let member: Viewer;
  let product: number;
  let visiblePart: number;
  let hiddenPart: number;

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

  async function makeTask(title: string, projectId: number, assigneeIds: number[] = [owner.userId]): Promise<number> {
    return Number((await createRecord({
      objectTypeKey: 'task',
      title: `${title} ${tag}`,
      statusKey: 'in_progress',
      projectId,
      data: { _dev: true },
      assigneeIds,
    }, owner.userId)).id);
  }

  async function makeStartedRelease(name: string, version: string): Promise<{ boardId: number; id: number }> {
    const board = await createBoard({ name: `${name} ${tag}`, kind: 'milestones', projectId: product }, owner.userId, owner);
    const head = await saveRelease(board.id, {
      why: 'Цель релиза',
      audience: 'Команда',
      success: 'Метрика',
      version,
      endsOn: due,
      ownerId: owner.userId,
    }, owner);
    await startRelease(board.id, owner);
    return { boardId: board.id, id: head.id };
  }

  beforeAll(() => run(async () => {
    const boss = (await pool.query<{ id: string }>(
      `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`,
    )).rows[0]!;
    owner = { userId: Number(boss.id), role: 'owner', isStaff: true };
    productAdmin = await makeUser('admin', 'admin');
    member = await makeUser('member', 'member');

    product = await makeProject(`Продукт 427 ${tag}`, [productAdmin, member]);
    visiblePart = await makeProject(`Видимый проект 427 ${tag}`, [productAdmin, member]);
    hiddenPart = await makeProject(`Секретный проект 427 ${tag}`, []);
    await saveProjectCode(product, form({ isProductRoot: true }), owner);
    await saveProjectCode(visiblePart, form({ parentId: product }), owner);
    await saveProjectCode(hiddenPart, form({ parentId: product }), owner);
  }), SLOW.timeout);

  afterAll(() => run(async () => {
    const recs = (await pool.query<{ id: string }>(
      'SELECT id FROM records WHERE account_id = 1 AND (project_id = ANY($1::bigint[]) OR id = ANY($1::bigint[]))',
      [projects],
    )).rows.map((r) => Number(r.id));
    if (recs.length) {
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
    if (users.length) {
      await pool.query('DELETE FROM outbox WHERE event_id IN (SELECT id FROM domain_events WHERE actor_id = ANY($1::bigint[]))', [users]);
      await pool.query('DELETE FROM domain_events WHERE actor_id = ANY($1::bigint[])', [users]);
      await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
    }
  }), SLOW.timeout);

  it('разносит незакрытые задачи по next_release / backlog / drop, сохраняет снимок close_decisions и фильтрует его по RBAC', () => run(async () => {
    const rel1 = await makeStartedRelease('Релиз 1', '1.0');
    const rel2Board = await createBoard({ name: `Релиз 2 ${tag}`, kind: 'milestones', projectId: product }, owner.userId, owner);
    const rel2 = await saveRelease(rel2Board.id, { version: '1.1', endsOn: due }, owner);

    const doneTask = await makeTask('Сделана', visiblePart);
    await setStatus(doneTask, 'done', owner.userId, { role: 'owner' });
    const moveTask = await makeTask('В следующий', visiblePart);
    const backlogTask = await makeTask('В бэклог', visiblePart);
    const dropTask = await makeTask('Отменяем', visiblePart);
    const secretOpenTask = await makeTask('Секретная открытая', hiddenPart);

    await setTaskRelease([doneTask, moveTask, backlogTask, dropTask, secretOpenTask], rel1.id, owner);

    // Предпросмотр: productAdmin видит только открытые задачи видимых проектов (не секретную).
    const adminPreview = await previewReleaseClose(rel1.boardId, productAdmin);
    expect(adminPreview.release?.openVisible).toBe(3);
    expect(adminPreview.release?.openTasks?.map((t) => t.id).sort((a, b) => a - b))
      .toEqual([moveTask, backlogTask, dropTask].sort((a, b) => a - b));
    expect(JSON.stringify(adminPreview)).not.toContain('Секретная');

    // Закрываем с индивидуальными решениями; секретная пойдёт по fallback carryoverReleaseId (rel2.id).
    await closeReleaseBoard(rel1.boardId, productAdmin.userId, {
      carryoverReleaseId: rel2.id,
      decisions: [
        { recordId: moveTask, action: 'next_release', targetReleaseId: rel2.id },
        { recordId: backlogTask, action: 'backlog' },
        { recordId: dropTask, action: 'drop', dropReason: 'outdated', dropNote: 'больше не нужно' },
      ],
    }, productAdmin);

    // 1. Проверяем итоговые релизы и статусы задач.
    const where = await releasesOfTasks(owner, [doneTask, moveTask, backlogTask, dropTask, secretOpenTask]);
    expect(where.get(doneTask)?.id).toBe(rel1.id);
    expect(where.get(moveTask)?.id).toBe(rel2.id);
    expect(where.get(secretOpenTask)?.id).toBe(rel2.id);
    expect(where.get(backlogTask)).toBeUndefined();
    expect(where.get(dropTask)).toBeUndefined();

    const droppedRec = await getRecord(dropTask, owner);
    expect(droppedRec?.statusKey).toBe('cancelled');
    expect(droppedRec?.data?.resolution).toBe('wont_do');

    // В ленте отменённой задачи есть BACKLOG_ARCHIVE_KIND для восстановления.
    const archiveActions = (await pool.query<{ payload: { kind?: string } }>(
      `SELECT payload FROM record_actions WHERE record_id = $1 AND payload->>'kind' = $2`,
      [dropTask, BACKLOG_ARCHIVE_KIND],
    )).rows;
    expect(archiveActions).toHaveLength(1);

    // 2. В dev_releases.close_decisions сохранён полный снимок (включая секретную для owner).
    const ownerCard = (await readReleaseCard(owner, rel1.boardId))!;
    expect(ownerCard.state).toBe('released');
    expect(ownerCard.closeDecisions).toMatchObject({
      summary: { done: 1, movedToNext: 2, returnedToBacklog: 1, dropped: 1 },
    });
    expect(ownerCard.closeDecisions!.decisions.map((d) => [d.recordId, d.action]).sort((a, b) => Number(a[0]) - Number(b[0])))
      .toEqual([
        [moveTask, 'next_release'],
        [backlogTask, 'backlog'],
        [dropTask, 'drop'],
        [secretOpenTask, 'next_release'],
      ].sort((a, b) => Number(a[0]) - Number(b[0])));
    expect(ownerCard.closeDecisions!.decisions.find((d) => d.recordId === dropTask))
      .toMatchObject({ action: 'drop', dropReason: 'outdated', dropNote: 'больше не нужно' });

    // 3. Для productAdmin снимок отфильтрован по RBAC: секретная задача не утекает ни названием, ни счётчиком.
    const adminCard = (await readReleaseCard(productAdmin, rel1.boardId))!;
    expect(adminCard.closeDecisions).toMatchObject({
      summary: { done: 1, movedToNext: 1, returnedToBacklog: 1, dropped: 1 },
    });
    expect(adminCard.closeDecisions!.decisions.map((d) => d.recordId)).not.toContain(secretOpenTask);
    expect(JSON.stringify(adminCard)).not.toContain('Секретная');
  }), SLOW.timeout);

  it('сохраняет полную обратную совместимость, когда decisions не передан, и отклоняет drop без причины или без прав', () => run(async () => {
    const rel = await makeStartedRelease('Релиз legacy', '2.0');
    const t1 = await makeTask('Задача legacy', visiblePart, [owner.userId]);
    await setTaskRelease([t1], rel.id, owner);

    // Без decisions и без carryoverReleaseId — по-прежнему 409 RELEASE_CARRY_REQUIRED.
    const asked = await closeReleaseBoard(rel.boardId, owner.userId, {}, owner).then(() => null, (e: unknown) => e);
    expect(isReleaseCloseQuestion(asked)).toBe(true);
    expect(asked).toMatchObject({ code: 'RELEASE_CARRY_REQUIRED' });

    // drop без dropReason — 400.
    await expect(closeReleaseBoard(rel.boardId, owner.userId, {
      carryoverReleaseId: null,
      decisions: [{ recordId: t1, action: 'drop' }],
    }, owner)).rejects.toMatchObject({ status: 400 });

    // member без прав на правку чужой задачи — 403 при попытке drop (даже если он ответственный за релиз).
    await saveRelease(rel.boardId, { ownerId: member.userId }, owner);
    await expect(closeReleaseBoard(rel.boardId, member.userId, {
      carryoverReleaseId: null,
      decisions: [{ recordId: t1, action: 'drop', dropReason: 'outdated' }],
    }, member)).rejects.toMatchObject({ status: 403 });

    // Без decisions с carryoverReleaseId: null — закрывается и всё равно записывает снимок.
    await closeReleaseBoard(rel.boardId, owner.userId, { carryoverReleaseId: null }, owner);
    const card = (await readReleaseCard(owner, rel.boardId))!;
    expect(card.closeDecisions).toMatchObject({
      summary: { done: 0, movedToNext: 0, returnedToBacklog: 1, dropped: 0 },
    });
    expect(card.closeDecisions!.decisions).toEqual([
      expect.objectContaining({ recordId: t1, action: 'backlog' }),
    ]);
  }), SLOW.timeout);

  it('обычная доска вех закрывается с решениями backlog и drop без carryoverBoardId', () => run(async () => {
    const plainBoard = await createBoard({ name: `Обычный релиз ${tag}`, kind: 'milestones', projectId: visiblePart }, owner.userId, owner);
    const stdBoard = await createBoard({ name: `Бэклог проекта ${tag}`, kind: 'standard', projectId: visiblePart }, owner.userId, owner);
    const tBacklog = await makeTask('С доски в бэклог', visiblePart);
    const tDrop = await makeTask('С доски в архив', visiblePart);
    await moveRecord(tBacklog, plainBoard.columns[0]!.id, owner.userId, 1, undefined, owner);
    await moveRecord(tDrop, plainBoard.columns[0]!.id, owner.userId, 2, undefined, owner);

    const res = await closeReleaseBoard(plainBoard.id, owner.userId, {
      decisions: [
        { recordId: tBacklog, action: 'backlog' },
        { recordId: tDrop, action: 'drop', dropReason: 'duplicate' },
      ],
    }, owner);
    expect(res.carriedCards).toBe(0);
    expect(res.closedAt).toBeTruthy();

    // tDrop отменена с resolution=duplicate, tBacklog переехала на доску бэклога проекта и снята с закрытой доски.
    expect((await getRecord(tDrop, owner))?.statusKey).toBe('cancelled');
    expect((await getRecord(tDrop, owner))?.data?.resolution).toBe('duplicate');
    const locs = (await pool.query<{ board_id: string }>(
      'SELECT board_id FROM record_locations WHERE record_id = $1',
      [tBacklog],
    )).rows.map((r) => Number(r.board_id));
    expect(locs).not.toContain(plainBoard.id);
    expect(locs).toContain(stdBoard.id);
  }), SLOW.timeout);

  it('#776: закрытие релиза и возврат задачи в бэклог успешно переносят is_primary, если прежняя главная доска в архиве', () => run(async () => {
    const workBoard = await createBoard({ name: `Рабочая доска 776 ${tag}`, kind: 'standard', projectId: visiblePart }, owner.userId, owner);
    const archivedBoard = await createBoard({ name: `Доска A 776 ${tag}`, kind: 'standard', projectId: visiblePart }, owner.userId, owner);
    const releaseBoard = await createBoard({ name: `Релиз 776 ${tag}`, kind: 'milestones', projectId: visiblePart }, owner.userId, owner);

    // 1. Задача: главная доска A, дополнительно на доске релиза; затем A архивируем.
    const tOnlyArchived = await makeTask('Задача с архивной primary', visiblePart);
    await moveRecord(tOnlyArchived, archivedBoard.columns[0]!.id, owner.userId, 1, undefined, owner);
    await moveRecord(tOnlyArchived, releaseBoard.columns[0]!.id, owner.userId, 1, undefined, owner);

    // 2. Задача: главная доска A, дополнительно на открытой workBoard (не главная) и на доске релиза.
    const tWithOpenBoard = await makeTask('Задача с архивной primary и открытой доской', visiblePart);
    await moveRecord(tWithOpenBoard, archivedBoard.columns[0]!.id, owner.userId, 2, undefined, owner);
    await moveRecord(tWithOpenBoard, workBoard.columns[0]!.id, owner.userId, 2, undefined, owner);
    await moveRecord(tWithOpenBoard, releaseBoard.columns[0]!.id, owner.userId, 2, undefined, owner);

    await deleteBoard(archivedBoard.id, owner);

    // Убеждаемся, что до закрытия релиза primary остался на архивной доске A.
    const beforeLocs = (await pool.query<{ record_id: string; board_id: string; is_primary: boolean }>(
      `SELECT record_id, board_id, is_primary FROM record_locations WHERE record_id = ANY($1::bigint[])`,
      [[tOnlyArchived, tWithOpenBoard]],
    )).rows;
    expect(beforeLocs.find((l) => Number(l.record_id) === tOnlyArchived && Number(l.board_id) === archivedBoard.id)?.is_primary).toBe(true);
    expect(beforeLocs.find((l) => Number(l.record_id) === tOnlyArchived && Number(l.board_id) === releaseBoard.id)?.is_primary).toBe(false);

    // Закрываем релиз с возвратом обеих задач в бэклог — не должно падать с 23505!
    const res = await closeReleaseBoard(releaseBoard.id, owner.userId, {
      decisions: [
        { recordId: tOnlyArchived, action: 'backlog' },
        { recordId: tWithOpenBoard, action: 'backlog' },
      ],
    }, owner);
    expect(res.closedAt).toBeTruthy();

    const afterLocs = (await pool.query<{ record_id: string; board_id: string; is_primary: boolean }>(
      `SELECT record_id, board_id, is_primary FROM record_locations WHERE record_id = ANY($1::bigint[])`,
      [[tOnlyArchived, tWithOpenBoard]],
    )).rows;

    // tOnlyArchived: снята с релиза, primary снят с архивной A, новое primary на открытой рабочей доске.
    const locs1 = afterLocs.filter((l) => Number(l.record_id) === tOnlyArchived);
    expect(locs1.some((l) => Number(l.board_id) === releaseBoard.id)).toBe(false);
    expect(locs1.find((l) => Number(l.board_id) === archivedBoard.id)?.is_primary).toBe(false);
    const activePrimary1 = locs1.find((l) => l.is_primary);
    expect(activePrimary1).toBeDefined();
    expect(Number(activePrimary1!.board_id)).not.toBe(archivedBoard.id);

    // tWithOpenBoard: снята с релиза, primary снят с архивной A и перенесён на открытую workBoard.
    const locs2 = afterLocs.filter((l) => Number(l.record_id) === tWithOpenBoard);
    expect(locs2.some((l) => Number(l.board_id) === releaseBoard.id)).toBe(false);
    expect(locs2.find((l) => Number(l.board_id) === archivedBoard.id)?.is_primary).toBe(false);
    expect(locs2.find((l) => Number(l.board_id) === workBoard.id)?.is_primary).toBe(true);
  }), SLOW.timeout);

  it('#491: forceLeaveOpen: true не пишет ложный возврат в бэклог и не привязывает оставленную карточку к следующему релизу', () => run(async () => {
    const relA = await makeStartedRelease('Релиз 491-A', '4.1');
    const relB = await makeStartedRelease('Релиз 491-B', '4.2');
    const relNextBoard = await createBoard({ name: `Релиз 491-Next ${tag}`, kind: 'milestones', projectId: product }, owner.userId, owner);
    const relNext = await saveRelease(relNextBoard.id, { version: '4.3', endsOn: due }, owner);

    const cardLeftOnA = await makeTask('Карточка оставлена на A', product);
    const linkedOnA = await makeTask('Связанная задача на A', visiblePart);
    const relABoardCols = (await pool.query<{ id: string }>('SELECT id FROM board_columns WHERE board_id = $1 ORDER BY position LIMIT 1', [relA.boardId])).rows;
    await moveRecord(cardLeftOnA, Number(relABoardCols[0]!.id), owner.userId, 1, undefined, owner);
    await setTaskRelease([linkedOnA], relA.id, owner);

    // 1. carryoverReleaseId: null + forceLeaveOpen: true
    await closeReleaseBoard(relA.boardId, owner.userId, { carryoverReleaseId: null, forceLeaveOpen: true }, owner);

    // Карточка осталась на доске, ложной записи release_close_backlog в ленте НЕТ, и в close_decisions она НЕ попала как backlog.
    const cardActions = (await pool.query<{ payload: { kind?: string } }>(
      `SELECT payload FROM record_actions WHERE record_id = $1 AND payload->>'kind' = 'release_close_backlog'`,
      [cardLeftOnA],
    )).rows;
    expect(cardActions).toHaveLength(0);
    const cardLocs = (await pool.query<{ board_id: string }>('SELECT board_id FROM record_locations WHERE record_id = $1', [cardLeftOnA])).rows;
    expect(cardLocs.map((l) => Number(l.board_id))).toContain(relA.boardId);

    const cardA = (await readReleaseCard(owner, relA.boardId))!;
    expect(cardA.closeDecisions?.summary.returnedToBacklog).toBe(1);
    expect(cardA.closeDecisions?.decisions.map((d) => d.recordId)).toEqual([linkedOnA]);

    // 2. carryoverReleaseId: relNext.id + forceLeaveOpen: true — карточка остаётся на relB и НЕ привязывается к relNext.
    const cardLeftOnB = await makeTask('Карточка оставлена на B', product);
    const relBBoardCols = (await pool.query<{ id: string }>('SELECT id FROM board_columns WHERE board_id = $1 ORDER BY position LIMIT 1', [relB.boardId])).rows;
    await moveRecord(cardLeftOnB, Number(relBBoardCols[0]!.id), owner.userId, 1, undefined, owner);

    await closeReleaseBoard(relB.boardId, owner.userId, { carryoverReleaseId: relNext.id, forceLeaveOpen: true }, owner);
    const nextLinks = (await pool.query<{ record_id: string }>(
      'SELECT record_id FROM dev_release_tasks WHERE release_id = $1 AND record_id = $2 AND removed_at IS NULL',
      [relNext.id, cardLeftOnB],
    )).rows;
    expect(nextLinks).toHaveLength(0);
    const cardB = (await readReleaseCard(owner, relB.boardId))!;
    expect(cardB.closeDecisions?.summary.movedToNext).toBe(0);
  }), SLOW.timeout);

  it('#491: targetBoardId в decisions шага 2 переносит связанную задачу в целевой релиз и валидирует доступ/продукт/тип доски', () => run(async () => {
    const relSrc = await makeStartedRelease('Релиз 491-Src', '5.0');
    const relDstBoard = await createBoard({ name: `Релиз 491-Dst ${tag}`, kind: 'milestones', projectId: product }, owner.userId, owner);
    const relDst = await saveRelease(relDstBoard.id, { version: '5.1', endsOn: due }, owner);

    // Чужой продукт и его релиз + обычная доска + скрытая доска для проверки безопасности targetBoardId.
    const otherProduct = await makeProject(`Чужой продукт 491 ${tag}`, [productAdmin]);
    await saveProjectCode(otherProduct, form({ isProductRoot: true }), owner);
    const otherProdRelBoard = await createBoard({ name: `Чужой релиз 491 ${tag}`, kind: 'milestones', projectId: otherProduct }, owner.userId, owner);
    await saveRelease(otherProdRelBoard.id, { version: '9.0', endsOn: due }, owner);
    const hiddenBoard = await createBoard({ name: `Секретная доска 491 ${tag}`, kind: 'standard', projectId: hiddenPart }, owner.userId, owner);
    const plainStdBoard = await createBoard({ name: `Обычная доска 491 ${tag}`, kind: 'standard', projectId: visiblePart }, owner.userId, owner);

    const linkedTask = await makeTask('Связанная по targetBoardId', visiblePart);
    await setTaskRelease([linkedTask], relSrc.id, owner);

    // Чужой продукт → 400.
    await expect(closeReleaseBoard(relSrc.boardId, owner.userId, {
      decisions: [{ recordId: linkedTask, action: 'next_release', targetBoardId: otherProdRelBoard.id }],
    }, owner)).rejects.toMatchObject({ status: 400 });

    // Недоступная доска для productAdmin → 404.
    await expect(closeReleaseBoard(relSrc.boardId, productAdmin.userId, {
      decisions: [{ recordId: linkedTask, action: 'next_release', targetBoardId: hiddenBoard.id }],
    }, productAdmin)).rejects.toMatchObject({ status: 404 });

    // Не-релизная доска для связанной задачи шага 2 → 400 (не пишет ложный next_release).
    await expect(closeReleaseBoard(relSrc.boardId, owner.userId, {
      decisions: [{ recordId: linkedTask, action: 'next_release', targetBoardId: plainStdBoard.id }],
    }, owner)).rejects.toMatchObject({ status: 400 });

    // Валидный targetBoardId другого открытого релиза того же продукта (без carryoverReleaseId) → переносит!
    await closeReleaseBoard(relSrc.boardId, owner.userId, {
      decisions: [{ recordId: linkedTask, action: 'next_release', targetBoardId: relDst.boardId }],
    }, owner);

    const where = await releasesOfTasks(owner, [linkedTask]);
    expect(where.get(linkedTask)?.id).toBe(relDst.id);
    const closedCard = (await readReleaseCard(owner, relSrc.boardId))!;
    expect(closedCard.closeDecisions?.decisions).toEqual([
      expect.objectContaining({
        recordId: linkedTask,
        action: 'next_release',
        targetReleaseId: relDst.id,
        targetBoardId: relDst.boardId,
      }),
    ]);
  }), SLOW.timeout);

  it('#660: defaultDecision применяется ко всем открытым задачам сверх decisions, соблюдая RBAC (скрытые не отменяются, чужие возвращают 403)', () => run(async () => {
    // 1. Релиз продукта: defaultDecision='backlog' возвращает в бэклог задачи, не перечисленные в decisions.
    const rel1 = await makeStartedRelease('Релиз 660-Backlog', '6.0');
    const rel2Board = await createBoard({ name: `Релиз 660-Next ${tag}`, kind: 'milestones', projectId: product }, owner.userId, owner);
    const rel2 = await saveRelease(rel2Board.id, { version: '6.1', endsOn: due }, owner);
    const tInDecisions = await makeTask('В decisions', visiblePart);
    const tOverflow = await makeTask('За пределом 200', visiblePart);
    await setTaskRelease([tInDecisions, tOverflow], rel1.id, owner);

    await closeReleaseBoard(rel1.boardId, owner.userId, {
      carryoverReleaseId: null,
      decisions: [{ recordId: tInDecisions, action: 'next_release', targetReleaseId: rel2.id }],
      defaultDecision: { action: 'backlog' },
    }, owner);
    const where1 = await releasesOfTasks(owner, [tInDecisions, tOverflow]);
    expect(where1.get(tInDecisions)?.id).toBe(rel2.id);
    expect(where1.get(tOverflow)).toBeUndefined();

    // 2. Обычная доска вех: 2 карточки, в decisions передана только 1, defaultDecision='backlog' — закрывается без 409.
    const plain = await createBoard({ name: `Вехи 660 ${tag}`, kind: 'milestones', projectId: visiblePart }, owner.userId, owner);
    const c1 = await makeTask('Карточка 1 660', visiblePart);
    const c2 = await makeTask('Карточка 2 660', visiblePart);
    await moveRecord(c1, plain.columns[0]!.id, owner.userId, 1, undefined, owner);
    await moveRecord(c2, plain.columns[0]!.id, owner.userId, 2, undefined, owner);

    const plainRes = await closeReleaseBoard(plain.id, owner.userId, {
      decisions: [{ recordId: c1, action: 'backlog' }],
      defaultDecision: { action: 'backlog' },
    }, owner);
    expect(plainRes.closedAt).toBeTruthy();
    const remainOnPlain = (await pool.query<{ record_id: string }>(
      'SELECT record_id FROM record_locations WHERE board_id = $1',
      [plain.id],
    )).rows;
    expect(remainOnPlain).toHaveLength(0);

    // 3. Безопасность defaultDecision='drop':
    //    - скрытая задача из hiddenPart НЕ отменяется при массовой отмене от productAdmin;
    //    - member без права правки чужой видимой задачи получает 403.
    const relSec = await makeStartedRelease('Релиз 660-RBAC', '6.2');
    const visTask = await makeTask('Видимая 660', visiblePart, [owner.userId]);
    const secretTask = await makeTask('Секретная 660', hiddenPart, [owner.userId]);
    await setTaskRelease([visTask, secretTask], relSec.id, owner);

    // member — ответственный за релиз, но без прав менять чужую visTask → 403!
    await saveRelease(relSec.boardId, { ownerId: member.userId }, owner);
    await expect(closeReleaseBoard(relSec.boardId, member.userId, {
      carryoverReleaseId: rel2.id,
      defaultDecision: { action: 'drop', dropReason: 'outdated' },
    }, member)).rejects.toMatchObject({ status: 403 });

    // productAdmin имеет право менять visTask, но НЕ видит secretTask:
    // visTask отменяется, secretTask НЕ отменяется и тихо переносится в rel2 по carryoverReleaseId.
    await closeReleaseBoard(relSec.boardId, productAdmin.userId, {
      carryoverReleaseId: rel2.id,
      defaultDecision: { action: 'drop', dropReason: 'outdated' },
    }, productAdmin);

    expect((await getRecord(visTask, owner))?.statusKey).toBe('cancelled');
    const secretAfter = await getRecord(secretTask, owner);
    expect(secretAfter?.statusKey).not.toBe('cancelled');
    expect((await releasesOfTasks(owner, [secretTask])).get(secretTask)?.id).toBe(rel2.id);
  }), SLOW.timeout);
});
