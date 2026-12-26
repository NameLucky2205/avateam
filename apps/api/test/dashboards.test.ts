import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { createReport, type ReportConfig } from '../src/reports.js';
import {
  listDashboards, createDashboard, renameDashboard, deleteDashboard,
  addDashboardItem, removeDashboardItem, setDashboardItemWidth,
} from '../src/dashboards.js';
import { testActorId } from './task-fixture.js';

/**
 * Дашборды. Карточка — ССЫЛКА на отчёт, а не копия его конфигурации: правка
 * отчёта обязана доходить до дашборда, иначе на экране висели бы устаревшие
 * цифры под прежним названием. И удалённый отчёт не должен оставлять битую
 * карточку, о которую спотыкается экран.
 */
const MARK = `DASH-${Date.now()}`;
let actorId: number;
let reportA: number;
let reportB: number;

const cfg: ReportConfig = {
  objectTypeKey: 'task',
  dimension: { kind: 'status' },
  metric: { kind: 'count' },
  chartType: 'bar',
};

async function board(name: string): Promise<number> {
  return (await createDashboard(name, actorId)).id;
}

async function itemsOf(id: number): Promise<Awaited<ReturnType<typeof listDashboards>>[number]['items']> {
  return (await listDashboards()).find((d) => d.id === id)?.items ?? [];
}

async function catchErr(p: Promise<unknown>): Promise<{ status?: number } | undefined> {
  try { await p; return undefined; } catch (e) { return e as { status?: number }; }
}

beforeAll(async () => {
  actorId = await testActorId();
  reportA = (await createReport(`${MARK}-A`, cfg, actorId)).id;
  reportB = (await createReport(`${MARK}-B`, { ...cfg, chartType: 'pie' }, actorId)).id;
});

afterAll(async () => {
  await pool.query(`DELETE FROM dashboards WHERE name LIKE $1 || '%'`, [MARK]);
  await pool.query(`DELETE FROM reports WHERE name LIKE $1 || '%'`, [MARK]);
});

describe('дашборды', () => {
  it('создаётся пустым, одноимённый отвергается с 409', async () => {
    const id = await board(`${MARK}-первый`);
    expect(await itemsOf(id)).toEqual([]);

    const err = await catchErr(createDashboard(`${MARK}-первый`, actorId));
    expect(err?.status).toBe(409);
    await deleteDashboard(id);
  });

  it('карточка несёт конфигурацию отчёта — экран не ходит за ней отдельно', async () => {
    const id = await board(`${MARK}-с-карточкой`);
    await addDashboardItem(id, reportA);

    const items = await itemsOf(id);
    expect(items).toHaveLength(1);
    expect(items[0]?.reportName).toBe(`${MARK}-A`);
    expect(items[0]?.config.dimension).toEqual({ kind: 'status' });
    expect(items[0]?.width).toBe(1);
    await deleteDashboard(id);
  });

  it('правка отчёта видна на дашборде: карточка — ссылка, а не копия', async () => {
    const id = await board(`${MARK}-ссылка`);
    await addDashboardItem(id, reportA);

    await pool.query(
      `UPDATE reports SET config = jsonb_set(config, '{chartType}', '"line"') WHERE id = $1`,
      [reportA]
    );

    expect((await itemsOf(id))[0]?.config.chartType).toBe('line');
    await deleteDashboard(id);
  });

  it('повторное добавление того же отчёта — no-op, а не вторая карточка', async () => {
    const id = await board(`${MARK}-дубль`);
    await addDashboardItem(id, reportA);
    await addDashboardItem(id, reportA);
    expect(await itemsOf(id)).toHaveLength(1);
    await deleteDashboard(id);
  });

  it('порядок карточек — по позиции добавления', async () => {
    const id = await board(`${MARK}-порядок`);
    await addDashboardItem(id, reportB);
    await addDashboardItem(id, reportA);
    expect((await itemsOf(id)).map((i) => i.reportName)).toEqual([`${MARK}-B`, `${MARK}-A`]);
    await deleteDashboard(id);
  });

  it('удалённый отчёт уносит свою карточку (каскад)', async () => {
    const id = await board(`${MARK}-каскад`);
    const tmp = (await createReport(`${MARK}-времянка`, cfg, actorId)).id;
    await addDashboardItem(id, reportA);
    await addDashboardItem(id, tmp);
    expect(await itemsOf(id)).toHaveLength(2);

    await pool.query('DELETE FROM reports WHERE id = $1', [tmp]);

    const left = await itemsOf(id);
    expect(left).toHaveLength(1);
    expect(left[0]?.reportName).toBe(`${MARK}-A`);
    await deleteDashboard(id);
  });

  it('карточка на чужой/несуществующий отчёт — 404', async () => {
    const id = await board(`${MARK}-чужой`);
    const err = await catchErr(addDashboardItem(id, 2_000_000_000));
    expect(err?.status).toBe(404);
    await deleteDashboard(id);
  });

  it('ширина карточки меняется, карточка убирается', async () => {
    const id = await board(`${MARK}-ширина`);
    await addDashboardItem(id, reportA);
    const item = (await itemsOf(id))[0]!;

    await setDashboardItemWidth(item.id, 2);
    expect((await itemsOf(id))[0]?.width).toBe(2);

    await removeDashboardItem(item.id);
    expect(await itemsOf(id)).toEqual([]);
    await deleteDashboard(id);
  });

  it('переименование; удаление дашборда уносит карточки', async () => {
    const id = await board(`${MARK}-имя`);
    await addDashboardItem(id, reportA);

    expect(await renameDashboard(id, `${MARK}-новое-имя`)).toBe(true);
    expect((await listDashboards()).find((d) => d.id === id)?.name).toBe(`${MARK}-новое-имя`);

    await deleteDashboard(id);
    expect((await listDashboards()).find((d) => d.id === id)).toBeUndefined();
    const orphans = await pool.query('SELECT 1 FROM dashboard_items WHERE dashboard_id = $1', [id]);
    expect(orphans.rowCount).toBe(0);
  });
});
