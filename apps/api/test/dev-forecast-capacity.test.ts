// Модульные и интеграционные (PostgreSQL + RLS + RBAC + MCP) тесты прогноза
// загрузки Монте-Карло R5 и недельной ёмкости (GitLab #343, #344).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bypassQuery, pool, runWithAccount } from '../src/db.js';
import { createBoard, moveRecord } from '../src/dev/boards.js';
import {
  canManageAllCapacities,
  computeEffectiveCapacity,
  computeLoadPct,
  computeObservedHistoryWeeks,
  computeWhatIfLoad,
  getReleaseForecast,
  getWorkloadForecast,
  listUserCapacities,
  projectWorkDaysToDate,
  reassignWorkloadTask,
  runMonteCarloForecast,
  simulateWhatIf,
  upsertUserCapacity,
} from '../src/dev/forecast-mc.js';
import { findTool } from '../src/mcp/tools.js';
import { runWithPermissionRole } from '../src/permission-context.js';
import { addAssignee, createRecord, setStatus, type Viewer } from '../src/records.js';

const SLOW = { timeout: 60_000 };

describe('GitLab #343 & #344: чистая математика ёмкости, отпусков и Монте-Карло', () => {
  const refNow = new Date('2026-12-09T10:00:00.000Z'); // Среда

  it('учитывает дежурства и рабочие дни отпуска при расчёте эффективной недельной ёмкости', () => {
    const base = computeEffectiveCapacity({ mode: 'tasks', weeklyHours: 40, weeklyTasks: 8 }, refNow);
    expect(base.effectiveWeeklyHours).toBe(40);
    expect(base.effectiveWeeklyTasks).toBe(8);
    expect(base.onVacation).toBe(false);
    expect(base.vacationFactor).toBe(1);

    // 10 ч дежурств из 40 ч → остаётся 30 ч (75%), задачи масштабируются 8 * 0.75 = 6
    const withDuty = computeEffectiveCapacity(
      { mode: 'tasks', weeklyHours: 40, weeklyTasks: 8, dutyHoursPerWeek: 10 },
      refNow,
    );
    expect(withDuty.effectiveWeeklyHours).toBe(30);
    expect(withDuty.effectiveWeeklyTasks).toBe(6);

    // Частичный отпуск Пн–Вт (2 из 5 рабочих дней недели) + дежурство 10 ч → 6 * 0.6 = 3.6
    const partialVac = computeEffectiveCapacity(
      {
        mode: 'tasks',
        weeklyHours: 40,
        weeklyTasks: 8,
        dutyHoursPerWeek: 10,
        vacationFrom: '2026-12-07',
        vacationTo: '2026-12-08',
      },
      refNow,
    );
    expect(partialVac.vacationDaysInWeek).toBe(2);
    expect(partialVac.vacationFactor).toBe(0.6);
    expect(partialVac.effectiveWeeklyHours).toBe(18);
    expect(partialVac.effectiveWeeklyTasks).toBe(3.6);

    // Полная неделя отпуска (Пн–Пт, включая текущий день) → onVacation=true, эффективная ёмкость 0
    const fullVac = computeEffectiveCapacity(
      {
        mode: 'hours',
        weeklyHours: 40,
        weeklyTasks: 8,
        vacationFrom: '2026-12-07',
        vacationTo: '2026-12-11',
      },
      refNow,
    );
    expect(fullVac.onVacation).toBe(true);
    expect(fullVac.vacationFactor).toBe(0);
    expect(fullVac.effectiveWeeklyHours).toBe(0);
    expect(fullVac.effectiveWeeklyTasks).toBe(0);

    const loadOnVac = computeLoadPct(3, 15, 0, fullVac);
    expect(loadOnVac.overloaded).toBe(true);
    expect(loadOnVac.loadPct).toBeGreaterThan(100);
  });

  it('скрывает прогноз при истории меньше 6 недель (< 6 нед.) и строит P50/P85 при >= 6 нед.', () => {
    const buckets = [2, 3, 2, 4, 3, 2, 3, 4, 2, 3, 2, 4];

    const shortHistory = runMonteCarloForecast({
      remainingTasks: 6,
      weeklyBuckets: buckets,
      historyWeeks: 5,
      now: refNow,
      seed: 42,
      targetDate: '2026-12-31',
    });
    expect(shortHistory.hasEnoughHistory).toBe(false);
    expect(shortHistory.p50Date).toBeNull();
    expect(shortHistory.p85Date).toBeNull();
    expect(shortHistory.chanceByTargetPct).toBeNull();
    expect(shortHistory.histogram).toEqual([]);

    const enoughHistory = runMonteCarloForecast({
      remainingTasks: 6,
      weeklyBuckets: buckets,
      historyWeeks: 6,
      now: refNow,
      seed: 42,
      targetDate: '2026-12-31',
    });
    expect(enoughHistory.hasEnoughHistory).toBe(true);
    expect(enoughHistory.p50Date).not.toBeNull();
    expect(enoughHistory.p85Date).not.toBeNull();
    expect(enoughHistory.p50Date! <= enoughHistory.p85Date!).toBe(true);
    expect(enoughHistory.chanceByTargetPct).toBeGreaterThanOrEqual(0);
    expect(enoughHistory.chanceByTargetPct).toBeLessThanOrEqual(100);
    expect(enoughHistory.histogram.length).toBeGreaterThan(0);
    expect(enoughHistory.histogram.at(-1)?.cumulativePct).toBe(100);
  });

  it('считает сценарий на всех 60 задачах, включая оценки за пределами первых 50', () => {
    const capacity = computeEffectiveCapacity({ mode: 'hours', weeklyHours: 40, weeklyTasks: 8 }, refNow);
    // 50 задач по часу, 10 по три часа и 2 новые без оценки по 5 часов.
    const impact = computeWhatIfLoad({ openCount: 60, workloadUnits: 80, capacity }, 2);
    expect(impact.workloadUnits).toBe(90);
    expect(impact.loadPct).toBe(225);
    const tasks = computeWhatIfLoad({ openCount: 60, workloadUnits: 60, capacity: { ...capacity, mode: 'tasks' } }, 2);
    expect(tasks.workloadUnits).toBe(62);
  });

  it('разрешает менять чужую ёмкость только владельцу и администратору среди сотрудников', () => {
    const staff = { userId: 10, isStaff: true };
    expect(canManageAllCapacities({ ...staff, role: 'member' })).toBe(false);
    expect(canManageAllCapacities({ ...staff, role: 'admin' })).toBe(true);
    expect(canManageAllCapacities({ ...staff, role: 'owner' })).toBe(true);
    expect(canManageAllCapacities({ ...staff, role: 'admin', isStaff: false })).toBe(false);
  });

  it('ставит календарный прогноз на паузу на рабочие дни отпуска', () => {
    const startFriday = new Date('2026-12-11T12:00:00.000Z');
    // 5 рабочих дней без отпуска: Пн 14..Пт 18 → 2026-12-18
    const noVac = projectWorkDaysToDate(startFriday, 5, null, null);
    expect(noVac).toBe('2026-12-18');

    // С недельным отпуском Пн 14..Пт 18: сдвиг ровно на неделю → Пт 25 декабря
    const withVac = projectWorkDaysToDate(startFriday, 5, '2026-12-14', '2026-12-18');
    expect(withVac).toBe('2026-12-25');

    // computeObservedHistoryWeeks считает наблюдаемые ISO-недели включительно
    expect(computeObservedHistoryWeeks('2026-11-04T10:00:00.000Z', refNow)).toBe(6);
    expect(computeObservedHistoryWeeks('2026-11-11T10:00:00.000Z', refNow)).toBe(5);
  });
});

