// Интеграционные тесты «Входящие разработки» (intake/triage) и дежурных по кругу
// на реальной PostgreSQL с RLS-ролью avateam_app (GitLab #354, #157).

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import { integrationActor } from '../integrations/gitlab.js';
import { createRecord, type Viewer } from '../records.js';
import { boardCards, createBoard } from './boards.js';
import {
  acceptIntakeRecord,
  listDevIntake,
  listIntakeDuplicates,
  mergeDuplicateIntakeRecord,
  rejectableIntakeIds,
  rejectIntakeRecord,
  restoreIntakeRecord,
  snoozeIntakeRecord,
} from './intake.js';
import { assignNextDutyUser, getIntakeDuty, saveIntakeDuty } from './intake-duty.js';

const SLOW = { timeout: 60_000 };

describe('Dev intake/triage integration (#354, #157)', () => {
  const tag = `intake-test-${Date.now()}`;
  const createdRecordIds: number[] = [];
  const createdBoardIds: number[] = [];
  const createdUserIds: number[] = [];
  let ownerViewer: Viewer;
  let memberViewer: Viewer;
  let dutyUserA: number;
  let dutyUserB: number;
  let watcherUserId: number;
  let projectId: number;
  let boardId: number;
  let backlogColId: number;

  beforeAll(async () => {
    await runWithAccount(1, async () => {
      const ownerRow = (await pool.query<{ id: number }>(
        `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`,
      )).rows[0];
      if (!ownerRow) throw new Error('В тестовой БД не найден активный owner');
      ownerViewer = { userId: Number(ownerRow.id), role: 'owner', isStaff: true };

      // Заводим трёх изолированных тестовых сотрудников (два дежурных и один наблюдатель).
      const mkUser = async (suffix: string, name: string): Promise<number> => {
        const res = await pool.query<{ id: number }>(
          `INSERT INTO users (account_id, login, name, role, status)
           VALUES (1, $1, $2, 'member', 'active')
           RETURNING id`,
          [`${tag}-${suffix}`, name],
        );
        const id = Number(res.rows[0]!.id);
        createdUserIds.push(id);
        return id;
      };
      dutyUserA = await mkUser('duty-a', 'Дежурный А');
      dutyUserB = await mkUser('duty-b', 'Дежурный Б');
      watcherUserId = await mkUser('watcher', 'Наблюдатель Тест');
      memberViewer = { userId: dutyUserA, role: 'member', isStaff: true };

      const project = await createRecord(
        { objectTypeKey: 'project', title: `Проект ${tag}`, data: {}, assigneeIds: [] },
        ownerViewer.userId,
      );
      projectId = Number(project.id);
      createdRecordIds.push(projectId);

      const board = await createBoard(
        { name: `Доска ${tag}`, projectId },
        ownerViewer.userId,
        ownerViewer,
      );
      boardId = Number(board.id);
      createdBoardIds.push(boardId);
      backlogColId = Number(board.columns[0]!.id);
    });
  }, SLOW.timeout);

  afterAll(async () => {
    await runWithAccount(1, async () => {
      await pool.query('DELETE FROM dev_intake_duty WHERE account_id = 1 AND project_id = $1', [projectId]);
      if (createdRecordIds.length > 0) {
        await pool.query('DELETE FROM git_issue_links WHERE account_id = 1 AND record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM dev_intake_state WHERE account_id = 1 AND record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_attachments WHERE account_id = 1 AND record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_links WHERE from_id = ANY($1::bigint[]) OR to_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_locations WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_assignees WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM records WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdRecordIds]);
      }
      if (createdBoardIds.length > 0) {
        await pool.query('DELETE FROM boards WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdBoardIds]);
      }
      if (createdUserIds.length > 0) {
        await pool.query('UPDATE domain_events SET actor_id = NULL WHERE actor_id = ANY($1::bigint[])', [createdUserIds]);
        await pool.query('DELETE FROM users WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdUserIds]);
      }
    });
  }, SLOW.timeout);

  async function makeTask(title: string, extraData: Record<string, unknown> = {}): Promise<number> {
    const rec = await createRecord(
      {
        objectTypeKey: 'task',
        title,
        statusKey: 'new',
        projectId,
        data: { _dev: true, ...extraData },
        assigneeIds: [],
      },
      ownerViewer.userId,
    );
    const id = Number(rec.id);
    createdRecordIds.push(id);
    await pool.query(
      `INSERT INTO dev_intake_state (record_id, account_id, state) VALUES ($1, 1, 'open')
       ON CONFLICT (record_id) DO NOTHING`,
      [id],
    );
    return id;
  }

  it('дежурные по кругу (round-robin): RBAC на сохранение и поочерёдное назначение сдвигает cursor_index', async () => {
    await runWithAccount(1, async () => {
      // Обычный участник без прав управления доской не может править дежурных.
      await expect(
        saveIntakeDuty({ projectId, userIds: [dutyUserA, dutyUserB] }, memberViewer),
      ).rejects.toMatchObject({ status: 403 });

      const saved = await saveIntakeDuty({ projectId, userIds: [dutyUserA, dutyUserB] }, ownerViewer);
      expect(saved).toMatchObject({ projectId, userIds: [dutyUserA, dutyUserB], cursorIndex: 0, canManage: true });

      const t1 = await makeTask(`Дежурная задача 1 ${tag}`);
      const t2 = await makeTask(`Дежурная задача 2 ${tag}`);
      const t3 = await makeTask(`Дежурная задача 3 ${tag}`);

      const a1 = await assignNextDutyUser(1, t1, projectId);
      const a2 = await assignNextDutyUser(1, t2, projectId);
      const a3 = await assignNextDutyUser(1, t3, projectId);

      expect([a1, a2, a3]).toEqual([dutyUserA, dutyUserB, dutyUserA]);

      const after = await getIntakeDuty(projectId, ownerViewer);
      expect(after.cursorIndex).toBe(1);

      const assignees1 = (await pool.query<{ user_id: number }>(
        `SELECT user_id FROM record_assignees WHERE record_id = $1 AND role = 'assignee'`,
        [t1],
      )).rows.map((r) => Number(r.user_id));
      expect(assignees1).toContain(dutyUserA);
    });
  }, SLOW.timeout);

  it('accept: задаёт severity/area/priority/assignee, ставит на доску и убирает из активных входящих', async () => {
    await runWithAccount(1, async () => {
      const taskId = await makeTask(`Принять задачу по биллингу ${tag}`, { severity: 'P2' });

      const before = await listDevIntake({ tab: 'open', projectId }, ownerViewer);
      expect(before.items.find((i) => i.id === taskId)?.severity).toBe('medium');

      const accepted = await acceptIntakeRecord(
        taskId,
        {
          boardId,
          columnId: backlogColId,
          severity: 'high',
          area: 'billing',
          assigneeId: dutyUserA,
          reason: 'Берём в ближайший спринт',
        },
        ownerViewer,
      );

      expect(accepted).toMatchObject({
        ok: true,
        recordId: taskId,
        state: 'accepted',
        columnId: backlogColId,
        priority: 1,
        severity: 'high',
        area: 'billing',
        module: 'billing',
        assigneeId: dutyUserA,
      });

      const stored = await pool.query(`SELECT data->>'severity' AS severity FROM records WHERE id = $1`, [taskId]);
      expect(stored.rows[0].severity).toBe('P1');

      const after = await listDevIntake({ tab: 'open', projectId }, ownerViewer);
      expect(after.items.some((i) => i.id === taskId)).toBe(false);

      const loc = (await pool.query<{ column_id: number }>(
        'SELECT column_id FROM record_locations WHERE record_id = $1',
        [taskId],
      )).rows;
      expect(loc.some((l) => Number(l.column_id) === backlogColId)).toBe(true);
    });
  }, SLOW.timeout);

  it('snooze: валидация пустого ввода, вкладка «Отложенные» и авто-пробуждение просроченного срока', async () => {
    await runWithAccount(1, async () => {
      const taskId = await makeTask(`Отложенная задача ${tag}`);

      await expect(snoozeIntakeRecord(taskId, {}, ownerViewer)).rejects.toMatchObject({ status: 400 });

      const futureIso = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      const snoozed = await snoozeIntakeRecord(
        taskId,
        { snoozedUntil: futureIso, waitAuthorReply: true, reason: 'Ждём логи' },
        ownerViewer,
      );
      expect(snoozed).toMatchObject({ ok: true, state: 'snoozed', waitAuthorReply: true });

      const snoozedList = await listDevIntake({ tab: 'snoozed', projectId }, ownerViewer);
      expect(snoozedList.items.some((i) => i.id === taskId)).toBe(true);

      // Сдвигаем snoozed_until в прошлое — следующий listDevIntake обязан разбудить задачу.
      await pool.query(
        `UPDATE dev_intake_state SET snoozed_until = now() - interval '5 minutes' WHERE record_id = $1`,
        [taskId],
      );

      const wokenList = await listDevIntake({ tab: 'open', projectId }, ownerViewer);
      expect(wokenList.items.some((i) => i.id === taskId)).toBe(true);
    });
  }, SLOW.timeout);

  it('reject: требует непустую причину, ставит resolution=wont_do, отменяет задачу и вызывает закрытие GitLab issue', async () => {
    await runWithAccount(1, async () => {
      const taskId = await makeTask(`Отклоняемая задача ${tag}`);

      // Без причины и со своей причиной словами — отказ ещё до изменений.
      await expect(rejectIntakeRecord(taskId, {}, ownerViewer)).rejects.toThrow('Укажите причину');
      await expect(rejectIntakeRecord(taskId, { reason: 'Просто так' }, ownerViewer)).rejects.toThrow('Укажите причину');

      const closeGitLabIssue = vi.fn(async () => ({ synced: true, note: 'GitLab avateam/avateam#999 закрыто' }));
      const rejected = await rejectIntakeRecord(
        taskId,
        { reasonKey: 'wont_do', note: 'Не соответствует плану релиза' },
        ownerViewer,
        { closeGitLabIssue },
      );

      expect(rejected).toMatchObject({
        ok: true,
        recordId: taskId,
        state: 'rejected',
        resolution: 'wont_do',
        statusTo: 'cancelled',
        gitlabSync: { synced: true },
      });
      expect(closeGitLabIssue).toHaveBeenCalledWith(taskId, 'Не будем делать: Не соответствует плану релиза');

      const row = (await pool.query<{ statusKey: string; data: Record<string, unknown>; state: string; rejectReason: string }>(
        `SELECT s.key AS "statusKey", r.data, dis.state, dis.reject_reason AS "rejectReason"
           FROM records r
           LEFT JOIN statuses s ON s.id = r.status_id
           JOIN dev_intake_state dis ON dis.record_id = r.id
          WHERE r.id = $1`,
        [taskId],
      )).rows[0]!;
      expect(row.statusKey).toBe('cancelled');
      expect(row.data.resolution).toBe('wont_do');
      expect(row.data.rejectReason).toBe('Не будем делать: Не соответствует плану релиза');
      expect(row.state).toBe('rejected');
      expect(row.rejectReason).toBe('Не будем делать: Не соответствует плану релиза');
    });
  }, SLOW.timeout);

  it('reject с итогом и без закрытия GitLab: задача уходит во вкладку «Отклонённые» с причиной и автором', async () => {
    await runWithAccount(1, async () => {
      const taskId = await makeTask(`Уже сделанная находка ${tag}`);
      const closeGitLabIssue = vi.fn(async () => ({ synced: true, note: 'закрыто' }));

      const open = await listDevIntake({ tab: 'open', projectId }, ownerViewer);
      expect(open.items.find((i) => i.id === taskId)).toMatchObject({
        authorId: ownerViewer.userId,
        authorKind: 'person',
        labels: [],
        rejectReason: null,
      });
      expect(open.agentStats).toEqual({});

      const rejected = await rejectIntakeRecord(
        taskId,
        { reason: 'Уже сделано: см. выпуск', closeGitlab: false },
        ownerViewer,
        { closeGitLabIssue },
      );
      expect(rejected).toMatchObject({
        state: 'rejected',
        resolution: 'done',
        statusTo: 'cancelled',
        gitlabSync: { synced: false },
      });
      expect(closeGitLabIssue).not.toHaveBeenCalled();

      const list = await listDevIntake({ tab: 'rejected', projectId }, ownerViewer);
      expect(list.tab).toBe('rejected');
      expect(list.counts.rejected).toBeGreaterThanOrEqual(1);
      expect(list.items.find((i) => i.id === taskId)).toMatchObject({
        intakeState: 'rejected',
        rejectReason: 'Уже сделано: см. выпуск',
        rejectCode: 'done',
        gitlabClosed: false,
        resolution: 'done',
        duplicateHints: [],
      });

      const after = await listDevIntake({ tab: 'open', projectId }, ownerViewer);
      expect(after.items.some((i) => i.id === taskId)).toBe(false);

      // Набор проектов продукта сужает и список, и все три счётчика одинаково.
      const scoped = await listDevIntake({ tab: 'rejected', projectIds: [projectId] }, ownerViewer);
      expect(scoped.counts).toEqual(list.counts);
      expect(scoped.items.map((i) => i.id)).toEqual(list.items.map((i) => i.id));
      const empty = await listDevIntake({ tab: 'rejected', projectIds: [] }, ownerViewer);
      expect(empty.counts).toEqual({ open: 0, snoozed: 0, rejected: 0, rejectedRecent: 0 });
      expect(empty.items).toEqual([]);

      // Второй раз не отклонить: причину того, кто успел первым, не затираем.
      await expect(rejectIntakeRecord(taskId, { reasonKey: 'no_data' }, ownerViewer)).rejects.toMatchObject({ status: 409 });
    });
  }, SLOW.timeout);

  it('вернуть: задача снова в «Разборе» с прежним статусом, причина — в истории, GitLab открывается, только если закрыл его ERP', async () => {
    await runWithAccount(1, async () => {
      const taskId = await makeTask(`Отклонили зря ${tag}`);
      await pool.query(`UPDATE records SET status_id = s.id FROM statuses s, object_types ot
         WHERE records.id = $1 AND ot.id = records.object_type_id AND s.status_set_id = ot.status_set_id AND s.key = 'in_progress'`, [taskId]);
      const reopenGitLabIssue = vi.fn(async () => ({ synced: true, note: 'открыто' }));
      await expect(restoreIntakeRecord(taskId, ownerViewer, { reopenGitLabIssue })).rejects.toMatchObject({ status: 409 });

      const closeGitLabIssue = async () => ({ synced: true, note: 'закрыто' });
      await rejectIntakeRecord(taskId, { reasonKey: 'by_design', note: 'см. вики' }, ownerViewer, { closeGitLabIssue });
      expect(await restoreIntakeRecord(taskId, ownerViewer, { reopenGitLabIssue }))
        .toMatchObject({ state: 'open', statusTo: 'in_progress', gitlabSync: { synced: true } });
      expect(reopenGitLabIssue).toHaveBeenCalledTimes(1);

      const open = await listDevIntake({ tab: 'open', projectId }, ownerViewer);
      expect(open.items.find((i) => i.id === taskId)).toMatchObject({ statusKey: 'in_progress', rejectReason: null, rejectCode: null });
      const history = (await pool.query<{ text: string }>(
        `SELECT text FROM record_actions WHERE record_id = $1 AND type = 'comment' ORDER BY id`, [taskId])).rows.map((a) => a.text);
      expect(history).toEqual(['Отклонено. Причина — Не баг — так задумано: см. вики',
        'Возвращено в разбор. Было отклонено: Не баг — так задумано: см. вики']);

      // GitLab не закрывали — при возврате его не трогаем.
      await rejectIntakeRecord(taskId, { reasonKey: 'no_data', closeGitlab: false }, ownerViewer);
      expect((await restoreIntakeRecord(taskId, ownerViewer, { reopenGitLabIssue })).gitlabSync).toBeNull();
      expect(reopenGitLabIssue).toHaveBeenCalledTimes(1);
    });
  }, SLOW.timeout);

  it('«Сообщить автору»: одно уведомление с причиной, без отметки — ни одного; причины считаются по агенту', async () => {
    await runWithAccount(1, async () => {
      const agentId = Number((await pool.query<{ id: number }>(
        `INSERT INTO users (account_id, login, name, kind, role, status) VALUES (1, $1, 'Агент причин', 'agent', 'member', 'active') RETURNING id`,
        [`${tag}-reasons`],
      )).rows[0]!.id);
      createdUserIds.push(agentId);
      const ids: number[] = [];
      for (let n = 0; n < 4; n += 1) ids.push(await makeTask(`Находка ${n} ${tag}`));
      await pool.query('UPDATE records SET author_id = $2 WHERE id = ANY($1::bigint[])', [ids, agentId]);
      const told = async (id: number): Promise<string[]> => (await pool.query<{ text: string }>(
        'SELECT text FROM notifications WHERE user_id = $1 AND record_id = $2', [agentId, id])).rows.map((n) => n.text);

      const first = await rejectIntakeRecord(ids[0]!, { reasonKey: 'done', closeGitlab: false }, ownerViewer);
      expect(first.authorNotified).toBe(true);
      expect(await told(ids[0]!)).toEqual([expect.stringContaining('— Уже сделано')]);
      await rejectIntakeRecord(ids[1]!, { reasonKey: 'done', closeGitlab: false, notifyAuthor: false }, ownerViewer);
      expect(await told(ids[1]!)).toEqual([]);
      await rejectIntakeRecord(ids[2]!, { reasonKey: 'no_data', closeGitlab: false, notifyAuthor: false }, ownerViewer);
      await acceptIntakeRecord(ids[3]!, {}, ownerViewer);

      const list = await listDevIntake({ tab: 'rejected', projectId }, ownerViewer);
      expect(list.agentStats[agentId]).toEqual({ triaged: 4, accepted: 1, rejected: 3, reasons: { done: 2, no_data: 1 } });
      await pool.query('DELETE FROM notifications WHERE user_id = $1', [agentId]);
    });
  }, SLOW.timeout);

  it('права: чужую задачу не отклонить и не вернуть, даже без причины; прогон отдаёт только свои', async () => {
    await runWithAccount(1, async () => {
      const own = await makeTask(`Своя ${tag}`);
      const foreign = await makeTask(`Чужая ${tag}`);
      await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1, $2, 'assignee') ON CONFLICT DO NOTHING`, [own, dutyUserA]);
      const missing = 2_000_000_000;
      await expect(rejectIntakeRecord(missing, {}, ownerViewer)).rejects.toMatchObject({ status: 404 });
      const denied = await rejectIntakeRecord(foreign, {}, memberViewer).then(() => 0, (e: { status?: number }) => e.status);
      expect([403, 404]).toContain(denied);
      const notReturned = await restoreIntakeRecord(foreign, memberViewer).then(() => 0, (e: { status?: number }) => e.status);
      expect([403, 404]).toContain(notReturned);
      expect(await rejectableIntakeIds([own, foreign, missing], memberViewer)).toEqual([own]);
      expect(await rejectableIntakeIds([own, foreign, missing], ownerViewer)).toEqual([own, foreign]);
    });
  }, SLOW.timeout);

  it('автор подписан так же, как на доске; агент и бот GitLab — как раньше', async () => {
    await runWithAccount(1, async () => {
      const mkAuthor = async (suffix: string, name: string, surname: string, kind: string): Promise<number> => {
        const id = Number((await pool.query<{ id: number }>(
          `INSERT INTO users (account_id, login, name, surname, kind, role, status)
           VALUES (1, $1, $2, $3, $4, 'member', 'active') RETURNING id`,
          [`${tag}-${suffix}`, name, surname, kind],
        )).rows[0]!.id);
        createdUserIds.push(id);
        return id;
      };
      const person = await mkAuthor('author', 'Антон', 'Лосев', 'staff');
      const agent = await mkAuthor('author-agent', 'QA-агент', '', 'agent');
      // Этой учёткой подписаны задачи GitLab, автора которых нет в ERP.
      const bot = await integrationActor();

      const taskOf = async (title: string, authorId: number): Promise<number> => {
        const id = await makeTask(`${title} ${tag}`);
        await pool.query('UPDATE records SET author_id = $2 WHERE account_id = 1 AND id = $1', [id, authorId]);
        return id;
      };
      const byPerson = await taskOf('Подпись человека', person);
      const byAgent = await taskOf('Подпись агента', agent);
      const byBot = await taskOf('Подпись бота', bot);

      const { items } = await listDevIntake({ tab: 'open', projectId }, ownerViewer);
      const signed = (id: number): unknown => {
        const item = items.find((i) => i.id === id);
        return item && { name: item.authorName, kind: item.authorKind };
      };
      expect(signed(byPerson)).toEqual({ name: 'Антон Лосев', kind: 'person' });
      expect(signed(byAgent)).toEqual({ name: 'QA-агент', kind: 'agent' });
      expect(signed(byBot)).toEqual({ name: 'GitLab', kind: 'integration' });

      await acceptIntakeRecord(byPerson, { boardId, columnId: backlogColId, assigneeId: person }, ownerViewer);
      const card = (await boardCards(boardId, ownerViewer)).find((c) => Number(c.id) === byPerson);
      expect(card?.assignees.find((a) => Number(a.id) === person)?.name).toBe('Антон Лосев');
    });
  }, SLOW.timeout);

  it('merge-duplicate: находит дубль с %, склеивает, переносит вложения, наблюдателей и GitLab URL', async () => {
    await runWithAccount(1, async () => {
      const targetId = await makeTask(`Падает выгрузка акта сверки в PDF ${tag}`);
      const sourceId = await makeTask(`Падает выгрузка актов сверки в PDF ${tag}`);

      // Подсказка дублей должна найти targetId с высоким %.
      const hints = await listIntakeDuplicates(sourceId, ownerViewer);
      const match = hints.find((h) => h.id === targetId);
      expect(match).toBeDefined();
      expect(match!.similarityPct).toBeGreaterThanOrEqual(70);

      // Добавляем вложение, наблюдателя, связь и GitLab issue на исходный дубль.
      const attRes = await pool.query<{ id: number }>(
        `INSERT INTO record_attachments (account_id, record_id, filename, mime_type, size_bytes)
         VALUES (1, $1, 'screenshot-bug.png', 'image/png', 1024)
         RETURNING id`,
        [sourceId],
      );
      const attachmentId = Number(attRes.rows[0]!.id);

      await pool.query(
        `INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1, $2, 'auditor')
         ON CONFLICT DO NOTHING`,
        [sourceId, watcherUserId],
      );

      const sourceIssueUrl = `https://git.example.com/avateam/avateam/-/issues/99001`;
      await pool.query(
        `INSERT INTO git_issue_links (account_id, repo_path, issue_iid, record_id, web_url)
         VALUES (1, $1, 99001, $2, $3)`,
        [`avateam/${tag}`, sourceId, sourceIssueUrl],
      );

      const merged = await mergeDuplicateIntakeRecord(
        sourceId,
        { targetRecordId: targetId, reason: 'Одинаковая ошибка в отчётах' },
        ownerViewer,
      );

      expect(merged).toMatchObject({
        ok: true,
        recordId: sourceId,
        targetRecordId: targetId,
        state: 'duplicate',
        resolution: 'duplicate',
        transferredAttachments: 1,
        transferredWatchers: 1,
        sourceGitIssueUrl: sourceIssueUrl,
        statusTo: 'cancelled',
      });

      // Проверяем перенос вложения.
      const attAfter = (await pool.query<{ record_id: number }>(
        'SELECT record_id FROM record_attachments WHERE id = $1',
        [attachmentId],
      )).rows[0]!;
      expect(Number(attAfter.record_id)).toBe(targetId);

      // Проверяем перенос наблюдателя.
      const watcherAfter = (await pool.query<{ user_id: number }>(
        `SELECT user_id FROM record_assignees WHERE record_id = $1 AND user_id = $2 AND role = 'auditor'`,
        [targetId, watcherUserId],
      )).rows;
      expect(watcherAfter).toHaveLength(1);

      // Проверяем связь duplicate и _mergedIssueUrls на целевой записи.
      const dupLink = (await pool.query<{ kind: string }>(
        `SELECT kind FROM record_links WHERE from_id = $1 AND to_id = $2 AND kind = 'duplicate'`,
        [sourceId, targetId],
      )).rows;
      expect(dupLink).toHaveLength(1);

      const targetRow = (await pool.query<{ data: Record<string, unknown> }>(
        'SELECT data FROM records WHERE id = $1',
        [targetId],
      )).rows[0]!;
      expect(targetRow.data._mergedIssueUrls).toEqual([sourceIssueUrl]);

      // Проверяем комментарии на обеих записях.
      const targetComments = (await pool.query<{ text: string }>(
        `SELECT text FROM record_actions WHERE record_id = $1 AND type = 'comment'`,
        [targetId],
      )).rows.map((r) => r.text);
      expect(targetComments.some((t) => t.includes(`#${sourceId}`) && t.includes(sourceIssueUrl))).toBe(true);
    });
  }, SLOW.timeout);

  it('merge-duplicate (#732): запрещает склейку в чужое обращение до любых изменений и не добавляет участника в исполнители', async () => {
    await runWithAccount(1, async () => {
      const viewerA: Viewer = { userId: dutyUserA, role: 'member', isStaff: true };
      const viewerB: Viewer = { userId: dutyUserB, role: 'member', isStaff: true };

      // Целевое обращение T ведёт сотрудник B (dutyUserB).
      const targetTicket = await createRecord(
        {
          objectTypeKey: 'ticket',
          title: `Обращение клиента B ${tag}`,
          projectId,
          data: {},
          assigneeIds: [dutyUserB],
        },
        ownerViewer.userId,
      );
      const targetId = Number(targetTicket.id);
      createdRecordIds.push(targetId);

      // Источник S — задача, которую ведёт сотрудник A (dutyUserA), с вложением.
      const sourceId = await makeTask(`Дубль от сотрудника A ${tag}`);
      await pool.query(
        `INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1, $2, 'assignee')
         ON CONFLICT DO NOTHING`,
        [sourceId, dutyUserA],
      );
      const attRes = await pool.query<{ id: number }>(
        `INSERT INTO record_attachments (account_id, record_id, filename, mime_type, size_bytes)
         VALUES (1, $1, 'a-attachment.txt', 'text/plain', 64)
         RETURNING id`,
        [sourceId],
      );
      const attId = Number(attRes.rows[0]!.id);

      // A не имеет права склеить S в чужое обращение T (403 до любых изменений).
      await expect(
        mergeDuplicateIntakeRecord(sourceId, { targetRecordId: targetId, reason: 'Попытка склейки' }, viewerA),
      ).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/Обращение ведёт/i) });

      // Никаких побочных эффектов: A НЕ стал исполнителем T, вложение осталось на S, связь не создана, S не закрыта.
      const targetAssignees = (await pool.query<{ user_id: number }>(
        `SELECT user_id FROM record_assignees WHERE record_id = $1 AND role = 'assignee'`,
        [targetId],
      )).rows.map((r) => Number(r.user_id));
      expect(targetAssignees).toEqual([dutyUserB]);

      const attOwner = (await pool.query<{ record_id: number }>(
        'SELECT record_id FROM record_attachments WHERE id = $1',
        [attId],
      )).rows[0]!;
      expect(Number(attOwner.record_id)).toBe(sourceId);

      const dupLinks = (await pool.query(
        `SELECT 1 FROM record_links WHERE from_id = $1 AND to_id = $2`,
        [sourceId, targetId],
      )).rows;
      expect(dupLinks).toHaveLength(0);

      const sourceStatus = (await pool.query<{ key: string }>(
        `SELECT s.key FROM records r LEFT JOIN statuses s ON s.id = r.status_id WHERE r.id = $1`,
        [sourceId],
      )).rows[0]!.key;
      expect(sourceStatus).toBe('new');

      // Сам исполнитель целевого обращения B (если также ведёт S) склеить может.
      await pool.query(
        `INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1, $2, 'assignee')
         ON CONFLICT DO NOTHING`,
        [sourceId, dutyUserB],
      );
      const mergedByB = await mergeDuplicateIntakeRecord(sourceId, { targetRecordId: targetId }, viewerB);
      expect(mergedByB.ok).toBe(true);
      expect(mergedByB.transferredAttachments).toBe(1);
    });
  }, SLOW.timeout);
});
