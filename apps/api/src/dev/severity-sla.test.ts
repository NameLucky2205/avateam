// Тесты SLA по серьёзности задач (GitLab #333):
// чистая математика рабочих дней + оценка риска + интеграция на реальной PostgreSQL.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import {
  createRecord,
  setStatus,
  updateRecord,
  updateRecordWithoutResult,
  type Viewer,
} from '../records.js';
import { EVENT_MAP } from '../workflows/triggers.js';
import { boardCards, createBoard, moveRecord } from './boards.js';
import {
  computeSeveritySlaDeadline,
  evaluateSeveritySlaRisk,
  normalizeSeverity,
  normalizeSlaSeverity,
} from './severity-sla.js';
import {
  formatSeveritySlaBreachText,
  formatSeveritySlaWarningText,
  runSeveritySlaTick,
} from './severity-sla-worker.js';

const SLOW = { timeout: 60_000 };

describe('GitLab #333: чистый расчёт дедлайна SLA по рабочим дням (Пн–Пт)', () => {
  it('P0 добавляет 1 рабочий день (24 рабочих часа), пропуская выходные', () => {
    // Пн 2026-12-07 15:00 Asia/Yakutsk (+09:00) → Вт 2026-12-08 15:00 +09:00
    const mon = new Date('2026-12-07T15:00:00+09:00');
    const monDue = computeSeveritySlaDeadline('P0', mon, 'Asia/Yakutsk');
    expect(monDue?.toISOString()).toBe(new Date('2026-12-08T15:00:00+09:00').toISOString());

    // Пт 2026-12-11 15:00 +09:00 → Пн 2026-12-14 15:00 +09:00
    const fri = new Date('2026-12-11T15:00:00+09:00');
    const friDue = computeSeveritySlaDeadline('P0', fri, 'Asia/Yakutsk');
    expect(friDue?.toISOString()).toBe(new Date('2026-12-14T15:00:00+09:00').toISOString());

    // Сб 2026-12-12 18:30 +09:00 → старт Пн 00:00 + 24 ч = Вт 2026-12-15 00:00 +09:00
    const sat = new Date('2026-12-12T18:30:00+09:00');
    const satDue = computeSeveritySlaDeadline('P0', sat, 'Asia/Yakutsk');
    expect(satDue?.toISOString()).toBe(new Date('2026-12-15T00:00:00+09:00').toISOString());

    // Вс 2026-12-13 09:15 +09:00 → старт Пн 00:00 + 24 ч = Вт 2026-12-15 00:00 +09:00
    const sun = new Date('2026-12-13T09:15:00+09:00');
    const sunDue = computeSeveritySlaDeadline('P0', sun, 'Asia/Yakutsk');
    expect(sunDue?.toISOString()).toBe(new Date('2026-12-15T00:00:00+09:00').toISOString());
  });

  it('P1 добавляет 5 рабочих дней (1 рабочая неделя Пн–Пт)', () => {
    // Пн 2026-12-07 10:00 +09:00 → следующий Пн 2026-12-14 10:00 +09:00
    const mon = new Date('2026-12-07T10:00:00+09:00');
    const monDue = computeSeveritySlaDeadline('P1', mon, 'Asia/Yakutsk');
    expect(monDue?.toISOString()).toBe(new Date('2026-12-14T10:00:00+09:00').toISOString());

    // Ср 2026-12-09 14:20 +09:00 → следующая Ср 2026-12-16 14:20 +09:00
    const wed = new Date('2026-12-09T14:20:00+09:00');
    const wedDue = computeSeveritySlaDeadline('P1', wed, 'Asia/Yakutsk');
    expect(wedDue?.toISOString()).toBe(new Date('2026-12-16T14:20:00+09:00').toISOString());

    // Сб 2026-12-12 11:00 +09:00 → Пн 14.12 00:00 + 5 раб. дн. = Пн 21.12 00:00 +09:00
    const sat = new Date('2026-12-12T11:00:00+09:00');
    const satDue = computeSeveritySlaDeadline('P1', sat, 'Asia/Yakutsk');
    expect(satDue?.toISOString()).toBe(new Date('2026-12-21T00:00:00+09:00').toISOString());
  });

  it('учитывает часовой пояс на границе суток Пт/Сб', () => {
    // 2026-12-11T20:00:00Z = Пт 20:00 в UTC, но уже Сб 05:00 в Asia/Yakutsk (+09:00)
    const instant = new Date('2026-12-11T20:00:00Z');
    expect(computeSeveritySlaDeadline('P0', instant, 'UTC')?.toISOString())
      .toBe('2026-12-14T20:00:00.000Z');
    expect(computeSeveritySlaDeadline('P0', instant, 'Asia/Yakutsk')?.toISOString())
      .toBe(new Date('2026-12-15T00:00:00+09:00').toISOString());
  });

  it('P2, P3, пустые и некорректные значения возвращают null', () => {
    const now = new Date('2026-12-08T10:00:00Z');
    expect(computeSeveritySlaDeadline('P2', now)).toBeNull();
    expect(computeSeveritySlaDeadline('P3', now)).toBeNull();
    expect(computeSeveritySlaDeadline(null, now)).toBeNull();
    expect(computeSeveritySlaDeadline(undefined, now)).toBeNull();
    expect(computeSeveritySlaDeadline('invalid', now)).toBeNull();
    expect(normalizeSeverity(' p1 ')).toBe('P1');
    expect(normalizeSlaSeverity('P2')).toBeNull();
  });
});

