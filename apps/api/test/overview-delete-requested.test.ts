import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { getOverview } from '../src/overview.js';
import { filterMentionsField, runReport as runReportInAccount, type ReportConfig } from '../src/reports.js';
import type { Viewer } from '../src/records.js';
import { testActorId } from './task-fixture.js';
import { withTestAccount } from './account-context.js';

const runReport = withTestAccount(runReportInAccount);

/**
 * Записи «На удаление» не показываются и не считаются в «Обзоре» (жучок №213).
 *
 * Было: сделку QA поставили «На удаление», а «Мой день» → «Мои сделки — мои»
 * продолжал её показывать и считать (счётчик 1). Плитки и пайплайн исключали
 * такие записи с жучка №211, а выборка «Моего дня» (listMyRecordsForDay) и
 * графики «Обзора» (отчёты) — нет.
 */
const SLOW = { timeout: 60000 };
const MARK = `OVDELREQ-${Date.now()}`;
const DAY = 86_400_000;

let viewer: Viewer;
let accountId: number;
const created: number[] = [];

async function insert(typeKey: 'deal' | 'task', dueAt: Date | null): Promise<number> {
  const row = (await pool.query(
    `SELECT ot.id AS type_id, s.id AS status_id FROM object_types ot
       JOIN statuses s ON s.status_set_id = ot.status_set_id
      WHERE ot.account_id = $1 AND ot.key = $2 AND s.active = true ORDER BY s.position LIMIT 1`,
    [accountId, typeKey])).rows[0];
  const id = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, status_id, title, due_at, author_id)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [accountId, row.type_id, row.status_id, `${MARK}-${typeKey}-${created.length}`, dueAt?.toISOString() ?? null, viewer.userId],
  )).rows[0].id);
  await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1, $2, 'assignee')`, [id, viewer.userId]);
  created.push(id);
  return id;
}

const markForDeletion = (id: number) =>
  pool.query('UPDATE records SET delete_requested_at = now(), delete_requested_by = $2 WHERE id = $1', [id, viewer.userId]);

const idOf = (r: unknown): number => Number((r as { id: number }).id);
const overview = () => getOverview(viewer, { period: 'week', scope: 'all', taskScope: 'mine' });

beforeAll(async () => {
  viewer = { userId: await testActorId(), role: 'owner', isStaff: true };
  accountId = Number((await pool.query('SELECT account_id FROM users WHERE id = $1', [viewer.userId])).rows[0].account_id);
}, SLOW.timeout);

afterAll(async () => {
  await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [created]);
}, SLOW.timeout);

describe('«Обзор»: записи «На удаление» не видны и не считаются', () => {
  it('«Мой день» → «Мои сделки» и «Просрочено» не показывают запись на удалении', async () => {
    const deal = await insert('deal', null);
    const task = await insert('task', new Date(Date.now() - 3 * DAY));
    let data = await overview();
    // Свежая запись — первая в выборке (ORDER BY id DESC / due_at), лимит её не отрежет.
    expect(data.myDay.myDeals.map(idOf)).toContain(deal);
    expect(data.myDay.overdueTasks.map(idOf)).toContain(task);

    await markForDeletion(deal);
    await markForDeletion(task);
    data = await overview();
    expect(data.myDay.myDeals.map(idOf)).not.toContain(deal);
    expect(data.myDay.overdueTasks.map(idOf)).not.toContain(task);
  }, SLOW.timeout);

  it('графики (отчёты) не считают запись на удалении, если фильтр не просит именно их', async () => {
    const byMark = { logic: 'AND', items: [{ field: 'title', op: 'contains', value: `${MARK}-deal-graph` }] };
    const cfg = (filter: unknown): ReportConfig => ({
      objectTypeKey: 'deal', dimension: { kind: 'status' }, metric: { kind: 'count' }, chartType: 'bar', filter,
    });
    const id = Number((await pool.query(
      `INSERT INTO records (account_id, object_type_id, title, author_id)
       SELECT $1, ot.id, $2, $3 FROM object_types ot WHERE ot.account_id = $1 AND ot.key = 'deal' RETURNING id`,
      [accountId, `${MARK}-deal-graph`, viewer.userId])).rows[0].id);
    created.push(id);
    expect((await runReport(cfg(byMark), viewer)).total).toBe(1);

    await markForDeletion(id);
    expect((await runReport(cfg(byMark), viewer)).total).toBe(0);

    // Отчёт «что стоит на удалении» по-прежнему видит такие записи.
    const onlyMarked = { ...byMark, items: [...byMark.items, { field: 'deleteRequestedAt', op: 'not_null' }] };
    expect((await runReport(cfg(onlyMarked), viewer)).total).toBe(1);
  }, SLOW.timeout);
});

describe('filterMentionsField', () => {
  it('находит поле и во вложенной группе', () => {
    expect(filterMentionsField(null, 'deleteRequestedAt')).toBe(false);
    expect(filterMentionsField({ logic: 'AND', items: [{ field: 'title' }] }, 'deleteRequestedAt')).toBe(false);
    expect(filterMentionsField({ logic: 'OR', items: [{ logic: 'AND', items: [{ field: 'deleteRequestedAt' }] }] }, 'deleteRequestedAt')).toBe(true);
  });
});
