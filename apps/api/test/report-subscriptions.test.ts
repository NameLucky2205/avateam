import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createReport, type ReportConfig } from '../src/reports.js';
import {
  createSubscription, listSubscriptions, setSubscriptionActive, deleteSubscription,
  tickReportSubscriptions,
} from '../src/report-subscriptions.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * Рассылка отчётов по расписанию.
 *
 * Главное — планирование: расписание продвигается ДО отправки (claim-first),
 * иначе упавшая отправка оставила бы next_run_at в прошлом и подписка молотила
 * бы в каждом тике. И ошибка обязана оставаться в строке: без неё подписка
 * молча не работает, а человек узнаёт об этом по отсутствию письма.
 */
const MARK = `SUB-${Date.now()}`;
let acc: number;
let actorId: number;
let reportId: number;

const cfg: ReportConfig = {
  objectTypeKey: 'task',
  dimension: { kind: 'status' },
  metric: { kind: 'count' },
  chartType: 'table',
  filter: { logic: 'AND', items: [{ field: 'title', op: 'contains', value: MARK }] },
};

/** Строка подписки напрямую — планирование проверяем по колонкам. */
async function rowOf(id: number): Promise<{
  next_run_at: Date; last_run_at: Date | null; last_error: string | null;
} | undefined> {
  return (await pool.query(
    'SELECT next_run_at, last_run_at, last_error FROM report_subscriptions WHERE id=$1', [id]
  )).rows[0];
}

/** Сдвинуть срок подписки в прошлое, чтобы свип её увидел. */
async function makeDue(id: number): Promise<void> {
  await pool.query(
    `UPDATE report_subscriptions SET next_run_at = now() - interval '1 minute' WHERE id=$1`, [id]
  );
}

async function outboxCount(): Promise<number> {
  const r = await pool.query(
    `SELECT count(*)::int AS n FROM email_messages WHERE subject = $1`, [`Отчёт: ${MARK}-отчёт`]
  );
  return Number(r.rows[0].n);
}

beforeAll(async () => {
  acc = await accountId();
  actorId = await testActorId();
  await createTestTask(`${MARK}-1`);
  await createTestTask(`${MARK}-2`);
  reportId = (await createReport(`${MARK}-отчёт`, cfg, actorId)).id;
});

afterAll(async () => {
  await pool.query(`DELETE FROM email_messages WHERE subject LIKE $1 || '%'`, ['Отчёт: ' + MARK]);
  await pool.query(`DELETE FROM reports WHERE name LIKE $1 || '%'`, [MARK]);
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
});

async function subscribe(): Promise<number> {
  const sub = await createSubscription({
    reportId,
    recipients: ['boss@example.com'],
    schedule: { freq: 'daily', interval: 1 },
  }, actorId);
  return sub.id;
}

describe('подписки: управление', () => {
  it('подписка на чужой/несуществующий отчёт — 404, а не тихое создание', async () => {
    let status: number | undefined;
    try {
      await createSubscription({
        reportId: 2_000_000_000,
        recipients: ['x@example.com'],
        schedule: { freq: 'daily', interval: 1 },
      }, actorId);
    } catch (e) { status = (e as { status?: number }).status; }
    expect(status).toBe(404);
  });

  it('в списке видна с названием отчёта и расписанием', async () => {
    const id = await subscribe();
    const found = (await listSubscriptions()).find((s) => s.id === id);
    expect(found?.reportName).toBe(`${MARK}-отчёт`);
    expect(found?.recipients).toEqual(['boss@example.com']);
    expect(found?.schedule).toEqual({ freq: 'daily', interval: 1 });
    expect(found?.isActive).toBe(true);
    await deleteSubscription(id);
  });

  it('выключенная подписка не попадает в свип', async () => {
    const id = await subscribe();
    await setSubscriptionActive(id, false);
    await makeDue(id);
    const before = await rowOf(id);

    await tickReportSubscriptions();

    const after = await rowOf(id);
    expect(after?.next_run_at).toEqual(before?.next_run_at); // срок не двигали
    expect(after?.last_run_at).toBeNull();
    await deleteSubscription(id);
  });

  it('удаление отчёта уносит подписки на него (каскад)', async () => {
    const id = await subscribe();
    const tmp = (await createReport(`${MARK}-времянка`, cfg, actorId)).id;
    const tmpSub = await createSubscription({
      reportId: tmp, recipients: ['x@example.com'], schedule: { freq: 'daily', interval: 1 },
    }, actorId);

    await pool.query('DELETE FROM reports WHERE id=$1', [tmp]);

    expect(await rowOf(tmpSub.id)).toBeUndefined();
    expect(await rowOf(id)).toBeDefined(); // соседняя подписка цела
    await deleteSubscription(id);
  });
});

describe('подписки: свип', () => {
  it('срок продвигается и письмо уходит в очередь', async () => {
    const id = await subscribe();
    await makeDue(id);
    const before = await outboxCount();

    await tickReportSubscriptions();

    const row = await rowOf(id);
    expect(row?.last_run_at).not.toBeNull();
    expect(new Date(row!.next_run_at).getTime()).toBeGreaterThan(Date.now()); // срок в будущем
    expect(row?.last_error).toBeNull();
    expect(await outboxCount()).toBe(before + 1);
    await deleteSubscription(id);
  });

  it('повторный тик сразу после отправки ничего не делает', async () => {
    const id = await subscribe();
    await makeDue(id);
    await tickReportSubscriptions();
    const afterFirst = await outboxCount();

    await tickReportSubscriptions();   // срок уже в будущем

    expect(await outboxCount()).toBe(afterFirst);
    await deleteSubscription(id);
  });

  it('упавшая отправка: ошибка сохраняется, срок всё равно продвинут', async () => {
    const id = await subscribe();
    // Автора убираем — доставка не сможет определить видимость записей.
    await pool.query('UPDATE report_subscriptions SET created_by = NULL WHERE id=$1', [id]);
    await makeDue(id);

    await tickReportSubscriptions();

    const row = await rowOf(id);
    expect(row?.last_error).toContain('Автор подписки удалён');
    expect(new Date(row!.next_run_at).getTime()).toBeGreaterThan(Date.now());
    await deleteSubscription(id);
  });
});
