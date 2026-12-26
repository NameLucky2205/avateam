import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import {
  createReportMetric, listReportMetrics, deleteReportMetric,
} from '../src/report-metrics.js';
import { resolveReportConfig } from '../src/reports-resolve.js';
import { runReport as runReportInAccount, type ReportConfig } from '../src/reports.js';
import { drillDownRecords as drillDownRecordsInAccount } from '../src/reports-drill.js';
import type { Viewer } from '../src/records.js';
import { createTestTask } from './task-fixture.js';
import { withTestAccount } from './account-context.js';

const runReport = withTestAccount(runReportInAccount);
const drillDownRecords = withTestAccount(drillDownRecordsInAccount);

/**
 * Сохранённые метрики. Отчёт СССЫЛАЕТСЯ на метрику, а не копирует её, поэтому
 * проверяем главное: фильтр метрики применяется ДОПОЛНИТЕЛЬНО к фильтру
 * отчёта, а исчезнувшая метрика даёт ошибку, а не другие цифры под прежним
 * названием отчёта.
 *
 * Данные: 3 задачи с меткой MARK, из них 2 с data.tag = 'a'.
 */
const MARK = `MTR-${Date.now()}`;
const owner: Viewer = { userId: 1, role: 'owner' };
const markFilter = { logic: 'AND' as const, items: [{ field: 'title', op: 'contains' as const, value: MARK }] };
const createdMetricIds: number[] = [];

function cfg(over: Partial<ReportConfig> = {}): ReportConfig {
  return {
    objectTypeKey: 'task',
    dimension: { kind: 'status' },
    metric: { kind: 'count' },
    chartType: 'table',
    filter: markFilter,
    ...over,
  };
}

async function catchErr(p: Promise<unknown>): Promise<{ status?: number } | undefined> {
  try { await p; return undefined; } catch (e) { return e as { status?: number }; }
}

beforeAll(async () => {
  await createTestTask(`${MARK}-1`, { tag: 'a' });
  await createTestTask(`${MARK}-2`, { tag: 'a' });
  await createTestTask(`${MARK}-3`, { tag: 'b' });
});

afterAll(async () => {
  for (const id of createdMetricIds) await deleteReportMetric(id);
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
});

/** Метрика «только tag=a» — со своим фильтром. */
async function metricOnlyA(name: string): Promise<number> {
  const def = await createReportMetric({
    name,
    objectTypeKey: 'task',
    metric: { kind: 'count' },
    filter: { logic: 'AND', items: [{ field: 'data.tag', op: 'eq', value: 'a' }] },
  }, owner.userId);
  createdMetricIds.push(def.id);
  return def.id;
}

describe('справочник метрик', () => {
  it('созданная метрика видна в списке со своим определением', async () => {
    const id = await metricOnlyA(`${MARK}-список`);
    const found = (await listReportMetrics()).find((m) => m.id === id);
    expect(found?.name).toBe(`${MARK}-список`);
    expect(found?.metric).toEqual({ kind: 'count' });
    expect(found?.objectTypeKey).toBe('task');
    expect(found?.filter).toBeDefined();
  });

  it('одноимённая метрика отвергается с 409, а не падает 500', async () => {
    await metricOnlyA(`${MARK}-дубль`);
    const err = await catchErr(metricOnlyA(`${MARK}-дубль`));
    expect(err?.status).toBe(409);
  });
});

describe('ссылка отчёта на метрику', () => {
  it('фильтр метрики применяется ДОПОЛНИТЕЛЬНО к фильтру отчёта', async () => {
    // без метрики: все три записи MARK
    const plain = await runReport(cfg(), owner);
    expect(plain.total).toBe(3);

    // с метрикой «только tag=a»: остаются две
    const id = await metricOnlyA(`${MARK}-и`);
    const effective = await resolveReportConfig(cfg({ metricId: id }));
    const scoped = await runReport(effective, owner);
    expect(scoped.total).toBe(2);
  });

  it('провал в записи видит тот же набор, что посчитала метрика', async () => {
    const id = await metricOnlyA(`${MARK}-провал`);
    const effective = await resolveReportConfig(cfg({ metricId: id }));
    const drill = await drillDownRecords(effective, owner, undefined, null, null);
    expect(drill.total).toBe(2);
  });

  it('удалённая метрика — ошибка 400, а не тихий откат к config.metric', async () => {
    const id = await metricOnlyA(`${MARK}-удалённая`);
    await deleteReportMetric(id);
    const err = await catchErr(resolveReportConfig(cfg({ metricId: id })));
    expect(err?.status).toBe(400);
  });

  it('без metricId конфиг не меняется', async () => {
    const base = cfg();
    expect(await resolveReportConfig(base)).toBe(base);
  });

  it('метрика без своего фильтра оставляет фильтр отчёта как есть', async () => {
    const def = await createReportMetric({
      name: `${MARK}-без-фильтра`, objectTypeKey: 'task', metric: { kind: 'count' },
    }, owner.userId);
    createdMetricIds.push(def.id);

    const effective = await resolveReportConfig(cfg({ metricId: def.id }));
    expect(effective.filter).toEqual(markFilter);
    expect((await runReport(effective, owner)).total).toBe(3);
  });
});
