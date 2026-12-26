import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountTimezone } from '../src/metamodel.js';
import { getOverview, getOverviewRecords, type OverviewData } from '../src/overview.js';
import { getFunnel, type Viewer } from '../src/records.js';
import { zonedDayStart } from '@avateam/shared';
import { testActorId } from './task-fixture.js';

/**
 * «Обзор»: плитки — снимок на момент, сравнение — с тем же моментом период
 * назад (жучки №115, №170).
 *
 * Было: «Пайплайн 0 ₽» при открытых сделках с суммами (считались только
 * созданные за период, «1 500 000» не разбиралось), «Срок сегодня 1» за
 * выполненную задачу при «Мой день — свободно», «прошлое» значение не видело
 * закрытых за период записей.
 */
const SLOW = { timeout: 60000 };
const MARK = `OVSNAP-${Date.now()}`;
const DAY = 86_400_000;

let viewer: Viewer;
let accountId: number;
const created: number[] = [];

async function statusOf(typeKey: string, active: boolean): Promise<{ typeId: number; statusId: number }> {
  const row = (await pool.query(
    `SELECT ot.id AS type_id, s.id AS status_id FROM object_types ot
       JOIN statuses s ON s.status_set_id = ot.status_set_id
      WHERE ot.account_id = $1 AND ot.key = $2 AND s.active = $3 ORDER BY s.position LIMIT 1`,
    [accountId, typeKey, active])).rows[0];
  return { typeId: Number(row.type_id), statusId: Number(row.status_id) };
}

async function insert(typeKey: string, active: boolean, patch: { amount?: string; dueAt?: Date; createdDaysAgo: number }): Promise<number> {
  const { typeId, statusId } = await statusOf(typeKey, active);
  const id = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, status_id, title, data, due_at, created_at, author_id)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, now() - make_interval(days => $7), $8) RETURNING id`,
    [accountId, typeId, statusId, `${MARK}-${created.length}`, JSON.stringify(patch.amount ? { amount: patch.amount } : {}),
      patch.dueAt?.toISOString() ?? null, patch.createdDaysAgo, viewer.userId])).rows[0].id);
  await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1, $2, 'assignee')`, [id, viewer.userId]);
  created.push(id);
  return id;
}

const kpi = (data: OverviewData, key: string) => data.kpis.find((k) => k.key === key)!;
const overview = () => getOverview(viewer, { period: 'week', scope: 'mine', taskScope: 'mine' });

let isolatedUserId = 0;
let isolatedTeamId = 0;

beforeAll(async () => {
  const baseActor = await testActorId();
  accountId = Number((await pool.query('SELECT account_id FROM users WHERE id = $1', [baseActor])).rows[0].account_id);
  isolatedUserId = Number((await pool.query(
    `INSERT INTO users (account_id, login, name, role) VALUES ($1, $2, 'OVSNAP Tester', 'owner') RETURNING id`,
    [accountId, `ovsnap-${Date.now()}`],
  )).rows[0].id);
  viewer = { userId: isolatedUserId, role: 'owner', isStaff: true };
}, SLOW.timeout);

afterAll(async () => {
  if (created.length) {
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [created]);
  }
  if (isolatedTeamId) await pool.query('DELETE FROM teams WHERE id=$1', [isolatedTeamId]);
  if (isolatedUserId) {
    await pool.query('UPDATE domain_events SET actor_id = NULL WHERE actor_id = $1', [isolatedUserId]);
    await pool.query('DELETE FROM users WHERE id = $1', [isolatedUserId]);
  }
}, SLOW.timeout);

