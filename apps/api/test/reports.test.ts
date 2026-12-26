import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { runReport as runReportInAccount, type ReportConfig } from '../src/reports.js';
import { drillDownRecords as drillDownRecordsInAccount } from '../src/reports-drill.js';
import type { Viewer } from '../src/records.js';
import { createTestTask } from './task-fixture.js';
import { withTestAccount } from './account-context.js';

const runReport = withTestAccount(runReportInAccount);
const drillDownRecords = withTestAccount(drillDownRecordsInAccount);

/**
 * Конструктор отчётов (runReport). Главное — БЕЗОПАСНОСТЬ динамического SQL:
 * ключ поля пропускается через whitelist-регэксп и уходит только $-параметром,
 * инъекция должна отвергаться (400), а не выполняться. Плюс — корректность
 * агрегации (count с группировкой по полю) и безопасный дефолт гранулярности.
 */
const MARK = `RPT-${Date.now()}`;
const GRP = `${MARK}-grp`; // подпрефикс для записей блока агрегации (не пересекается с sentinel)
const owner: Viewer = { userId: 1, role: 'owner' };

/** База конфига отчёта по задачам; over переопределяет измерение/метрику/фильтр. */
function cfg(over: Partial<ReportConfig>): ReportConfig {
  return {
    objectTypeKey: 'task',
    dimension: { kind: 'status' },
    metric: { kind: 'count' },
    chartType: 'bar',
    ...over,
  };
}

/** Запускает промис и возвращает пойманную ошибку (или undefined). */
async function catchErr(p: Promise<unknown>): Promise<{ status?: number } | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    return e as { status?: number };
  }
}

describe('reports: защита от SQL-инъекции', () => {
  it('инъекционный ключ поля в измерении → ошибка 400 (инъекция не выполняется)', async () => {
    const err = await catchErr(
      runReport(cfg({ dimension: { kind: 'field', fieldKey: `x'); DROP TABLE records; --` } }), owner)
    );
    expect(err).toBeDefined();
    expect(err?.status).toBe(400);
  });

  it('инъекционный ключ поля в метрике sum → ошибка 400', async () => {
    const err = await catchErr(
      runReport(cfg({ metric: { kind: 'sum', fieldKey: `amount"); DROP` } }), owner)
    );
    expect(err).toBeDefined();
    expect(err?.status).toBe(400);
  });

  it('sentinel-запись цела после попытки инъекции (DELETE не выполнился)', async () => {
    // Контрольная запись: успешная инъекция «DELETE FROM records» удалила бы её.
    const rec = (await createTestTask(`${MARK}-sentinel`)) as { id: number };

    const err = await catchErr(
      runReport(cfg({ dimension: { kind: 'field', fieldKey: `a'; DELETE FROM records; --` } }), owner)
    );
    expect(err).toBeDefined();

    const still = (await pool.query('SELECT id FROM records WHERE id=$1', [rec.id])).rowCount;
    expect(still).toBe(1); // запись на месте — инъекция не прошла
  });
});

describe('reports: корректность агрегации', () => {
  it('count с группировкой по полю корректно считает MARK-записи (x:2, y:1)', async () => {
    // Arrange: 3 задачи с data.bucket = x, x, y. Отдельный инфикс -grp-, чтобы
    // фильтр не зацепил sentinel-запись из блока про инъекции.
    await createTestTask(`${GRP}-1`, { bucket: 'x' });
    await createTestTask(`${GRP}-2`, { bucket: 'x' });
    await createTestTask(`${GRP}-3`, { bucket: 'y' });

    // Act: отчёт по полю bucket с фильтром только по нашим -grp- записям.
    const res = await runReport(
      cfg({
        dimension: { kind: 'field', fieldKey: 'bucket' },
        metric: { kind: 'count' },
        filter: { logic: 'AND', items: [{ field: 'title', op: 'contains', value: GRP }] },
      }),
      owner
    );

    // Assert
    expect(res.total).toBe(3);
    const byLabel = Object.fromEntries(res.rows.map((r) => [r.label, r.value]));
    expect(byLabel['x']).toBe(2);
    expect(byLabel['y']).toBe(1);
  });

  it('невалидная гранулярность даты → безопасный дефолт (месяц), без падения', async () => {
    const res = await runReport(
      cfg({
        dimension: { kind: 'date', dateGranularity: 'century' as never },
        metric: { kind: 'count' },
        filter: { logic: 'AND', items: [{ field: 'title', op: 'contains', value: GRP }] },
      }),
      owner
    );
    // Три MARK-задачи созданы «сейчас» → сгруппированы в месячный бакет, total=3.
    expect(res.total).toBe(3);
    expect(res.rows.length).toBeGreaterThanOrEqual(1);
  });
});

