// Тесты GitLab #417: обращение клиента узнаёт, в какой версии исправлено,
// уведомление ответственных при выкладке на прод / закрытии задачи с версией,
// и счётчик waitingTicketCount + фильтр hasWaitingTickets в «Разборе» и «Бэклоге».
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import { addAssignee, createRecord, setStatus, type Viewer } from '../records.js';
import { readBacklog } from '../dev/backlog.js';
import { createBoard } from '../dev/boards.js';
import { listDevIntake } from '../dev/intake.js';
import { saveRelease, setTaskRelease } from '../dev/product-release-actions.js';
import { saveProjectCode } from '../dev/project-code.js';
import { recordDeployment } from '../git/deployments.js';
import { escalateTicketToDev } from './escalate-dev.js';
import { getRecordDevStatus, waitingTicketCountsForTasks } from './dev-feedback.js';

const SLOW = 60_000;
const run = <T>(fn: () => Promise<T>): Promise<T> => runWithAccount(1, fn);

describe('GitLab #417: обращение клиента узнаёт версию исправления (PostgreSQL)', () => {
  const tag = `hd-417-${Date.now()}`;
  const users: number[] = [];
  const projects: number[] = [];
  const recordsToDelete: number[] = [];
  const reposToDelete: number[] = [];
  let devAdmin: Viewer;
  let supportOp: Viewer;
  let external: Viewer;
  let product: number;

  const due = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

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

  beforeAll(async () => {
    await run(async () => {
      devAdmin = await makeUser('dev', 'admin', true);
      supportOp = await makeUser('support', 'member', true);
      external = await makeUser('ext', 'member', false);

      const proj = await createRecord({
        objectTypeKey: 'project',
        title: `Продукт ${tag}`,
        data: {},
        assigneeIds: [devAdmin.userId],
      }, devAdmin.userId);
      product = Number(proj.id);
      projects.push(product);

      await saveProjectCode(product, {
        kind: 'internal', codeMode: null, externalUrl: '', repoIds: [], isProductRoot: true,
      }, devAdmin);
      await createBoard({ name: `Доска ${tag}`, kind: 'standard', projectId: product }, devAdmin.userId, devAdmin);
    });
  }, 60_000);

  afterAll(async () => {
    await run(async () => {
      if (reposToDelete.length) {
        await pool.query('DELETE FROM git_record_deliveries WHERE repo_id = ANY($1::bigint[])', [reposToDelete]);
        await pool.query('DELETE FROM git_deployments WHERE repo_id = ANY($1::bigint[])', [reposToDelete]);
        await pool.query('DELETE FROM git_links WHERE repo_id = ANY($1::bigint[])', [reposToDelete]);
        await pool.query('DELETE FROM git_repos WHERE id = ANY($1::bigint[])', [reposToDelete]);
      }
      if (recordsToDelete.length) {
        await pool.query('DELETE FROM notifications WHERE record_id = ANY($1::bigint[])', [recordsToDelete]);
        await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [recordsToDelete]);
      }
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

  it('возвращает статус и fixedInVersion по релизу, шлёт уведомление при закрытии с версией и фильтрует Разбор/Бэклог по hasWaitingTickets', async () => {
    await run(async () => {
      const relBoard = await createBoard({ name: `Релиз ${tag}`, kind: 'milestones', projectId: product }, devAdmin.userId, devAdmin);
      const release = await saveRelease(relBoard.id, {
        version: '3.4.1',
        endsOn: due,
        why: 'Исправление критичных обращений',
        audience: 'Клиенты',
        success: '0 открытых багов',
        ownerId: devAdmin.userId,
      }, devAdmin);

      // 1. Создаём обращение клиента и назначаем оператора поддержки
      const ticket = await createRecord({
        objectTypeKey: 'ticket',
        title: `Не печатается счёт ${tag}`,
        projectId: product,
        data: {},
        assigneeIds: [],
      }, supportOp.userId);
      const ticketId = Number(ticket.id);
      recordsToDelete.push(ticketId);
      await addAssignee(ticketId, supportOp.userId, 'assignee', devAdmin.userId);

      // 2. Эскалируем обращение в разработку (попадает в Разбор)
      const escalated = await escalateTicketToDev(ticketId, { userId: supportOp.userId, role: 'member' }, {
        projectId: product,
        severity: 'p1',
        summary: 'Клиент не может выгрузить PDF',
        pauseTicketSla: true,
      }, supportOp);
      const taskId = escalated.taskId;
      recordsToDelete.push(taskId);

      // Задача без обращений для проверки фильтра hasWaitingTickets
      const plainTask = await createRecord({
        objectTypeKey: 'task',
        title: `Обычная задача ${tag}`,
        projectId: product,
        data: { _dev: true },
        assigneeIds: [],
      }, devAdmin.userId);
      const plainTaskId = Number(plainTask.id);
      recordsToDelete.push(plainTaskId);

      // Внешнему пользователю доступ запрещён (403)
      await expect(getRecordDevStatus(ticketId, external)).rejects.toMatchObject({ status: 403 });

      // 3. Проверяем waitingTicketCount в Разборе и фильтр hasWaitingTickets=true
      const intakeAll = await listDevIntake({ tab: 'open', projectId: product }, devAdmin);
      expect(intakeAll.items.find((i) => i.id === taskId)?.waitingTicketCount).toBe(1);
      expect(intakeAll.items.find((i) => i.id === plainTaskId)?.waitingTicketCount).toBe(0);

      const intakeWaiting = await listDevIntake({ tab: 'open', projectId: product, hasWaitingTickets: true }, devAdmin);
      expect(intakeWaiting.items.map((i) => i.id)).toContain(taskId);
      expect(intakeWaiting.items.map((i) => i.id)).not.toContain(plainTaskId);

      // 4. Принимаем задачу в Бэклог (dev_intake_state -> accepted) и проверяем Бэклог + hasWaitingTickets
      await pool.query(
        `UPDATE dev_intake_state SET state = 'accepted', triaged_by = $1, triaged_at = now() WHERE record_id = $2`,
        [devAdmin.userId, taskId],
      );
      await pool.query(
        `INSERT INTO dev_intake_state (account_id, record_id, state, triaged_by, triaged_at)
         VALUES (1, $1, 'accepted', $2, now())
         ON CONFLICT (record_id) DO UPDATE SET state = 'accepted'`,
        [plainTaskId, devAdmin.userId],
      );

      const backlogAll = await readBacklog(product, devAdmin);
      expect(backlogAll.items.find((i) => i.id === taskId)?.waitingTicketCount).toBe(1);
      expect(backlogAll.items.find((i) => i.id === plainTaskId)?.waitingTicketCount).toBe(0);

      const backlogWaiting = await readBacklog(product, devAdmin, { hasWaitingTickets: true });
      expect(backlogWaiting.items.map((i) => i.id)).toEqual([taskId]);

      // 5. Добавляем задачу в релиз 3.4.1 — пока открыта, fixedInVersion = null, targetVersion = '3.4.1'
      await setTaskRelease([taskId], release.id, devAdmin);
      const statusBefore = await getRecordDevStatus(ticketId, supportOp);
      expect(statusBefore.tasks).toHaveLength(1);
      expect(statusBefore.tasks[0]!.id).toBe(taskId);
      expect(statusBefore.tasks[0]!.fixedInVersion).toBeNull();
      expect(statusBefore.tasks[0]!.targetVersion).toBe('3.4.1');

      const taskDevStatus = await getRecordDevStatus(taskId, devAdmin);
      expect(taskDevStatus.waitingTicketCount).toBe(1);

      // 6. Закрываем задачу разработки (setStatus -> 'done') — обращение узнаёт версию 3.4.1 и шлётся уведомление!
      await setStatus(taskId, 'done', devAdmin.userId, { role: 'admin' });

      const statusAfter = await getRecordDevStatus(ticketId, supportOp);
      expect(statusAfter.fixedInVersion).toBe('3.4.1');
      expect(statusAfter.tasks[0]!.fixedInVersion).toBe('3.4.1');
      expect(statusAfter.tasks[0]!.closed).toBe(true);

      const notifs = (await pool.query<{ type: string; text: string; record_id: string }>(
        `SELECT type, text, record_id
           FROM notifications
          WHERE account_id = 1 AND user_id = $1 AND record_id = $2 AND type = 'dev_fix_released'`,
        [supportOp.userId, ticketId],
      )).rows;
      expect(notifs).toHaveLength(1);
      expect(notifs[0]!.text).toContain('3.4.1');
    });
  }, SLOW);

  it('при выкладке задачи на prod уведомляет ответственных по обращению с тегом версии выкладки и отдаёт prod fixedInVersion', async () => {
    await run(async () => {
      // Репозиторий Git для теста prod deployment
      const repoRow = (await pool.query<{ id: string }>(
        `INSERT INTO git_repos (account_id, provider, base_url, project_path, default_branch, title, is_primary)
         VALUES (1, 'gitlab', 'https://git.local', $1, 'main', $2, false)
         RETURNING id`,
        [`test/repo-${tag}`, `Repo ${tag}`],
      )).rows[0]!;
      const repoId = Number(repoRow.id);
      reposToDelete.push(repoId);

      const ticket = await createRecord({
        objectTypeKey: 'ticket',
        title: `Ошибка синхронизации ${tag}`,
        projectId: product,
        data: {},
        assigneeIds: [],
      }, supportOp.userId);
      const ticketId = Number(ticket.id);
      recordsToDelete.push(ticketId);
      await addAssignee(ticketId, supportOp.userId, 'assignee', devAdmin.userId);

      const escalated = await escalateTicketToDev(ticketId, { userId: supportOp.userId, role: 'member' }, {
        projectId: product,
        severity: 'p1',
      }, supportOp);
      const taskId = escalated.taskId;
      recordsToDelete.push(taskId);

      const sha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
      await pool.query(
        `INSERT INTO git_links (account_id, record_id, repo_id, kind, ref, title, source)
         VALUES (1, $1, $2, 'commit', $3, 'fix sync', 'webhook')`,
        [taskId, repoId, sha],
      );

      // Имитируем успешную выкладку тега v4.2.0 на production
      const outcome = await recordDeployment(repoId, {
        id: Math.floor(Math.random() * 1_000_000) + 100_000,
        environment: 'production',
        tier: 'production',
        status: 'success',
        sha,
        ref: 'v4.2.0',
        jobId: 101,
        statusChangedAt: new Date().toISOString(),
      }, null);
      expect(outcome.records).toContain(taskId);

      const status = await getRecordDevStatus(ticketId, supportOp);
      expect(status.fixedInVersion).toBe('4.2.0');
      expect(status.tasks[0]!.stage).toBe('prod');
      expect(status.tasks[0]!.deployedToProdAt).not.toBeNull();

      const notifs = (await pool.query<{ text: string }>(
        `SELECT text FROM notifications
          WHERE account_id = 1 AND user_id = $1 AND record_id = $2 AND type = 'dev_fix_released'`,
        [supportOp.userId, ticketId],
      )).rows;
      expect(notifs).toHaveLength(1);
      expect(notifs[0]!.text).toContain('4.2.0');

      // Закрываем обращение и проверяем, что waitingTicketCount становится 0
      const closedStatus = (await pool.query<{ key: string }>(
        `SELECT s.key FROM statuses s
           JOIN object_types ot ON ot.status_set_id = s.status_set_id AND ot.key = 'ticket' AND ot.account_id = 1
          WHERE s.active = false LIMIT 1`,
      )).rows[0];
      if (closedStatus) {
        await setStatus(ticketId, closedStatus.key, supportOp.userId, { role: 'admin', silent: true });
        const countsAfterClose = await waitingTicketCountsForTasks(1, [taskId]);
        expect(countsAfterClose.get(taskId) ?? 0).toBe(0);
      }
    });
  }, SLOW);
});
