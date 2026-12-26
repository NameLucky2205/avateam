import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { runReport as runReportInAccount, type ReportConfig } from '../src/reports.js';
import { drillDownRecords as drillDownRecordsInAccount } from '../src/reports-drill.js';
import type { Viewer } from '../src/records.js';
import { testActorId } from './task-fixture.js';
import { withTestAccount } from './account-context.js';

const runReport = withTestAccount(runReportInAccount);
const drillDownRecords = withTestAccount(drillDownRecordsInAccount);

/**
 * Записи «На удаление» в конструкторе отчётов (GitLab #94).
 *
 * Конструктор считал 122 сделки против 118 в воронке: сделки, которые уже
 * попросили удалить (records.delete_requested_at, 0175), входили в количество,
 * в CSV и в виджет Обзора «Продажи по времени» — он идёт через тот же отчёт.
 * Детализация ячейки обязана совпадать с числом в ней.
 */
const MARK = `RDEL-${Date.now()}`;
const SLOW = { timeout: 60000 };

let viewer: Viewer;
let objectTypeId: number;
let accountId: number;

async function record(title: string, amount: number, deleteRequested: boolean): Promise<void> {
  await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, data, created_at, delete_requested_at)
     VALUES ($1, $2, $3, $4::jsonb, '2031-03-10T12:00:00Z', $5)`,
    [accountId, objectTypeId, title, JSON.stringify({ amount }), deleteRequested ? new Date().toISOString() : null]
  );
}

const sumByDay: ReportConfig = {
  objectTypeKey: 'task',
  dimension: { kind: 'date', dateGranularity: 'day' },
  metric: { kind: 'sum', fieldKey: 'amount' },
  chartType: 'line',
};

// Окно 2031 года отсекает остальные данные аккаунта; срез «все» — записи без исполнителя.
const period = { dateFrom: '2031-03-01T00:00:00.000Z', dateTo: '2031-04-01T00:00:00.000Z', taskScope: 'all' as const };

beforeAll(async () => {
  viewer = { userId: await testActorId(), role: 'owner', isStaff: true };
  const row = (await pool.query(
    `SELECT ot.id, ot.account_id AS "accountId" FROM object_types ot WHERE ot.key = 'task' LIMIT 1`
  )).rows[0] as { id: number; accountId: number };
  objectTypeId = row.id;
  accountId = row.accountId;
  await record(`${MARK}-живая-1`, 100, false);
  await record(`${MARK}-живая-2`, 1, false);
  await record(`${MARK}-на-удаление`, 7_654_321, true);
}, 60000);

afterAll(async () => {
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
});

describe('отчёт не считает записи «На удаление»', () => {
  it('количество — без помеченных', SLOW, async () => {
    const res = await runReport({ ...sumByDay, metric: { kind: 'count' } }, viewer, period);
    expect(res.total).toBe(2);
  });

  it('сумма по времени — без помеченных (виджет «Продажи по времени»)', SLOW, async () => {
    const res = await runReport(sumByDay, viewer, period);
    expect(res.total).toBe(101);
    expect(Math.max(...res.rows.map((r) => Number(r.value)))).toBe(101);
  });

  it('детализация совпадает с числом', SLOW, async () => {
    const drill = await drillDownRecords({ ...sumByDay, metric: { kind: 'count' } }, viewer, period, null, null);
    expect(drill.total).toBe(2);
  });
});