describe('GitLab #333: оценка риска SLA (evaluateSeveritySlaRisk)', () => {
  const now = new Date('2026-12-10T12:00:00Z');

  it('различает низкий, высокий риск и нарушение для открытых P0 и P1', () => {
    // P0: осталось 12 ч → в норме
    expect(evaluateSeveritySlaRisk({
      severity: 'P0',
      createdAt: '2026-12-10T00:00:00Z',
      deadlineAt: '2026-12-11T00:00:00Z',
      now,
    })).toMatchObject({ level: 'low', label: 'SLA в норме' });

    // P0: осталось 5 ч (<= 6 ч / >= 75% окна) → SLA риск
    expect(evaluateSeveritySlaRisk({
      severity: 'P0',
      createdAt: '2026-12-09T17:00:00Z',
      deadlineAt: '2026-12-10T17:00:00Z',
      now,
    })).toMatchObject({ level: 'high', label: 'SLA риск' });

    // P1: осталось 36 ч → в норме
    expect(evaluateSeveritySlaRisk({
      severity: 'P1',
      deadlineAt: '2026-12-12T00:00:00Z',
      now,
    })).toMatchObject({ level: 'low', label: 'SLA в норме' });

    // P1: осталось 20 ч (<= 24 ч) → SLA риск
    expect(evaluateSeveritySlaRisk({
      severity: 'P1',
      deadlineAt: '2026-12-11T08:00:00Z',
      now,
    })).toMatchObject({ level: 'high', label: 'SLA риск' });

    // Просрочено → SLA нарушен
    const breached = evaluateSeveritySlaRisk({
      severity: 'P0',
      deadlineAt: '2026-12-10T10:00:00Z',
      now,
    });
    expect(breached.level).toBe('breached');
    expect(breached.label).toBe('SLA нарушен');
    expect(breached.remainingMs).toBeLessThan(0);

    // P2/P3 → без SLA
    expect(evaluateSeveritySlaRisk({
      severity: 'P2',
      deadlineAt: '2026-12-10T10:00:00Z',
      now,
    })).toEqual({ level: 'none', label: '', remainingMs: null });
  });

  it('возвращает итог закрытой задачи (успел / не успел)', () => {
    expect(evaluateSeveritySlaRisk({
      severity: 'P0',
      isClosed: true,
      slaOutcome: 'met',
      now,
    })).toEqual({ level: 'met', label: 'SLA: успел', remainingMs: null });

    expect(evaluateSeveritySlaRisk({
      severity: 'P1',
      isClosed: true,
      slaOutcome: 'breached',
      now,
    })).toEqual({ level: 'breached', label: 'SLA: не успел', remainingMs: null });

    expect(evaluateSeveritySlaRisk({
      severity: 'P0',
      isClosed: true,
      slaOutcome: null,
      now,
    })).toEqual({ level: 'none', label: '', remainingMs: null });
  });

  it('форматирует тексты предупреждения и нарушения SLA', () => {
    expect(formatSeveritySlaWarningText('P1', 61234, 'Упал экспорт'))
      .toContain('Напоминание SLA (P1): до срока задачи AVA-61234 осталось меньше 24 ч');
    expect(formatSeveritySlaBreachText('P0', 61234, 'Лежит прод'))
      .toContain('Нарушен SLA (P0) по задаче AVA-61234');
  });
});