describe('«Обзор»: снимок на момент', () => {
  it('пайплайн — все открытые сделки, сумма «1 500 000» разбирается', async () => {
    const before = kpi(await overview(), 'pipeline');
    await insert('deal', true, { amount: '1 500 000', createdDaysAgo: 400 });
    const after = kpi(await overview(), 'pipeline');
    expect((after.value ?? 0) - (before.value ?? 0)).toBe(1_500_000);
    expect(after.note).toMatch(/открыт/);
  }, SLOW.timeout);

  it('сделка, закрытая вчера, неделю назад была в пайплайне', async () => {
    const before = kpi(await overview(), 'pipeline');
    const id = await insert('deal', false, { amount: '200', createdDaysAgo: 30 });
    await pool.query(`INSERT INTO record_actions (record_id, author_id, type, payload, created_at)
      VALUES ($1, $2, 'status_change', '{}'::jsonb, now() - interval '1 day')`, [id, viewer.userId]);
    const after = kpi(await overview(), 'pipeline');
    expect(after.value).toBe(before.value);
    expect((after.prevValue ?? 0) - (before.prevValue ?? 0)).toBe(200);
  }, SLOW.timeout);

  it('«Срок сегодня» не считает выполненную задачу', async () => {
    const tz = await accountTimezone();
    const noon = new Date(zonedDayStart(new Date(), tz).getTime() + DAY / 2);
    const before = kpi(await overview(), 'todayDue').value ?? 0;
    await insert('task', false, { dueAt: noon, createdDaysAgo: 2 });
    expect(kpi(await overview(), 'todayDue').value).toBe(before);
    await insert('task', true, { dueAt: noon, createdDaysAgo: 2 });
    expect(kpi(await overview(), 'todayDue').value).toBe(before + 1);
  }, SLOW.timeout);

  it('списки пайплайна, конверсии и стадии дают тот же итог, включая вторую страницу', async () => {
    const open = await insert('deal', true, { amount: '2 500,50', createdDaysAgo: 20 });
    const recent = await insert('deal', true, { amount: '125', createdDaysAgo: 1 });
    const won = await insert('deal', false, { amount: '700', createdDaysAgo: 1 });
    const lost = await insert('deal', false, { amount: '900', createdDaysAgo: 3 });
    const old = await insert('deal', false, { amount: '500', createdDaysAgo: 60 });
    await pool.query(
      `UPDATE records r SET status_id = s.id
         FROM object_types ot JOIN statuses s ON s.status_set_id = ot.status_set_id
        WHERE r.object_type_id = ot.id AND r.id = ANY($1::bigint[])
          AND s.key = CASE WHEN r.id = $2 THEN 'lost' ELSE 'won' END`,
      [[won, lost, old], lost],
    );
    const options = { period: 'week', scope: 'mine', taskScope: 'mine', now: new Date() } as const;
    const data = await getOverview(viewer, options);
    const filter = { ...options, page: 1, limit: 1 };
    const pipeline = await getOverviewRecords(viewer, { ...filter, kind: 'pipeline' });
    const next = await getOverviewRecords(viewer, { ...filter, kind: 'pipeline', page: 2 });
    expect(pipeline.rows.map((r) => r.id)).toEqual([recent]);
    expect(next.rows.map((r) => r.id)).toEqual([open]);
    expect(next.sum).toBe(kpi(data, 'pipeline').value);
    const all = await getOverviewRecords(viewer, { ...filter, kind: 'pipeline', limit: 100 });
    expect(all.rows.reduce((sum, item) => sum + (item.data.amount ?? 0), 0)).toBe(pipeline.sum);
    const conversion = await getOverviewRecords(viewer, { ...filter, kind: 'conversion', limit: 25 });
    expect(conversion.rows.map((r) => r.id)).toEqual([lost, won]);
    expect(conversion.conversion).toEqual({ won: 1, lost: 1, percent: 50 });
    expect(conversion.conversion?.percent).toBe(kpi(data, 'conversion').value);
    const funnel = await getFunnel('deal', viewer, { overviewScope: 'mine' });
    const stage = funnel!.byStatus.find((item) => item.count && item.outcome == null)!;
    const list = await getOverviewRecords(viewer, { ...filter, kind: 'stage', stage: stage.statusKey, limit: 25 });
    expect(list.total).toBe(stage.count);
    expect(list.rows).toHaveLength(stage.count);
    expect(list.sum).toBe(stage.sum);
  }, SLOW.timeout);

  it('в «Моём дне» свыше десяти задач, плитка и обе страницы дают одно число', async () => {
    const dueAt = new Date(Date.now() - 3 * DAY);
    for (let i = 0; i < 12; i++) await insert('task', true, { dueAt, createdDaysAgo: 6 });
    const data = await overview();
    expect(data.myDay.overdueTasks).toHaveLength(6);
    expect(data.myDay.totals.overdueTasks).toBe(12);
    expect(data.myDay.totals.overdueTasks).toBe(kpi(data, 'overdue').value);
    const filter = { period: 'week', scope: 'all', kind: 'overdueTasks', limit: 10 } as const;
    const first = await getOverviewRecords(viewer, { ...filter, page: 1 });
    const second = await getOverviewRecords(viewer, { ...filter, page: 2 });
    expect(first.total).toBe(12);
    expect(second.rows).toHaveLength(2);
    expect(new Set([...first.rows, ...second.rows].map((item) => item.id)).size).toBe(12);
  }, SLOW.timeout);

  it('«Мой день» ограничивает выбранной командой все три списка и их полные версии', SLOW, async () => {
    isolatedTeamId = Number((await pool.query(
      'INSERT INTO teams (account_id,name) VALUES ($1,$2) RETURNING id', [accountId, MARK])).rows[0].id);
    const now = new Date();
    const inTeam = {
      todayTasks: await insert('task', true, { dueAt: now, createdDaysAgo: 1 }),
      overdueTasks: await insert('task', true, { dueAt: new Date(now.getTime() - DAY), createdDaysAgo: 2 }),
      myDeals: await insert('deal', true, { createdDaysAgo: 1 }),
    };
    await pool.query('UPDATE records SET team_id=$1 WHERE id=ANY($2::bigint[])', [isolatedTeamId, Object.values(inTeam)]);
    await insert('task', true, { dueAt: now, createdDaysAgo: 1 });
    await insert('task', true, { dueAt: new Date(now.getTime() - DAY), createdDaysAgo: 2 });
    await insert('deal', true, { createdDaysAgo: 1 });
    const opts = { now, period: 'week', scope: 'team', taskScope: 'user', taskUserId: await testActorId() } as const;
    const selected = { ...opts, teamId: isolatedTeamId };
    const data = await getOverview(viewer, selected);
    const unfiltered = await getOverview(viewer, opts);
    for (const kind of ['todayTasks', 'overdueTasks', 'myDeals'] as const) {
      expect(data.myDay[kind].map(row => row.id)).toEqual([inTeam[kind]]);
      expect(data.myDay.totals[kind]).toBe(1);
      expect(unfiltered.myDay.totals[kind]).toBeGreaterThan(1);
      const full = await getOverviewRecords(viewer, { ...selected, scope: 'mine', kind, page: 1, limit: 25 });
      expect(full.rows).toEqual(data.myDay[kind]);
      expect(full.total).toBe(data.myDay.totals[kind]);
    }
  });
});
