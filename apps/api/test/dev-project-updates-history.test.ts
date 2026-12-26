// Интеграционные тесты апдейтов статуса проекта («в графике / под риском / отстаёт»),
// автоматической проектной истории, снимков плана «план тогда / план сейчас» и RLS
// на реальной PostgreSQL с ролью avateam_app (GitLab #160, #345).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bypassQuery, pool, runWithAccount } from '../src/db.js';
import { createBoard, updateBoard } from '../src/dev/boards.js';
import {
  createProjectSnapshot,
  createProjectUpdate,
  getProjectSnapshotDiff,
  getProjectsHealthSummary,
  isUpdateOverdue,
  listProjectHistory,
  listProjectSnapshots,
  listProjectUpdates,
} from '../src/dev/project-updates.js';
import {
  addAssignee,
  createRecord,
  removeAssignee,
  setStatus,
  updateRecord,
  type Viewer,
} from '../src/records.js';

const SLOW = { timeout: 60_000 };

describe('Project updates, history & plan snapshots integration (#160, #345)', () => {
  const tag = `proj-upd-${Date.now()}`;
  const createdRecordIds: number[] = [];
  const createdBoardIds: number[] = [];
  const createdUserIds: number[] = [];
  let foreignAccountId: number | null = null;
  let foreignProjectId: number | null = null;

  let ownerViewer: Viewer;
  let leadA: number;
  let leadB: number;
  let outsiderViewer: Viewer;
  let auditorId: number;
  let auditorViewer: Viewer;

  let projectId: number;
  let privateProjectId: number;
  let milestoneBoardId: number;
  let taskOpenId: number;
  let taskDoneId: number;
  let taskOverdueId: number;

  beforeAll(async () => {
    await runWithAccount(1, async () => {
      const ownerRow = (await pool.query<{ id: number }>(
        `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`,
      )).rows[0];
      if (!ownerRow) throw new Error('В тестовой БД не найден активный owner');
      ownerViewer = { userId: Number(ownerRow.id), role: 'owner', isStaff: true };

      const mkUser = async (suffix: string, name: string): Promise<number> => {
        const res = await pool.query<{ id: number }>(
          `INSERT INTO users (account_id, login, name, role, status, kind, type)
           VALUES (1, $1, $2, 'member', 'active', 'staff', 'user')
           RETURNING id`,
          [`${tag}-${suffix}`, name],
        );
        const id = Number(res.rows[0]!.id);
        createdUserIds.push(id);
        return id;
      };

      leadA = await mkUser('lead-a', 'Алексей Ведущий');
      leadB = await mkUser('lead-b', 'Мария НовыйЛид');
      const outsiderId = await mkUser('outsider', 'Посторонний Сотрудник');
      outsiderViewer = { userId: outsiderId, role: 'member', isStaff: true };
      auditorId = await mkUser('auditor', 'Наблюдатель Проекта');
      auditorViewer = { userId: auditorId, role: 'member', isStaff: true };

      const project = await createRecord(
        {
          objectTypeKey: 'project',
          title: `Проект ${tag}`,
          startAt: '2026-12-01T09:00:00.000Z',
          dueAt: '2026-12-20T18:00:00.000Z',
          projectVisibility: { mode: 'all', userIds: [] },
          data: {},
        },
        leadA,
      );
      projectId = Number(project.id);
      createdRecordIds.push(projectId);

      // Назначаем наблюдателя на проект для проверки запрета мутаций (403).
      await addAssignee(projectId, auditorId, 'auditor', ownerViewer.userId);

      const privateProj = await createRecord(
        {
          objectTypeKey: 'project',
          title: `Закрытый проект ${tag}`,
          dueAt: '2026-12-31T18:00:00.000Z',
          projectVisibility: { mode: 'private', userIds: [] },
          data: {},
        },
        leadA,
      );
      privateProjectId = Number(privateProj.id);
      createdRecordIds.push(privateProjectId);

      const board = await createBoard(
        {
          name: `Веха Альфа ${tag}`,
          projectId,
          kind: 'milestones',
          startsOn: '2026-12-01',
          endsOn: '2026-12-15',
        },
        ownerViewer.userId,
        ownerViewer,
      );
      milestoneBoardId = Number(board.id);
      createdBoardIds.push(milestoneBoardId);

      const mkTask = async (title: string, dueAt: string | null): Promise<number> => {
        const rec = await createRecord(
          {
            objectTypeKey: 'task',
            title,
            statusKey: 'new',
            projectId,
            dueAt,
            data: { _dev: true },
            assigneeIds: [leadA],
          },
          ownerViewer.userId,
        );
        const id = Number(rec.id);
        createdRecordIds.push(id);
        return id;
      };

      taskOpenId = await mkTask(`Открытая задача ${tag}`, '2027-02-10T12:00:00.000Z');
      taskDoneId = await mkTask(`Закрытая задача ${tag}`, '2027-01-10T12:00:00.000Z');
      await setStatus(taskDoneId, 'done', ownerViewer.userId);
      taskOverdueId = await mkTask(`Просроченная задача ${tag}`, '2025-05-01T12:00:00.000Z');
    });
  }, SLOW.timeout);

  afterAll(async () => {
    await runWithAccount(1, async () => {
      if (createdRecordIds.length > 0) {
        await pool.query('DELETE FROM dev_project_updates WHERE account_id = 1 AND project_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM dev_project_history WHERE account_id = 1 AND project_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM dev_project_snapshots WHERE account_id = 1 AND project_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_locations WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_assignees WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM project_access_users WHERE project_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM project_access WHERE project_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM records WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdRecordIds]);
      }
      if (createdBoardIds.length > 0) {
        await pool.query('DELETE FROM boards WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdBoardIds]);
      }
      if (createdUserIds.length > 0) {
        await pool.query('DELETE FROM outbox WHERE event_id IN (SELECT id FROM domain_events WHERE account_id = 1 AND actor_id = ANY($1::bigint[]))', [createdUserIds]);
        await pool.query('DELETE FROM domain_events WHERE account_id = 1 AND actor_id = ANY($1::bigint[])', [createdUserIds]);
        await pool.query('DELETE FROM notifications WHERE account_id = 1 AND user_id = ANY($1::bigint[])', [createdUserIds]);
        await pool.query('DELETE FROM users WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdUserIds]);
      }
    });

    if (foreignAccountId != null) {
      await bypassQuery('DELETE FROM records WHERE account_id = $1', [foreignAccountId]);
      await bypassQuery('DELETE FROM object_types WHERE account_id = $1', [foreignAccountId]);
      await bypassQuery('DELETE FROM accounts WHERE id = $1', [foreignAccountId]);
    }
  }, SLOW.timeout);

  it('считает updateOverdue до первого апдейта, захватывает метрики и базовый снимок при публикации (#160)', async () => {
    await runWithAccount(1, async () => {
      const before = await listProjectUpdates(projectId, ownerViewer);
      expect(before.latestHealth).toBeNull();
      expect(before.updateOverdue).toBe(true);
      expect(before.items).toHaveLength(0);

      // Наблюдатель на проекте не вправе публиковать апдейты или снимки.
      await expect(
        createProjectUpdate(projectId, { health: 'on_track', summary: 'Попытка наблюдателя' }, auditorViewer),
      ).rejects.toMatchObject({ status: 403 });

      const first = await createProjectUpdate(
        projectId,
        { health: 'on_track', summary: 'Идём по плану, архитектура согласована' },
        ownerViewer,
      );
      expect(first.update.health).toBe('on_track');
      expect(first.update.metrics).toMatchObject({
        totalTasks: 3,
        openTasks: 2,
        doneTasks: 1,
        overdueTasks: 1,
        milestonesTotal: 1,
        milestonesClosed: 0,
      });
      // Первый апдейт автоматически создаёт базовый снимок плана.
      expect(first.snapshot).not.toBeNull();
      expect(first.snapshot?.label).toBe('Базовый план');
      expect(first.snapshot?.taskCount).toBe(3);
      expect(first.snapshot?.doneCount).toBe(1);

      const afterFirst = await listProjectUpdates(projectId, ownerViewer);
      expect(afterFirst.latestHealth).toBe('on_track');
      expect(afterFirst.updateOverdue).toBe(false);
      expect(afterFirst.items).toHaveLength(1);

      // Второй апдейт без флага createSnapshot новый снимок не дублирует.
      const second = await createProjectUpdate(
        projectId,
        { health: 'at_risk', summary: 'Задержка внешнего API на 4 дня' },
        ownerViewer,
      );
      expect(second.update.health).toBe('at_risk');
      expect(second.snapshot).toBeNull();

      // Проверяем расчёт просрочки ритма (>7 дней): сдвигаем дату апдейтов на 8 дней назад.
      await pool.query(
        `UPDATE dev_project_updates SET created_at = now() - interval '8 days' WHERE account_id = 1 AND project_id = $1`,
        [projectId],
      );
      const stale = await listProjectUpdates(projectId, ownerViewer);
      expect(stale.updateOverdue).toBe(true);

      // Публикуем свежий апдейт off_track — просрочка снимается.
      await createProjectUpdate(
        projectId,
        { health: 'off_track', summary: 'Сдвигаем релиз из-за смежника' },
        ownerViewer,
      );
      const fresh = await listProjectUpdates(projectId, ownerViewer);
      expect(fresh.latestHealth).toBe('off_track');
      expect(fresh.updateOverdue).toBe(false);
      expect(fresh.items).toHaveLength(3);

      expect(isUpdateOverdue(null)).toBe(true);
    });
  }, SLOW.timeout);

  it('автоматически пишет due_shift, start_shift, owner_change, milestone_shift и scope_change в dev_project_history (#345)', async () => {
    await runWithAccount(1, async () => {
      // 1. Перенос дедлайна и даты старта проекта + смена постановщика (владельца).
      await updateRecord(
        projectId,
        {
          startAt: '2026-12-03T09:00:00.000Z',
          dueAt: '2027-01-03T18:00:00.000Z',
          authorId: leadB,
        },
        ownerViewer.userId,
      );

      // 2. Назначение и снятие ответственного через record_assignees на проекте.
      await addAssignee(projectId, leadA, 'assignee', ownerViewer.userId);
      const owners = () => listProjectHistory(projectId, ownerViewer, { kind: 'owner_change' });
      const firstOwner = await owners();
      expect(firstOwner.items[0]?.payload).toMatchObject({ beforeId: leadB, afterId: leadA, field: 'assignee' });
      await addAssignee(projectId, leadB, 'assignee', ownerViewer.userId);
      await removeAssignee(projectId, leadB, undefined, ownerViewer.userId);
      expect((await owners()).items).toEqual(firstOwner.items);
      await removeAssignee(projectId, leadA, 'assignee', ownerViewer.userId);
      expect((await owners()).items[0]?.payload).toMatchObject({ beforeId: leadA, afterId: leadB, field: 'assignee' });

      // 3. Сдвиг срока вехи через updateBoard.
      await updateBoard(
        milestoneBoardId,
        { endsOn: '2026-12-25' },
        ownerViewer,
      );

      // 4. Вынос задачи из проекта (scope_change removed) и добавление новой (scope_change added).
      await updateRecord(taskOverdueId, { projectId: null }, ownerViewer.userId);
      const addedTask = await createRecord(
        {
          objectTypeKey: 'task',
          title: `Новая задача скоупа ${tag}`,
          statusKey: 'new',
          projectId,
          data: { _dev: true },
          assigneeIds: [leadB],
        },
        ownerViewer.userId,
      );
      createdRecordIds.push(Number(addedTask.id));

      const history = await listProjectHistory(projectId, ownerViewer);
      const kinds = history.items.map((i) => i.kind);
      expect(kinds).toContain('due_shift');
      expect(kinds).toContain('start_shift');
      expect(kinds).toContain('owner_change');
      expect(kinds).toContain('milestone_shift');
      expect(kinds).toContain('scope_change');
      expect(kinds).toContain('update');
      expect(kinds).toContain('snapshot');

      const dueShift = history.items.find((i) => i.kind === 'due_shift')!;
      expect(dueShift.summary).toContain('+14 дн.');

      const milestoneShift = history.items.find((i) => i.kind === 'milestone_shift')!;
      expect(milestoneShift.payload).toMatchObject({
        boardId: milestoneBoardId,
        beforeEndsOn: '2026-12-15',
        afterEndsOn: '2026-12-25',
      });
      expect(milestoneShift.summary).toContain('+10 дн.');

      // Фильтрация ленты по типу события.
      const onlyMilestones = await listProjectHistory(projectId, ownerViewer, { kind: 'milestone_shift' });
      expect(onlyMilestones.items.length).toBeGreaterThanOrEqual(1);
      expect(onlyMilestones.items.every((i) => i.kind === 'milestone_shift')).toBe(true);

      // Сводка здоровья отражает последний светофор и число сдвигов сроков/вех.
      const summary = await getProjectsHealthSummary(ownerViewer);
      const row = summary.items.find((i) => i.projectId === projectId);
      expect(row).toBeDefined();
      expect(row?.health).toBe('off_track');
      expect(row?.updateOverdue).toBe(false);
      expect(row?.dueShiftsCount).toBeGreaterThanOrEqual(2);

      // Закрытый проект не попадает в сводку постороннему сотруднику и закрыт на чтение (404).
      const outsiderSummary = await getProjectsHealthSummary(outsiderViewer);
      expect(outsiderSummary.items.some((i) => i.projectId === privateProjectId)).toBe(false);
      await expect(listProjectUpdates(privateProjectId, outsiderViewer)).rejects.toMatchObject({ status: 404 });
      await expect(listProjectHistory(privateProjectId, outsiderViewer)).rejects.toMatchObject({ status: 404 });
    });
  }, SLOW.timeout);

  it('сравнивает снимок плана с живым «планом сейчас» и со вторым снимком (#345)', async () => {
    await runWithAccount(1, async () => {
      const snapsBefore = await listProjectSnapshots(projectId, ownerViewer);
      expect(snapsBefore.items.length).toBeGreaterThanOrEqual(1);
      const baseline = snapsBefore.items[snapsBefore.items.length - 1]!;

      // Сравнение базового снимка («тогда») с живым состоянием («план сейчас»).
      const liveDiff = await getProjectSnapshotDiff(
        projectId,
        { fromId: baseline.id, toId: 'now' },
        ownerViewer,
      );
      expect(liveDiff.from.id).toBe(baseline.id);
      expect(liveDiff.to.isLive).toBe(true);
      // Дедлайн проекта сдвинулся с 2026-12-20 на 2027-01-03 (+14 дней).
      expect(liveDiff.diff.deadline.changed).toBe(true);
      expect(liveDiff.diff.deadline.deltaDays).toBe(14);
      // Ответственный сменился с leadA на leadB.
      expect(liveDiff.diff.owner.changed).toBe(true);
      expect(liveDiff.diff.owner.ownerBefore.id).toBe(leadA);
      expect(liveDiff.diff.owner.ownerAfter.id).toBe(leadB);
      // Веха Альфа сдвинулась с 2026-12-15 на 2026-12-25 (+10 дней).
      expect(liveDiff.diff.milestones.shifted).toHaveLength(1);
      expect(liveDiff.diff.milestones.shifted[0]).toMatchObject({
        boardId: milestoneBoardId,
        endsOnBefore: '2026-12-15',
        endsOnAfter: '2026-12-25',
        deltaDays: 10,
      });
      // Одна задача убрана (taskOverdueId), одна добавлена.
      expect(liveDiff.diff.scope.removedTasks.map((t) => t.id)).toContain(taskOverdueId);
      expect(liveDiff.diff.scope.addedTasks).toHaveLength(1);

      // Закрываем ещё одну задачу и сохраняем Снимок Б.
      await setStatus(taskOpenId, 'done', ownerViewer.userId);
      const snapB = await createProjectSnapshot(projectId, { label: 'После перепланирования' }, ownerViewer);

      const twoSnapsDiff = await getProjectSnapshotDiff(
        projectId,
        { fromId: baseline.id, toId: snapB.id },
        ownerViewer,
      );
      expect(twoSnapsDiff.to.isLive).toBe(false);
      expect(twoSnapsDiff.to.id).toBe(snapB.id);
      expect(twoSnapsDiff.diff.deadline.deltaDays).toBe(14);
      expect(twoSnapsDiff.diff.scope.doneBefore).toBe(1);
      expect(twoSnapsDiff.diff.scope.doneAfter).toBe(2);
      expect(twoSnapsDiff.diff.scope.doneDelta).toBe(1);
    });
  }, SLOW.timeout);

  it('не раскрывает через ленту и старый снимок задачу, перенесённую в закрытый проект', async () => {
    await runWithAccount(1, async () => {
      const baseline = (await listProjectSnapshots(projectId, outsiderViewer)).items.at(-1)!;
      await pool.query('UPDATE records SET project_id = $1 WHERE id = $2', [privateProjectId, taskOverdueId]);
      const history = await listProjectHistory(projectId, outsiderViewer, { kind: 'scope_change' });
      expect(history.items.some((item) => item.payload.recordId === taskOverdueId)).toBe(false);
      const comparison = await getProjectSnapshotDiff(projectId, { fromId: baseline.id }, outsiderViewer);
      expect(comparison.diff.scope.removedTasks.map((task) => task.id)).not.toContain(taskOverdueId);
    });
  }, SLOW.timeout);

  it('соблюдает строгую RLS-изоляцию всех трёх таблиц между аккаунтами (#160, #345)', async () => {
    const accRes = await bypassQuery<{ id: number }>(
      'INSERT INTO accounts (name) VALUES ($1) RETURNING id',
      [`${tag}-foreign-acc`],
    );
    foreignAccountId = Number(accRes.rows[0]!.id);

    const otRes = await bypassQuery<{ id: number }>(
      `INSERT INTO object_types (account_id, key, name, base) VALUES ($1, 'project', 'Проект', 'project') RETURNING id`,
      [foreignAccountId],
    );
    const foreignOtId = Number(otRes.rows[0]!.id);

    const recRes = await bypassQuery<{ id: number }>(
      `INSERT INTO records (account_id, object_type_id, title) VALUES ($1, $2, $3) RETURNING id`,
      [foreignAccountId, foreignOtId, `Чужой проект ${tag}`],
    );
    foreignProjectId = Number(recRes.rows[0]!.id);

    await bypassQuery(
      `INSERT INTO dev_project_updates (account_id, project_id, health, summary)
       VALUES ($1, $2, 'on_track', 'Секретный апдейт аккаунта B')`,
      [foreignAccountId, foreignProjectId],
    );
    await bypassQuery(
      `INSERT INTO dev_project_history (account_id, project_id, kind, payload)
       VALUES ($1, $2, 'due_shift', '{"before":"2026-12-01","after":"2026-12-10"}'::jsonb)`,
      [foreignAccountId, foreignProjectId],
    );
    await bypassQuery(
      `INSERT INTO dev_project_snapshots (account_id, project_id, label)
       VALUES ($1, $2, 'Секретный снимок B')`,
      [foreignAccountId, foreignProjectId],
    );

    // Из контекста аккаунта 1 строки аккаунта B полностью скрыты политикой RLS.
    await runWithAccount(1, async () => {
      const u = await pool.query('SELECT id FROM dev_project_updates WHERE project_id = $1', [foreignProjectId]);
      const h = await pool.query('SELECT id FROM dev_project_history WHERE project_id = $1', [foreignProjectId]);
      const s = await pool.query('SELECT id FROM dev_project_snapshots WHERE project_id = $1', [foreignProjectId]);
      expect(u.rowCount).toBe(0);
      expect(h.rowCount).toBe(0);
      expect(s.rowCount).toBe(0);
    });

    // Из контекста аккаунта B видны только его собственные строки, а строки аккаунта 1 скрыты.
    await runWithAccount(foreignAccountId, async () => {
      const ownU = await pool.query('SELECT id FROM dev_project_updates WHERE project_id = $1', [foreignProjectId]);
      const ownH = await pool.query('SELECT id FROM dev_project_history WHERE project_id = $1', [foreignProjectId]);
      const ownS = await pool.query('SELECT id FROM dev_project_snapshots WHERE project_id = $1', [foreignProjectId]);
      expect(ownU.rowCount).toBe(1);
      expect(ownH.rowCount).toBe(1);
      expect(ownS.rowCount).toBe(1);

      const leakU = await pool.query('SELECT id FROM dev_project_updates WHERE project_id = $1', [projectId]);
      const leakH = await pool.query('SELECT id FROM dev_project_history WHERE project_id = $1', [projectId]);
      const leakS = await pool.query('SELECT id FROM dev_project_snapshots WHERE project_id = $1', [projectId]);
      expect(leakU.rowCount).toBe(0);
      expect(leakH.rowCount).toBe(0);
      expect(leakS.rowCount).toBe(0);
    });
  }, SLOW.timeout);
});