describe('reports: сводная таблица (два измерения)', () => {
  // Матрица из 4 задач: bucket × grade, с числовым amount для проверки avg.
  //
  //            grade=a        grade=b
  //   bucket=x  10, 20         60
  //   bucket=y  100            —
  const PIV = `${MARK}-piv`;
  const pivFilter = { logic: 'AND' as const, items: [{ field: 'title', op: 'contains' as const, value: PIV }] };

  /** Конфиг сводной по нашим -piv- записям: строки bucket, колонки grade. */
  function pivotCfg(over: Partial<ReportConfig> = {}): ReportConfig {
    return cfg({
      dimension: { kind: 'field', fieldKey: 'bucket' },
      dimension2: { kind: 'field', fieldKey: 'grade' },
      metric: { kind: 'count' },
      filter: pivFilter,
      ...over,
    });
  }

  beforeAll(async () => {
    await createTestTask(`${PIV}-1`, { bucket: 'x', grade: 'a', amount: 10 });
    await createTestTask(`${PIV}-2`, { bucket: 'x', grade: 'a', amount: 20 });
    await createTestTask(`${PIV}-3`, { bucket: 'x', grade: 'b', amount: 60 });
    await createTestTask(`${PIV}-4`, { bucket: 'y', grade: 'a', amount: 100 });
  });

  it('count: ячейки, итоги по строкам и колонкам, общий итог', async () => {
    const res = await runReport(pivotCfg(), owner);

    expect(res.pivot).toBeDefined();
    const p = res.pivot!;

    // строки сортируются по итогу DESC: x(3) впереди y(1)
    expect(p.rows.map((r) => r.label)).toEqual(['x', 'y']);
    expect(p.columns.map((c) => c.label)).toEqual(['a', 'b']);

    // ячейки: (x,a)=2 (x,b)=1 (y,a)=1 (y,b) — сочетания нет → null
    expect(p.rows[0].values).toEqual([2, 1]);
    expect(p.rows[1].values).toEqual([1, null]);

    expect(p.rows.map((r) => r.total)).toEqual([3, 1]);
    expect(p.columns.map((c) => c.total)).toEqual([3, 1]);
    expect(p.grandTotal).toBe(4);
    expect(p.truncatedRows).toBe(0);
    expect(p.truncatedColumns).toBe(0);
  });

  it('avg: итоги считаются по исходным записям, а НЕ суммированием ячеек', async () => {
    // Ради этого и взяты GROUPING SETS. Ячейки строки x: 15 и 60. Если бы итог
    // строки собирался из ячеек, вышло бы 75 (сумма) или 37.5 (среднее средних).
    // Правильный ответ — avg(10,20,60) = 30.
    const res = await runReport(
      pivotCfg({ metric: { kind: 'avg', fieldKey: 'amount' } }),
      owner
    );
    const p = res.pivot!;

    const rowByLabel = Object.fromEntries(p.rows.map((r) => [r.label, r]));
    const colByLabel = Object.fromEntries(p.columns.map((c) => [c.label, c]));

    // ячейки — средние внутри сочетания
    expect(rowByLabel['x'].values[p.columns.findIndex((c) => c.label === 'a')]).toBe(15);
    expect(rowByLabel['x'].values[p.columns.findIndex((c) => c.label === 'b')]).toBe(60);

    // итог строки x: avg(10,20,60) = 30 — не 75 и не 37.5
    expect(rowByLabel['x'].total).toBe(30);
    expect(rowByLabel['y'].total).toBe(100);

    // итог колонки a: avg(10,20,100) ≈ 43.33 — не 115 и не 57.5
    expect(colByLabel['a'].total).toBeCloseTo(43.3333, 3);
    expect(colByLabel['b'].total).toBe(60);

    // общий итог: avg(10,20,60,100) = 47.5
    expect(p.grandTotal).toBe(47.5);
  });

  it('rows остаётся прежним одномерным контрактом (итоги строк) — графики живы', async () => {
    const res = await runReport(pivotCfg(), owner);
    expect(res.rows.map((r) => [r.label, r.value])).toEqual([['x', 3], ['y', 1]]);
    expect(res.total).toBe(res.pivot!.grandTotal);
  });

  it('sum по статусу × дате: колонки-даты форматируются как периоды', async () => {
    const res = await runReport(
      pivotCfg({
        dimension: { kind: 'status' },
        dimension2: { kind: 'date', dateGranularity: 'month' },
      }),
      owner
    );
    const p = res.pivot!;
    expect(p.columns.length).toBe(1); // все 4 задачи созданы «сейчас» → один месяц
    expect(p.columns[0].label).toMatch(/^[а-яё]+ \d{4}$/u); // «август 2026»
    expect(p.grandTotal).toBe(4);
  });

  it('одинаковые измерения строк и колонок → 400', async () => {
    const err = await catchErr(
      runReport(
        pivotCfg({ dimension2: { kind: 'field', fieldKey: 'bucket' } }),
        owner
      )
    );
    expect(err?.status).toBe(400);
  });

  it('инъекционный ключ поля во ВТОРОМ измерении → 400 (инъекция не выполняется)', async () => {
    const err = await catchErr(
      runReport(
        pivotCfg({ dimension2: { kind: 'field', fieldKey: `g'); DROP TABLE records; --` } }),
        owner
      )
    );
    expect(err).toBeDefined();
    expect(err?.status).toBe(400);
    // таблица на месте
    expect((await pool.query('SELECT 1 FROM records LIMIT 1')).rowCount).toBe(1);
  });
});