describe('GitLab #343 & #344: интеграция с реальной PostgreSQL (12 нед., без статуса, люди/агенты, ёмкость, релиз, MCP)', () => {
  const tag = `fc-343-${Date.now()}`;
  const fixedNow = new Date('2026-12-11T12:00:00.000Z');
  const createdRecordIds: number[] = [];
  const createdBoardIds: number[] = [];
  const createdUserIds: number[] = [];
  let secondAccountId: number | null = null;

  let ownerViewer: Viewer;
  let memberViewer: Viewer;
  let overloadedHumanId: number;
  let freeHumanId: number;
  let newcomerHumanId: number;
  let aiAgentId: number;
  let pubProjectId: number;
  let privProjectId: number;
  let releaseBoardId: number;
  let doneStatusId: number;

  async function makeUser(loginSuffix: string, name: string, kind: 'staff' | 'agent'): Promise<number> {
    const row = (await pool.query<{ id: number }>(
      kind === 'agent'
        ? `INSERT INTO users (account_id, login, name, role, status, kind, agent_host, agent_model)
           VALUES (1, $1, $2, 'member', 'active', 'agent', 'local', 'claude-sonnet')
           RETURNING id`
        : `INSERT INTO users (account_id, login, name, role, status, kind)
           VALUES (1, $1, $2, 'member', 'active', 'staff')
           RETURNING id`,
      [`${tag}-${loginSuffix}`, name],
    )).rows[0]!;
    const id = Number(row.id);
    createdUserIds.push(id);
    return id;
  }

  async function makeTask(opts: {
    title: string;
    projectId: number;
    assigneeIds: number[];
    statusKey?: 'new' | 'in_progress' | 'done';
    closedAtIso?: string;
    estimate?: number;
  }): Promise<number> {
    const rec = await createRecord(
      {
        objectTypeKey: 'task',
        title: opts.title,
        statusKey: opts.statusKey && opts.statusKey !== 'done' ? opts.statusKey : 'new',
        projectId: opts.projectId,
        dueAt: '2026-12-28T10:00:00.000Z',
        data: { _dev: true, ...(opts.estimate != null ? { estimate: opts.estimate } : {}) },
        assigneeIds: opts.assigneeIds,
      },
      ownerViewer.userId,
    );
    const id = Number(rec.id);
    createdRecordIds.push(id);
    if (opts.statusKey === 'done' || opts.closedAtIso) {
      await pool.query(
        `UPDATE records SET status_id = $1, status_since = $2::timestamptz, updated_at = $2::timestamptz WHERE id = $3`,
        [doneStatusId, opts.closedAtIso ?? fixedNow.toISOString(), id],
      );
    }
    return id;
  }

  beforeAll(async () => {
    await runWithAccount(1, async () => {
      const ownerRow = (await pool.query<{ id: number }>(
        `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`,
      )).rows[0];
      if (!ownerRow) throw new Error('В тестовой БД не найден активный owner');
      ownerViewer = { userId: Number(ownerRow.id), role: 'owner', isStaff: true };

      const stRow = (await pool.query<{ id: number }>(
        `SELECT s.id FROM statuses s
           JOIN object_types ot ON ot.status_set_id = s.status_set_id
          WHERE ot.account_id = 1 AND ot.key = 'task' AND s.key = 'done' LIMIT 1`,
      )).rows[0];
      if (!stRow) throw new Error('Не найден статус done для task');
      doneStatusId = Number(stRow.id);

      overloadedHumanId = await makeUser('overloaded', `Иван Перегрузов ${tag}`, 'staff');
      freeHumanId = await makeUser('free', `Анна Свободная ${tag}`, 'staff');
      newcomerHumanId = await makeUser('newcomer', `Павел Новичков ${tag}`, 'staff');
      aiAgentId = await makeUser('bot', `Агент Кодер ${tag}`, 'agent');
      memberViewer = { userId: freeHumanId, role: 'member', isStaff: true };

      const pubProj = await createRecord(
        { objectTypeKey: 'project', title: `Проект Прогноз ${tag}`, data: {}, assigneeIds: [] },
        ownerViewer.userId,
      );
      pubProjectId = Number(pubProj.id);
      createdRecordIds.push(pubProjectId);

      const privProj = await createRecord(
        {
          objectTypeKey: 'project',
          title: `Закрытый проект ${tag}`,
          data: {},
          assigneeIds: [],
          projectVisibility: { mode: 'private', userIds: [] },
        },
        ownerViewer.userId,
      );
      privProjectId = Number(privProj.id);
      createdRecordIds.push(privProjectId);

      const relBoard = await createBoard(
        {
          name: `Релиз R5 ${tag}`,
          kind: 'milestones',
          projectId: pubProjectId,
          startsOn: '2026-12-01',
          endsOn: '2027-01-15',
        },
        ownerViewer.userId,
        ownerViewer,
      );
      releaseBoardId = Number(relBoard.id);
      createdBoardIds.push(releaseBoardId);

      // История за 8 недель (>= 6 нед.) для overloadedHumanId и freeHumanId: по 2 задачи в неделю.
      // Огромный estimate=500 проверяет, что скорость считается строго по числу закрытых задач, а НЕ по оценкам.
      for (let w = 0; w < 8; w += 1) {
        const closedIso = new Date(fixedNow.getTime() - w * 7 * 86_400_000).toISOString();
        await makeTask({
          title: `Закрыта Иван W${w}-1 ${tag}`,
          projectId: pubProjectId,
          assigneeIds: [overloadedHumanId],
          closedAtIso: closedIso,
          estimate: 500,
        });
        await makeTask({
          title: `Закрыта Иван W${w}-2 ${tag}`,
          projectId: pubProjectId,
          assigneeIds: [overloadedHumanId],
          closedAtIso: closedIso,
          estimate: 500,
        });
        await makeTask({
          title: `Закрыта Анна W${w} ${tag}`,
          projectId: pubProjectId,
          assigneeIds: [freeHumanId],
          closedAtIso: closedIso,
        });
      }

      // Новичок: история только за 3 недели (< 6 нед.) → прогноз скрыт.
      for (let w = 0; w < 3; w += 1) {
        const closedIso = new Date(fixedNow.getTime() - w * 7 * 86_400_000).toISOString();
        await makeTask({
          title: `Закрыта Новичок W${w} ${tag}`,
          projectId: pubProjectId,
          assigneeIds: [newcomerHumanId],
          closedAtIso: closedIso,
        });
      }
      await makeTask({
        title: `Открыта Новичок ${tag}`,
        projectId: pubProjectId,
        assigneeIds: [newcomerHumanId],
        statusKey: 'in_progress',
      });

      // ИИ-агент закрыл 24 задачи за 8 недель и держит 3 открытых — не должен искажать людей!
      for (let w = 0; w < 8; w += 1) {
        const closedIso = new Date(fixedNow.getTime() - w * 7 * 86_400_000).toISOString();
        for (let k = 0; k < 3; k += 1) {
          await makeTask({
            title: `Агент закрыл W${w}-${k} ${tag}`,
            projectId: pubProjectId,
            assigneeIds: [aiAgentId],
            closedAtIso: closedIso,
          });
        }
      }
      for (let k = 0; k < 3; k += 1) {
        await makeTask({
          title: `Агент открыта ${k} ${tag}`,
          projectId: pubProjectId,
          assigneeIds: [aiAgentId],
          statusKey: 'in_progress',
        });
      }

      // Настраиваем ёмкость Ивана: 4 задачи/нед. и кладём на него 6 открытых задач на доску релиза (150% перегруз!).
      await upsertUserCapacity(
        overloadedHumanId,
        { mode: 'tasks', weeklyTasks: 4, weeklyHours: 40, dutyHoursPerWeek: 0 },
        ownerViewer,
        fixedNow,
      );
      await upsertUserCapacity(
        freeHumanId,
        { mode: 'tasks', weeklyTasks: 8, weeklyHours: 40, dutyHoursPerWeek: 0 },
        ownerViewer,
        fixedNow,
      );

      const activeColId = relBoard.columns.find((c) => c.stage === 'active')?.id ?? relBoard.columns[1]?.id ?? relBoard.columns[0]!.id;
      const backlogColId = relBoard.columns[0]!.id;
      for (let i = 0; i < 6; i += 1) {
        const openId = await makeTask({
          title: `Релизная задача Ивана #${i + 1} ${tag}`,
          projectId: pubProjectId,
          assigneeIds: [overloadedHumanId],
          statusKey: 'new',
        });
        await moveRecord(openId, i < 2 ? activeColId : backlogColId, ownerViewer.userId, i + 1, undefined, ownerViewer);
      }

      // Задача БЕЗ статуса из старой системы (r.status_id IS NULL) — НЕ должна участвовать ни в открытых, ни в закрытых!
      const legacyNoStatusId = await makeTask({
        title: `Старая задача без статуса ${tag}`,
        projectId: pubProjectId,
        assigneeIds: [freeHumanId],
      });
      await pool.query(`UPDATE records SET status_id = NULL WHERE id = $1`, [legacyNoStatusId]);

      // Мягко удалённая задача (deleted_at IS NOT NULL) — тоже не участвует.
      const deletedTaskId = await makeTask({
        title: `Удалённая задача ${tag}`,
        projectId: pubProjectId,
        assigneeIds: [freeHumanId],
      });
      await pool.query(`UPDATE records SET deleted_at = now() WHERE id = $1`, [deletedTaskId]);
    });
  }, SLOW.timeout);

  afterAll(async () => {
    await runWithAccount(1, async () => {
      if (createdUserIds.length > 0) {
        await pool.query('DELETE FROM dev_user_capacity WHERE account_id = 1 AND user_id = ANY($1::bigint[])', [createdUserIds]);
      }
      if (createdRecordIds.length > 0) {
        await pool.query('DELETE FROM dev_intake_state WHERE account_id = 1 AND record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM project_access WHERE account_id = 1 AND project_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_links WHERE from_id = ANY($1::bigint[]) OR to_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_locations WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_assignees WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM notifications WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM records WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdRecordIds]);
      }
      if (createdBoardIds.length > 0) {
        await pool.query('DELETE FROM boards WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdBoardIds]);
      }
      if (createdUserIds.length > 0) {
        await pool.query('DELETE FROM notifications WHERE user_id = ANY($1::bigint[])', [createdUserIds]);
        await pool.query('DELETE FROM outbox WHERE event_id IN (SELECT id FROM domain_events WHERE actor_id = ANY($1::bigint[]))', [createdUserIds]);
        await pool.query('DELETE FROM domain_events WHERE actor_id = ANY($1::bigint[])', [createdUserIds]);
        await pool.query('DELETE FROM users WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdUserIds]);
      }
    });
    if (secondAccountId != null) {
      await bypassQuery('DELETE FROM accounts WHERE id = $1', [secondAccountId]);
    }
  }, SLOW.timeout);

  it('срез отчёта сужает загрузку: у задач без направления и без кода срез «с кодом» пуст', async () => {
    await runWithAccount(1, async () => {
      const all = await getWorkloadForecast({ projectId: pubProjectId, seed: 100, now: fixedNow }, ownerViewer);
      const same = await getWorkloadForecast(
        { projectId: pubProjectId, seed: 100, now: fixedNow, report: { slice: 'all', discipline: null } }, ownerViewer);
      const code = await getWorkloadForecast(
        { projectId: pubProjectId, seed: 100, now: fixedNow, report: { slice: 'code', discipline: null } }, ownerViewer);
      const unsorted = await getWorkloadForecast(
        { projectId: pubProjectId, seed: 100, now: fixedNow, report: { slice: 'unsorted', discipline: null } }, ownerViewer);
      const open = (r: typeof all) => [...r.humans, ...r.agents].reduce((sum, p) => sum + p.openCount, 0);
      expect(open(all)).toBeGreaterThan(0);
      expect(open(same)).toBe(open(all));
      expect(open(code)).toBe(0);
      expect(open(unsorted)).toBe(open(all));
    });
  });

  it('разделяет людей и ИИ-агентов, исключает задачи без статуса (status_id IS NULL) и скрывает прогноз при < 6 нед.', async () => {
    await runWithAccount(1, async () => {
      const res = await getWorkloadForecast({ projectId: pubProjectId, seed: 100, now: fixedNow }, ownerViewer);

      // Агенты и люди строго в разных списках
      expect(res.humans.some((h) => h.userId === aiAgentId)).toBe(false);
      const bot = res.agents.find((a) => a.userId === aiAgentId);
      expect(bot).toBeDefined();
      expect(bot!.actorKind).toBe('agent');
      expect(bot!.openCount).toBe(3);
      expect(bot!.closedLast12Weeks).toBe(24);
      expect(bot!.weeklyThroughput).toBe(2); // 24 / 12 недель

      // Иван: 8 нед. истории >= 6 → прогноз есть; 16 закрытых за 12 нед. (оценки 500 проигнорированы!)
      const ivan = res.humans.find((h) => h.userId === overloadedHumanId)!;
      expect(ivan).toBeDefined();
      expect(ivan.actorKind).toBe('human');
      expect(ivan.openCount).toBe(6);
      expect(ivan.inProgressCount).toBe(2);
      expect(ivan.closedLast12Weeks).toBe(16);
      expect(ivan.weeklyThroughput).toBe(1.33); // 16 / 12
      expect(ivan.loadPct).toBe(150); // 6 / 4 * 100
      expect(ivan.overloaded).toBe(true);
      expect(ivan.hasEnoughHistory).toBe(true);
      expect(ivan.p50Date).not.toBeNull();
      expect(ivan.p85Date).not.toBeNull();

      // Анна: старая задача без статуса (status_id IS NULL) и удалённая НЕ попали в openCount!
      const anna = res.humans.find((h) => h.userId === freeHumanId)!;
      expect(anna).toBeDefined();
      expect(anna.openCount).toBe(0);
      expect(anna.loadPct).toBe(0);
      expect(anna.overloaded).toBe(false);
      expect(anna.hasEnoughHistory).toBe(true);

      // Новичок: 3 недели истории (< 6) → hasEnoughHistory = false, даты прогноза null
      const newcomer = res.humans.find((h) => h.userId === newcomerHumanId)!;
      expect(newcomer).toBeDefined();
      expect(newcomer.historyWeeks).toBe(3);
      expect(newcomer.hasEnoughHistory).toBe(false);
      expect(newcomer.p50Date).toBeNull();
      expect(newcomer.p85Date).toBeNull();

      // Сводка людей не включает 24 закрытых и 3 открытых задачи ИИ-агента
      expect(res.summary.humanOpenTasks).toBe(7); // 6 у Ивана + 1 у Новичка
      expect(res.summary.agentOpenTasks).toBe(3);
    });
  }, SLOW.timeout);

  it('перегруз НЕ блокирует назначение/смену статуса, отпуск и дежурство сдвигают ёмкость и прогноз, RLS изолирует аккаунты', async () => {
    await runWithAccount(1, async () => {
      const before = await getWorkloadForecast({ projectId: pubProjectId, seed: 100, now: fixedNow }, ownerViewer);
      const ivanBefore = before.humans.find((h) => h.userId === overloadedHumanId)!;
      expect(ivanBefore.overloaded).toBe(true);

      // Назначаем ещё одну задачу уже перегруженному сотруднику (150% → 175%) и меняем её статус — НЕ блокируется!
      const extraTaskId = await makeTask({
        title: `Сверх ёмкости ${tag}`,
        projectId: pubProjectId,
        assigneeIds: [],
        statusKey: 'new',
      });
      await addAssignee(extraTaskId, overloadedHumanId, 'assignee', ownerViewer.userId);
      await setStatus(extraTaskId, 'in_progress', ownerViewer.userId, { role: 'owner' });

      // Ставим Ивану отпуск на следующую рабочую неделю (14..18 декабря) и 10 ч дежурств
      await upsertUserCapacity(
        overloadedHumanId,
        {
          mode: 'tasks',
          weeklyTasks: 4,
          weeklyHours: 40,
          dutyHoursPerWeek: 10,
          vacationFrom: '2026-12-14',
          vacationTo: '2026-12-18',
        },
        ownerViewer,
        fixedNow,
      );

      const afterVac = await getWorkloadForecast({ projectId: pubProjectId, seed: 100, now: fixedNow }, ownerViewer);
      const ivanAfter = afterVac.humans.find((h) => h.userId === overloadedHumanId)!;
      expect(ivanAfter.openCount).toBe(7);
      expect(ivanAfter.capacity.hoursAfterDuty).toBe(30);
      // Отпуск сдвинул дату завершения P85 дальше в будущее
      expect(ivanAfter.p85Date! > ivanBefore.p85Date!).toBe(true);

      // Снимаем отпуск Ивану обратно для следующих проверок
      await upsertUserCapacity(
        overloadedHumanId,
        { mode: 'tasks', weeklyTasks: 4, weeklyHours: 40, dutyHoursPerWeek: 0, vacationFrom: null, vacationTo: null },
        ownerViewer,
        fixedNow,
      );

      const caps = await listUserCapacities(ownerViewer, fixedNow);
      expect(caps.items.some((c) => c.userId === overloadedHumanId)).toBe(true);
    });

    // Проверка RLS на dev_user_capacity: чужой аккаунт не видит строки аккаунта 1
    secondAccountId = Number(
      (await bypassQuery(`INSERT INTO accounts (name) VALUES ($1) RETURNING id`, [`RLS-${tag}`])).rows[0].id,
    );
    const foreignRows = await runWithAccount(secondAccountId, () =>
      pool.query('SELECT user_id FROM dev_user_capacity WHERE user_id = $1', [overloadedHumanId]),
    );
    expect(foreignRows.rowCount).toBe(0);
  }, SLOW.timeout);

  it('переназначает задачу с экрана загрузки с соблюдением прав, строит гистограмму релиза, «Что если» и MCP get_dev_forecast', async () => {
    await runWithAccount(1, async () => {
      // 1. Сценарий «Что если добавить +2 задачи»: свободнее всех — Анна (0% нагрузки, не в отпуске)
      const sim = await simulateWhatIf(
        { additionalTasks: 2, projectId: pubProjectId, seed: 100, now: fixedNow },
        ownerViewer,
      );
      expect(sim.additionalTasks).toBe(2);
      expect(sim.recommendedAssignee?.userId).toBe(freeHumanId);
      const ivanImpact = sim.impacts.find((i) => i.userId === overloadedHumanId)!;
      expect(ivanImpact.newLoadPct).toBeGreaterThan(ivanImpact.currentLoadPct);
      expect(ivanImpact.deltaP85Days).toBeGreaterThan(0);

      // Если Анна уходит в отпуск — она перестаёт рекомендоваться как самая свободная
      await upsertUserCapacity(
        freeHumanId,
        { vacationFrom: '2026-12-10', vacationTo: '2026-12-20' },
        ownerViewer,
        fixedNow,
      );
      const simWhileVac = await simulateWhatIf(
        { additionalTasks: 1, projectId: pubProjectId, seed: 100, now: fixedNow },
        ownerViewer,
      );
      expect(simWhileVac.recommendedAssignee?.userId).not.toBe(freeHumanId);

      // Возвращаем Анну из отпуска
      await upsertUserCapacity(freeHumanId, { vacationFrom: null, vacationTo: null }, ownerViewer, fixedNow);

      // Подмена идентификатора на доступный проект не должна менять его ответственного.
      await expect(
        reassignWorkloadTask({ recordId: pubProjectId, toUserId: freeHumanId }, ownerViewer),
      ).rejects.toMatchObject({ status: 404 });

      // 2. Прямое переназначение задачи с перегруженного Ивана на Анну
      const beforeWorkload = await getWorkloadForecast({ projectId: pubProjectId, now: fixedNow }, ownerViewer);
      const taskToMove = beforeWorkload.humans.find((h) => h.userId === overloadedHumanId)!.openTasks[0]!;
      const reassigned = await reassignWorkloadTask(
        { recordId: taskToMove.id, fromUserId: overloadedHumanId, toUserId: freeHumanId },
        ownerViewer,
      );
      expect(reassigned.ok).toBe(true);
      expect(reassigned.assigneeIds).toContain(freeHumanId);
      expect(reassigned.assigneeIds).not.toContain(overloadedHumanId);

      // Запоздалый запрос из второй вкладки не добавляет третьего исполнителя.
      await expect(reassignWorkloadTask(
        { recordId: taskToMove.id, fromUserId: overloadedHumanId, toUserId: newcomerHumanId }, ownerViewer,
      )).rejects.toMatchObject({ status: 409 });
      const remaining = await pool.query<{ id: number }>(
        `SELECT user_id AS id FROM record_assignees WHERE record_id=$1 AND role='assignee' ORDER BY user_id`, [taskToMove.id],
      );
      expect(remaining.rows.map((r) => Number(r.id))).toEqual(reassigned.assigneeIds);

      // Переназначение обратно на перегруженного Ивана тоже НЕ блокируется!
      const backToOverloaded = await reassignWorkloadTask(
        { recordId: taskToMove.id, fromUserId: freeHumanId, toUserId: overloadedHumanId },
        ownerViewer,
      );
      expect(backToOverloaded.assigneeIds).toContain(overloadedHumanId);

      // RBAC: участник без доступа к закрытому проекту не видит и не может переназначить его задачу
      const secretTaskId = await makeTask({
        title: `Секретная задача ${tag}`,
        projectId: privProjectId,
        assigneeIds: [ownerViewer.userId],
      });
      await expect(
        reassignWorkloadTask({ recordId: secretTaskId, toUserId: freeHumanId }, memberViewer),
      ).rejects.toMatchObject({ status: 404 });

      // 3. Прогноз релиза (гистограмма + шанс успеть к сроку ends_on)
      const rel = await getReleaseForecast(
        { boardId: releaseBoardId, projectId: pubProjectId, seed: 100, now: fixedNow },
        ownerViewer,
      );
      expect(rel.boardId).toBe(releaseBoardId);
      expect(rel.targetDate).toBe('2027-01-15');
      expect(rel.remainingTasks).toBe(6);
      expect(rel.hasEnoughHistory).toBe(true);
      // Скорость команды людей: (16 Ивана + 8 Анны + 3 Новичка) / 12 = 2.25 (БЕЗ 24 задач ИИ-агента!)
      expect(rel.teamWeeklyThroughput).toBe(2.25);
      expect(rel.histogram.length).toBeGreaterThan(0);
      expect(rel.chanceByTargetPct).not.toBeNull();

      // Срез отчёта: остаток релиза и история закрытий считаются по одним и тем же задачам.
      const relWith = (slice: 'all' | 'code' | 'unsorted') => getReleaseForecast(
        { boardId: releaseBoardId, projectId: pubProjectId, seed: 100, now: fixedNow, report: { slice, discipline: null } },
        ownerViewer,
      );
      const relAll = await relWith('all');
      expect([relAll.remainingTasks, relAll.teamWeeklyThroughput, relAll.slice]).toEqual([6, 2.25, 'all']);
      // У задач теста нет ни направления, ни кода: в срез «с кодом» не попадает ничего, в «не разобрано» — всё.
      const relCode = await relWith('code');
      expect([relCode.remainingTasks, relCode.slice]).toEqual([0, 'code']);
      expect(relCode.teamWeeklySeries.reduce((a, b) => a + b, 0)).toBe(0);
      const relUnsorted = await relWith('unsorted');
      expect([relUnsorted.remainingTasks, relUnsorted.teamWeeklyThroughput]).toEqual([6, 2.25]);
      // «Что, если» берёт загрузку того же среза.
      const whatIfCode = await simulateWhatIf(
        { additionalTasks: 1, projectId: pubProjectId, seed: 100, now: fixedNow, report: { slice: 'code', discipline: null } },
        ownerViewer,
      );
      const whatIfAll = await simulateWhatIf({ additionalTasks: 1, projectId: pubProjectId, seed: 100, now: fixedNow }, ownerViewer);
      const load = (r: typeof whatIfAll) => r.impacts.reduce((sum, i) => sum + i.currentOpenCount, 0);
      expect(load(whatIfAll)).toBeGreaterThan(0);
      expect(load(whatIfCode)).toBe(0);
      expect(rel.chanceByTargetPct!).toBeGreaterThan(0);

      // 4. MCP инструмент get_dev_forecast отдаёт те же данные
      const mcpTool = findTool('get_dev_forecast');
      expect(mcpTool).not.toBeNull();
      const mcpResult = (await mcpTool!.handler(
        { projectId: pubProjectId, boardId: releaseBoardId, additionalTasks: 1 },
        ownerViewer,
      )) as {
        workload: Awaited<ReturnType<typeof getWorkloadForecast>>;
        releaseForecast: Awaited<ReturnType<typeof getReleaseForecast>>;
        whatIf: Awaited<ReturnType<typeof simulateWhatIf>>;
      };
      expect(mcpResult.workload.humans.some((h) => h.userId === overloadedHumanId)).toBe(true);
      expect(mcpResult.workload.agents.some((a) => a.userId === aiAgentId)).toBe(true);
      expect(mcpResult.releaseForecast.boardId).toBe(releaseBoardId);
      expect(mcpResult.whatIf.recommendedAssignee?.userId).toBe(freeHumanId);
    });
  }, SLOW.timeout);

  it('автор доски меняет свою ёмкость, но не ёмкость коллег', async () => {
    await runWithAccount(1, async () => {
      const project = await createRecord(
        { objectTypeKey: 'project', title: `Свой проект ${tag}`, data: {} }, memberViewer.userId,
      );
      createdRecordIds.push(Number(project.id));
      const board = await createBoard(
        { name: `Своя доска ${tag}`, projectId: Number(project.id), kind: 'standard' },
        memberViewer.userId, memberViewer,
      );
      createdBoardIds.push(board.id);

      const capacities = await listUserCapacities(memberViewer, fixedNow);
      expect(capacities.canManageAll).toBe(false);
      expect(capacities.items.find((u) => u.userId === freeHumanId)?.canEdit).toBe(true);
      expect(capacities.items.find((u) => u.userId === overloadedHumanId)?.canEdit).toBe(false);
      const forecast = await getWorkloadForecast({ now: fixedNow }, memberViewer);
      expect(forecast.humans.find((u) => u.userId === overloadedHumanId)?.canEditCapacity).toBe(false);
      await expect(upsertUserCapacity(overloadedHumanId, { weeklyHours: 10 }, memberViewer, fixedNow))
        .rejects.toMatchObject({ status: 403 });
      await expect(upsertUserCapacity(freeHumanId, { weeklyHours: 38 }, memberViewer, fixedNow))
        .resolves.toMatchObject({ userId: freeHumanId, canEdit: true });
    });
  }, SLOW.timeout);

  it('считает только исполнителей и не удваивает задачу сотрудника с двумя ролями', async () => {
    await runWithAccount(1, async () => {
      const options = { projectId: pubProjectId, now: fixedNow };
      const before = await getWorkloadForecast(options, ownerViewer);
      const open = await makeTask({ title: `Роли ${tag}`, projectId: pubProjectId, assigneeIds: [overloadedHumanId] });
      const done = await makeTask({
        title: `Закрытая ${tag}`, projectId: pubProjectId, assigneeIds: [aiAgentId], statusKey: 'done',
      });
      await pool.query(
        `INSERT INTO record_assignees (record_id, user_id, role)
         VALUES ($1,$2,'participant'), ($1,$3,'participant'), ($4,$3,'participant')`,
        [open, overloadedHumanId, freeHumanId, done],
      );
      const after = await getWorkloadForecast(options, ownerViewer);
      const primary = after.humans.find((u) => u.userId === overloadedHumanId)!;
      expect(primary.openCount).toBe(before.humans.find((u) => u.userId === overloadedHumanId)!.openCount + 1);
      expect(primary.openTasks.filter((t) => t.id === open)).toHaveLength(1);
      const member = after.humans.find((u) => u.userId === freeHumanId)!;
      expect(member.openTasks.some((t) => t.id === open)).toBe(false);
      expect(member.closedLast12Weeks).toBe(before.humans.find((u) => u.userId === freeHumanId)!.closedLast12Weeks);
    });
  }, SLOW.timeout);

  it('ограничивает одноимённые релизы проектом выбранной доски', async () => {
    await runWithAccount(1, async () => {
      const options = { boardId: releaseBoardId, now: fixedNow };
      const before = await getReleaseForecast(options, ownerViewer);
      const other = await makeTask({
        title: `Одноимённый релиз ${tag}`, projectId: privProjectId, assigneeIds: [overloadedHumanId],
      });
      await pool.query(
        `UPDATE records SET data = data || jsonb_build_object('fixedInRelease', $1::text) WHERE id = $2`,
        [before.releaseName, other],
      );
      const after = await getReleaseForecast(options, ownerViewer);
      expect(after.remainingTasks).toBe(before.remainingTasks);
      await expect(getReleaseForecast({ ...options, projectId: privProjectId }, ownerViewer))
        .rejects.toMatchObject({ status: 404 });
    });
  }, SLOW.timeout);

  it('не показывает доски проекта без can_view даже при выборе по имени', async () => {
    await runWithAccount(1, async () => {
      const userId = await makeUser('limited', 'Без доступа к проектам', 'staff');
      const viewer: Viewer = { userId, role: 'member', isStaff: true };
      const role = (await pool.query<{ id: number }>(
        'INSERT INTO permission_roles (account_id, key, name) VALUES (1,$1,$2) RETURNING id',
        [tag, 'Только задачи'],
      )).rows[0]!;
      try {
        await pool.query(
          `INSERT INTO permission_role_rules (account_id,permission_role_id,object_type_id,can_view,row_scope)
           SELECT 1,$1,id,true,'all' FROM object_types WHERE account_id=1 AND key='task'`,
          [role.id],
        );
        await pool.query('UPDATE users SET permission_role_id=$1 WHERE id=$2', [role.id, userId]);
        await runWithPermissionRole(userId, async () => {
          const release = await getReleaseForecast({ release: `Релиз R5 ${tag}`, now: fixedNow }, viewer);
          expect(release.availableReleases.some((b) => b.boardId === releaseBoardId)).toBe(false);
          expect(release.boardId).toBeNull();
          await expect(getReleaseForecast({ boardId: releaseBoardId, now: fixedNow }, viewer))
            .rejects.toMatchObject({ status: 404 });
        });
      } finally {
        await pool.query('UPDATE users SET permission_role_id=NULL WHERE id=$1', [userId]);
        await pool.query('DELETE FROM permission_roles WHERE id=$1', [role.id]);
      }
    });
  }, SLOW.timeout);

});