describe('GitLab #333: интеграция на реальной PostgreSQL (auto-dueAt, закрытие, воркер и workflow)', () => {
  const tag = `sla-333-${Date.now()}`;
  const createdRecordIds: number[] = [];
  const createdBoardIds: number[] = [];
  const createdUserIds: number[] = [];
  let ownerViewer: Viewer;
  let assigneeId: number;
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

      const userRes = await pool.query<{ id: number }>(
        `INSERT INTO users (account_id, login, name, role, status)
         VALUES (1, $1, $2, 'member', 'active')
         RETURNING id`,
        [`${tag}-dev`, 'Разработчик SLA'],
      );
      assigneeId = Number(userRes.rows[0]!.id);
      createdUserIds.push(assigneeId);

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
      if (createdRecordIds.length > 0) {
        await pool.query('DELETE FROM dev_severity_sla_notices WHERE account_id = 1 AND record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM notifications WHERE account_id = 1 AND record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query(
          `DELETE FROM outbox WHERE event_id IN (
             SELECT id FROM domain_events WHERE account_id = 1 AND aggregate_id = ANY($1::bigint[])
           )`,
          [createdRecordIds],
        );
        await pool.query('DELETE FROM domain_events WHERE account_id = 1 AND aggregate_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_locations WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_assignees WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [createdRecordIds]);
      }
      if (createdBoardIds.length > 0) {
        await pool.query('DELETE FROM boards WHERE id = ANY($1::bigint[])', [createdBoardIds]);
      }
      if (createdUserIds.length > 0) {
        await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [createdUserIds]);
      }
    });
  }, SLOW.timeout);

  it('автоматически ставит dueAt и slaDeadlineAt при создании и обновлении P0/P1 и не затирает ручной dueAt', async () => {
    await runWithAccount(1, async () => {
      // 1) Создание P0 без dueAt → dueAt и slaDeadlineAt выставлены автоматически
      const p0 = await createRecord(
        {
          objectTypeKey: 'task',
          title: `Критичный баг P0 ${tag}`,
          projectId,
          assigneeIds: [assigneeId],
          data: { _dev: true, severity: 'P0' },
        },
        ownerViewer.userId,
      );
      createdRecordIds.push(Number(p0.id));
      expect(p0.dueAt).toBeTruthy();
      expect(p0.data?.slaDeadlineAt).toBeTruthy();
      expect(p0.data?.slaSeverity).toBe('P0');
      expect(new Date(p0.dueAt!).toISOString()).toBe(new Date(String(p0.data.slaDeadlineAt)).toISOString());

      // 2) Создание P2 без dueAt (dev task) → dueAt не выставляется
      const p2 = await createRecord(
        {
          objectTypeKey: 'task',
          title: `Обычная задача P2 ${tag}`,
          projectId,
          assigneeIds: [assigneeId],
          data: { _dev: true, severity: 'P2' },
        },
        ownerViewer.userId,
      );
      createdRecordIds.push(Number(p2.id));
      expect(p2.dueAt).toBeNull();
      expect(p2.data?.slaDeadlineAt).toBeUndefined();

      // 3) Обновление P2 → P1 без dueAt (updateRecord) → автоматически ставит dueAt и slaDeadlineAt
      const upgraded = await updateRecord(
        Number(p2.id),
        { data: { severity: 'P1' } },
        ownerViewer.userId,
      );
      expect(upgraded.dueAt).toBeTruthy();
      expect(upgraded.data?.slaDeadlineAt).toBeTruthy();
      expect(upgraded.data?.slaSeverity).toBe('P1');

      // 4) Задача с ручным dueAt: при смене severity → P0 через updateRecordWithoutResult ручной dueAt сохраняется!
      const manualDue = '2027-03-15T12:00:00.000Z';
      const manualTask = await createRecord(
        {
          objectTypeKey: 'task',
          title: `Ручной срок ${tag}`,
          projectId,
          assigneeIds: [assigneeId],
          dueAt: manualDue,
          data: { _dev: true, severity: 'P2' },
        },
        ownerViewer.userId,
      );
      createdRecordIds.push(Number(manualTask.id));
      await updateRecordWithoutResult(
        Number(manualTask.id),
        { data: { severity: 'P0' } },
        ownerViewer.userId,
      );
      const afterManual = (await pool.query<{ dueAt: Date | null; data: Record<string, unknown> }>(
        'SELECT due_at AS "dueAt", data FROM records WHERE id = $1',
        [manualTask.id],
      )).rows[0]!;
      expect(afterManual.dueAt?.toISOString()).toBe(manualDue);
      expect(afterManual.data.slaDeadlineAt).toBeTruthy();
      expect(afterManual.data.slaSeverity).toBe('P0');

      // 5) boardCards отдаёт severity, slaDeadlineAt, createdAt
      await moveRecord(Number(p0.id), backlogColId, ownerViewer.userId, undefined, undefined, ownerViewer);
      const cards = await boardCards(boardId, ownerViewer);
      const card = cards.find((c) => Number(c.id) === Number(p0.id));
      expect(card).toBeDefined();
      expect(card?.severity).toBe('P0');
      expect(card?.slaDeadlineAt).toBeTruthy();
      expect(card?.createdAt).toBeTruthy();
    });
  }, SLOW.timeout);

  it('фиксирует slaOutcome = met / breached при закрытии и очищает при возврате в работу', async () => {
    await runWithAccount(1, async () => {
      // Успел закрыть: дедлайн в будущем
      const futureDeadline = new Date(Date.now() + 48 * 3600_000).toISOString();
      const metTask = await createRecord(
        {
          objectTypeKey: 'task',
          title: `Закрыта в срок ${tag}`,
          projectId,
          assigneeIds: [assigneeId],
          dueAt: futureDeadline,
          data: { _dev: true, severity: 'P1', slaDeadlineAt: futureDeadline },
        },
        ownerViewer.userId,
      );
      createdRecordIds.push(Number(metTask.id));

      const closedMet = await setStatus(Number(metTask.id), 'done', ownerViewer.userId, { silent: true });
      expect(closedMet.data?.slaOutcome).toBe('met');
      expect(closedMet.data?.slaClosedAt).toBeTruthy();

      // Возврат в работу очищает slaOutcome и slaClosedAt
      const reopened = await setStatus(Number(metTask.id), 'in_progress', ownerViewer.userId, { silent: true, returnReason: 'not_working' });
      expect(reopened.data?.slaOutcome).toBeUndefined();
      expect(reopened.data?.slaClosedAt).toBeUndefined();

      // Не успел закрыть: дедлайн в прошлом
      const pastDeadline = new Date(Date.now() - 4 * 3600_000).toISOString();
      const breachedTask = await createRecord(
        {
          objectTypeKey: 'task',
          title: `Закрыта с просрочкой ${tag}`,
          projectId,
          assigneeIds: [assigneeId],
          dueAt: pastDeadline,
          data: { _dev: true, severity: 'P0', slaDeadlineAt: pastDeadline },
        },
        ownerViewer.userId,
      );
      createdRecordIds.push(Number(breachedTask.id));

      const closedBreached = await setStatus(Number(breachedTask.id), 'done', ownerViewer.userId, { silent: true });
      expect(closedBreached.data?.slaOutcome).toBe('breached');
      expect(closedBreached.data?.slaClosedAt).toBeTruthy();
    });
  }, SLOW.timeout);

  it('runSeveritySlaTick шлёт предупреждение за 24 ч, уведомление о просрочке и событие record.sla_breached идемпотентно', async () => {
    await runWithAccount(1, async () => {
      const refNow = new Date('2026-12-15T12:00:00.000Z');
      // Задача 1: до дедлайна 12 ч (должно уйти sla_warning)
      const warnDeadline = new Date(refNow.getTime() + 12 * 3600_000).toISOString();
      const warnTask = await createRecord(
        {
          objectTypeKey: 'task',
          title: `Скоро срок P1 ${tag}`,
          projectId,
          assigneeIds: [assigneeId],
          dueAt: warnDeadline,
          data: { _dev: true, severity: 'P1', slaDeadlineAt: warnDeadline },
        },
        ownerViewer.userId,
      );
      const warnId = Number(warnTask.id);
      createdRecordIds.push(warnId);

      // Задача 2: дедлайн прошёл 2 ч назад (должно уйти sla_breached + domain_event record.sla_breached)
      const breachDeadline = new Date(refNow.getTime() - 2 * 3600_000).toISOString();
      const breachTask = await createRecord(
        {
          objectTypeKey: 'task',
          title: `Просрочен P0 ${tag}`,
          projectId,
          assigneeIds: [assigneeId],
          dueAt: breachDeadline,
          data: { _dev: true, severity: 'P0', slaDeadlineAt: breachDeadline },
        },
        ownerViewer.userId,
      );
      const breachId = Number(breachTask.id);
      createdRecordIds.push(breachId);

      // Первый прогон тика
      const first = await runSeveritySlaTick(refNow);
      expect(first.accountsChecked).toBeGreaterThanOrEqual(1);
      expect(first.remindersSent).toBeGreaterThanOrEqual(1);
      expect(first.breachesNotified).toBeGreaterThanOrEqual(1);

      // Проверяем уведомления в notifications
      const warnNotifs = (await pool.query<{ type: string; text: string }>(
        `SELECT type, text FROM notifications
          WHERE account_id = 1 AND user_id = $1 AND record_id = $2 AND type = 'sla_warning'`,
        [assigneeId, warnId],
      )).rows;
      expect(warnNotifs).toHaveLength(1);
      expect(warnNotifs[0]!.text).toContain(`Напоминание SLA (P1): до срока задачи AVA-${warnId} осталось меньше 24 ч`);

      const breachNotifs = (await pool.query<{ type: string; text: string }>(
        `SELECT type, text FROM notifications
          WHERE account_id = 1 AND user_id = $1 AND record_id = $2 AND type = 'sla_breached'`,
        [assigneeId, breachId],
      )).rows;
      expect(breachNotifs).toHaveLength(1);
      expect(breachNotifs[0]!.text).toContain(`Нарушен SLA (P0) по задаче AVA-${breachId}`);

      // Проверяем доменное событие для workflow-триггера sla_breached
      expect(EVENT_MAP['record.sla_breached']).toBe('sla_breached');
      const events = (await pool.query<{ type: string; payload: Record<string, unknown> }>(
        `SELECT type, payload FROM domain_events
          WHERE account_id = 1 AND aggregate_id = $1 AND type = 'record.sla_breached'`,
        [breachId],
      )).rows;
      expect(events).toHaveLength(1);
      expect(events[0]!.payload).toMatchObject({
        recordId: breachId,
        objectTypeKey: 'task',
        severity: 'P0',
        source: 'severity_sla',
      });

      // Проверяем таблицу дедупликации dev_severity_sla_notices
      const notices = (await pool.query<{
        recordId: number;
        reminder24hSentAt: Date | null;
        breachNotifiedAt: Date | null;
      }>(
        `SELECT record_id AS "recordId",
                reminder_24h_sent_at AS "reminder24hSentAt",
                breach_notified_at AS "breachNotifiedAt"
           FROM dev_severity_sla_notices
          WHERE account_id = 1 AND record_id = ANY($1::bigint[])`,
        [[warnId, breachId]],
      )).rows;
      expect(notices.find((n) => Number(n.recordId) === warnId)?.reminder24hSentAt).toBeTruthy();
      expect(notices.find((n) => Number(n.recordId) === breachId)?.breachNotifiedAt).toBeTruthy();

      // Повторный прогон с тем же временем — дубликатов нет!
      await runSeveritySlaTick(refNow);
      const warnCountAfter = (await pool.query<{ c: number }>(
        `SELECT count(*)::int AS c FROM notifications
          WHERE account_id = 1 AND user_id = $1 AND record_id = $2 AND type = 'sla_warning'`,
        [assigneeId, warnId],
      )).rows[0]!.c;
      const breachCountAfter = (await pool.query<{ c: number }>(
        `SELECT count(*)::int AS c FROM notifications
          WHERE account_id = 1 AND user_id = $1 AND record_id = $2 AND type = 'sla_breached'`,
        [assigneeId, breachId],
      )).rows[0]!.c;
      const eventCountAfter = (await pool.query<{ c: number }>(
        `SELECT count(*)::int AS c FROM domain_events
          WHERE account_id = 1 AND aggregate_id = $1 AND type = 'record.sla_breached'`,
        [breachId],
      )).rows[0]!.c;

      expect(warnCountAfter).toBe(1);
      expect(breachCountAfter).toBe(1);
      expect(eventCountAfter).toBe(1);
    });
  }, SLOW.timeout);
});