describe('reports: провал в записи под ячейкой (drill-down)', () => {
  // Та же матрица, что и в сводной, но со своим префиксом:
  //            grade=a   grade=b
  //   bucket=x   2         1
  //   bucket=y   1         —
  const DRL = `${MARK}-drl`;
  const drlFilter = { logic: 'AND' as const, items: [{ field: 'title', op: 'contains' as const, value: DRL }] };

  function drlCfg(over: Partial<ReportConfig> = {}): ReportConfig {
    return cfg({
      dimension: { kind: 'field', fieldKey: 'bucket' },
      dimension2: { kind: 'field', fieldKey: 'grade' },
      metric: { kind: 'count' },
      filter: drlFilter,
      ...over,
    });
  }

  beforeAll(async () => {
    await createTestTask(`${DRL}-1`, { bucket: 'x', grade: 'a' });
    await createTestTask(`${DRL}-2`, { bucket: 'x', grade: 'a' });
    await createTestTask(`${DRL}-3`, { bucket: 'x', grade: 'b' });
    await createTestTask(`${DRL}-4`, { bucket: 'y', grade: 'a' });
  });

  it('ячейка: выдача совпадает с числом в ней', async () => {
    const res = await runReport(drlCfg(), owner);
    const p = res.pivot!;
    const row = p.rows.find((r) => r.label === 'x')!;
    const colIdx = p.columns.findIndex((c) => c.label === 'a');
    expect(row.values[colIdx]).toBe(2); // то, что показано в ячейке

    // ключи берём из ответа отчёта — ровно так и делает интерфейс
    const drill = await drillDownRecords(drlCfg(), owner, undefined, row.key, p.columns[colIdx].key);
    expect(drill.total).toBe(2);
    expect(drill.rows).toHaveLength(2);
    expect(drill.rows.every((r) => r.title.startsWith(DRL))).toBe(true);
    expect(drill.rows.every((r) => r.objectTypeKey === 'task')).toBe(true);
  });

  it('итог строки: только rowKey — все записи строки', async () => {
    const res = await runReport(drlCfg(), owner);
    const row = res.pivot!.rows.find((r) => r.label === 'x')!;
    expect(row.total).toBe(3);

    const drill = await drillDownRecords(drlCfg(), owner, undefined, row.key, null);
    expect(drill.total).toBe(3);
  });

  it('итог колонки: только colKey — все записи колонки', async () => {
    const res = await runReport(drlCfg(), owner);
    const col = res.pivot!.columns.find((c) => c.label === 'a')!;
    expect(col.total).toBe(3);

    const drill = await drillDownRecords(drlCfg(), owner, undefined, null, col.key);
    expect(drill.total).toBe(3);
  });

  it('общий итог: без ключей — весь набор отчёта', async () => {
    const drill = await drillDownRecords(drlCfg(), owner, undefined, null, null);
    expect(drill.total).toBe(4);
  });

  it('пустое сочетание (y × b) — ноль записей, а не ошибка', async () => {
    const res = await runReport(drlCfg(), owner);
    const p = res.pivot!;
    const row = p.rows.find((r) => r.label === 'y')!;
    const col = p.columns.find((c) => c.label === 'b')!;
    const drill = await drillDownRecords(drlCfg(), owner, undefined, row.key, col.key);
    expect(drill.total).toBe(0);
    expect(drill.rows).toEqual([]);
  });

  it('ось-дата: ключ из ответа возвращается в границы периода', async () => {
    const config = drlCfg({ dimension2: { kind: 'date', dateGranularity: 'month' } });
    const res = await runReport(config, owner);
    const p = res.pivot!;
    expect(p.columns).toHaveLength(1); // все четыре созданы «сейчас»

    // Ключ колонки — ISO начала месяца, а не метка «август 2026».
    expect(p.columns[0].key).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const drill = await drillDownRecords(config, owner, undefined, null, p.columns[0].key);
    expect(drill.total).toBe(4);
  });

  it('одномерный отчёт: провал по строке работает без второго измерения', async () => {
    const config = drlCfg({ dimension2: null });
    const res = await runReport(config, owner);
    expect(res.pivot).toBeUndefined();
    const x = res.rows.find((r) => r.label === 'x')!;
    expect(x.value).toBe(3);

    // у одномерного отчёта ключ группы совпадает с меткой
    const drill = await drillDownRecords(config, owner, undefined, x.label, null);
    expect(drill.total).toBe(3);
  });

  it('строки графика несут ключ группы — клик по столбцу открывает те же записи (GitLab #95)', async () => {
    const flat = await runReport(drlCfg({ dimension2: null }), owner);
    const x = flat.rows.find((r) => r.label === 'x')!;
    expect(x.key).toBe('x');
    expect((await drillDownRecords(drlCfg({ dimension2: null }), owner, undefined, x.key!, null)).total).toBe(x.value);

    // У сводной график строится по итогам строк — ключ тот же, что у строки таблицы.
    const pivot = await runReport(drlCfg(), owner);
    expect(pivot.rows.map((r) => r.key)).toEqual(pivot.pivot!.rows.map((r) => r.key));
  });

  it('инъекционный ключ группы не выполняется (уходит параметром)', async () => {
    const drill = await drillDownRecords(
      drlCfg(), owner, undefined, `x'; DELETE FROM records; --`, null,
    );
    expect(drill.total).toBe(0); // такой группы нет — пусто, но таблица цела
    expect((await pool.query('SELECT 1 FROM records LIMIT 1')).rowCount).toBe(1);
  });
});

afterAll(async () => {
  try {
    await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
  } catch {
    /* ignore cleanup failure */
  }
  await pool.end();
});
