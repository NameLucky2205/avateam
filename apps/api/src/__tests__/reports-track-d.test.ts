import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildDimension,
  dropIncompleteConditions,
  EXPORT_MAX_FLAT_ROWS,
  EXPORT_MAX_PIVOT_COLUMNS,
  EXPORT_MAX_PIVOT_ROWS,
  MAX_FLAT_ROWS,
  runReport,
  type ReportConfig,
  type ReportMetricKind,
} from '../reports.js';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query } }));
vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: (_id: number, fn: () => unknown) => fn(),
}));
vi.mock('../metamodel.js', () => ({
  accountId: async () => 1,
  getObjectTypeByKey: async () => ({
    fields: [
      { key: 'amount', name: 'Сумма сделки', type: 'money' },
      { key: 'source', name: 'Источник', type: 'list' },
      { key: 'tags', name: 'Теги', type: 'multilist' },
    ],
  }),
}));
vi.mock('../permissions.js', () => ({
  assertFieldsViewable: vi.fn().mockResolvedValue(undefined),
  hiddenFieldKeys: vi.fn().mockResolvedValue(new Set()),
}));
vi.mock('../records.js', () => ({
  recordReadScopeSql: () => '',
}));
vi.mock('../user-timezone.js', () => ({
  datesTimeZone: async () => 'UTC',
}));

const viewer = { userId: 1, role: 'owner' as const, isStaff: true };

/** Проверить, что все плейсхолдеры $1..$N совпадают с длиной params (Postgres отвергает лишние/недостающие). */
function expectParamsMatchPlaceholders(sql: string, params: unknown[]): void {
  const nums = new Set([...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
  expect(nums.size).toBe(params.length);
  for (let i = 1; i <= params.length; i++) {
    expect(nums.has(i), `placeholder $${i} missing in SQL`).toBe(true);
  }
}

beforeEach(() => {
  query.mockReset();
  query.mockImplementation(async (sql: string) => {
    if (sql.includes('AS n FROM')) return { rows: [{ n: 1 }] };
    if (sql.includes('AS label_raw')) return { rows: [{ label_raw: 'Группа', value: 100, color: null }] };
    if (sql.includes('AS g1')) return { rows: [{ l1: null, c1: null, l2: null, c2: null, g1: 1, g2: 1, value: 0 }] };
    return { rows: [{ value: 100 }] };
  });
});

describe('#518 — dropIncompleteConditions отбрасывает between с пустой границей', () => {
  it.each([
    ['обе пустые строки', ['', '']],
    ['пустая правая граница', [10, '']],
    ['пустая левая граница', ['', 20]],
    ['пробельная граница', ['   ', '20']],
    ['null в левой границе', [null, 20]],
    ['undefined в правой границе', [10, undefined]],
    ['меньше двух границ', [10]],
    ['пустой массив', []],
    ['пустая строка', ''],
    ['null', null],
  ])('отбрасывает between: %s', (_label, value) => {
    const filter = { logic: 'AND', items: [{ field: 'id', op: 'between', value }] };
    expect(dropIncompleteConditions(filter)).toBeUndefined();
  });

  it('сохраняет заполненный between, включая нулевую границу 0 и даты', () => {
    const numFilter = { logic: 'AND', items: [{ field: 'id', op: 'between', value: [0, 10] }] };
    expect(dropIncompleteConditions(numFilter)).toEqual(numFilter);

    const dateFilter = { logic: 'AND', items: [{ field: 'createdAt', op: 'between', value: ['2026-01-01', '2026-02-01'] }] };
    expect(dropIncompleteConditions(dateFilter)).toEqual(dateFilter);
  });

  it('убирает опустевшие вложенные группы и оставляет валидные условия', () => {
    const nested = {
      logic: 'AND',
      items: [
        { field: 'dueAt', op: 'is_null' },
        { logic: 'OR', items: [{ field: 'id', op: 'between', value: ['', ''] }] },
        { field: 'id', op: 'eq', value: 0 },
      ],
    };
    expect(dropIncompleteConditions(nested)).toEqual({
      logic: 'AND',
      items: [
        { field: 'dueAt', op: 'is_null' },
        { field: 'id', op: 'eq', value: 0 },
      ],
    });
  });

  it('runReport игнорирует незаполненный between по id и дате без HTTP 400/500', async () => {
    for (const item of [
      { field: 'id', op: 'between', value: ['', ''] },
      { field: 'id', op: 'between', value: [10, ''] },
      { field: 'createdAt', op: 'between', value: ['', ''] },
      { field: 'createdAt', op: 'between', value: ['', '2026-02-01'] },
    ]) {
      query.mockClear();
      const cfg: ReportConfig = {
        objectTypeKey: 'deal',
        dimension: { kind: 'status' },
        metric: { kind: 'count' },
        chartType: 'bar',
        filter: { logic: 'AND', items: [item] },
      };
      await expect(runReport(cfg, viewer)).resolves.toMatchObject({ total: 100 });
      expect(query.mock.calls[0]![0]).not.toContain('BETWEEN');
    }
  });

  it('runReport применяет заполненный between по id', async () => {
    const cfg: ReportConfig = {
      objectTypeKey: 'deal',
      dimension: { kind: 'status' },
      metric: { kind: 'count' },
      chartType: 'bar',
      filter: { logic: 'AND', items: [{ field: 'id', op: 'between', value: [10, 20] }] },
    };
    await runReport(cfg, viewer);
    expect(query.mock.calls[0]![0]).toContain('r.id BETWEEN');
    expect(query.mock.calls[0]![1]).toContain(10);
    expect(query.mock.calls[0]![1]).toContain(20);
  });
});

describe('#495 — нормализация NULL и пустой строки поля (field) в buildDimension и сводной', () => {
  it('buildDimension для kind=field ставит нормализованный labelExpr в groupByExprs', () => {
    const dim = buildDimension({ kind: 'field', fieldKey: 'source' }, 3);
    expect(dim.labelExpr).toBe("COALESCE(NULLIF(r.data->>$3, ''), 'Не задано')");
    expect(dim.groupByExprs).toEqual([dim.labelExpr]);
  });

  it('runPivotReport группирует и проверяет GROUPING по COALESCE(NULLIF(...)), а не по сырому r.data->>$N', async () => {
    query.mockResolvedValueOnce({
      rows: [
        { l1: null, c1: null, l2: null, c2: null, g1: 1, g2: 1, value: 7 },
        { l1: 'Не задано', c1: null, l2: null, c2: null, g1: 0, g2: 1, value: 7 },
        { l1: null, c1: null, l2: 'Новая', c2: '#2563eb', g1: 1, g2: 0, value: 7 },
        { l1: 'Не задано', c1: null, l2: 'Новая', c2: '#2563eb', g1: 0, g2: 0, value: 7 },
      ],
    });

    const res = await runReport({
      objectTypeKey: 'deal',
      dimension: { kind: 'field', fieldKey: 'source' },
      dimension2: { kind: 'status' },
      metric: { kind: 'count' },
      chartType: 'table',
    }, viewer);

    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expectParamsMatchPlaceholders(sql, params);
    expect(sql).toContain("GROUPING(COALESCE(NULLIF(r.data->>$3, ''), 'Не задано'))");
    expect(sql).toContain("GROUP BY GROUPING SETS ((COALESCE(NULLIF(r.data->>$3, ''), 'Не задано'), s.name, s.color)");
    expect(sql).not.toMatch(/GROUP BY GROUPING SETS \(\(r\.data->>/);
    expect(res.pivot!.rows).toHaveLength(1);
    expect(res.pivot!.rows[0]!.label).toBe('Не задано');
    expect(res.pivot!.rows[0]!.total).toBe(7);
    expect(res.pivot!.grandTotal).toBe(7);
  });
});

describe('#494 — защита от размножения 1:N JOIN record_assignees в 1D-итогах и сводной', () => {
  it.each(['count', 'sum', 'avg', 'min', 'max'] as ReportMetricKind[])(
    '1D по исполнителю (%s): totalRes идёт без JOIN record_assignees и все $N параметры согласованы',
    async (kind) => {
      const cfg: ReportConfig = {
        objectTypeKey: 'deal',
        dimension: { kind: 'assignee' },
        metric: kind === 'count' ? { kind } : { kind, fieldKey: 'amount' },
        chartType: 'bar',
      };
      await runReport(cfg, viewer);

      const [rawSql, rawParams] = query.mock.calls[0] as [string, unknown[]];
      const [totalSql, totalParams] = query.mock.calls[1] as [string, unknown[]];
      const [groupsSql, groupsParams] = query.mock.calls[2] as [string, unknown[]];

      expectParamsMatchPlaceholders(rawSql, rawParams);
      expectParamsMatchPlaceholders(totalSql, totalParams);
      expectParamsMatchPlaceholders(groupsSql, groupsParams);

      // Итог НЕ должен джойнить record_assignees — иначе запись с 2 исполнителями удваивается.
      expect(totalSql).not.toContain('record_assignees');
      if (kind === 'count') {
        expect(rawSql).toContain('count(DISTINCT r.id)::float AS value');
        expect(totalSql).toContain('count(DISTINCT r.id)::float AS value');
      } else {
        // В группах по исполнителю дедуплицируем пары (r.id, label_raw), чтобы
        // два одноимённых исполнителя на одной записи не удваивали sum/avg.
        expect(rawSql).toContain('SELECT DISTINCT r.id,');
        expect(rawSql).toContain(`${kind.toUpperCase()}(r.metric_val)::float AS value`);
      }
    },
  );

  it.each([
    ['status × assignee', { kind: 'status' as const }, { kind: 'assignee' as const }],
    ['assignee × status', { kind: 'assignee' as const }, { kind: 'status' as const }],
    ['field × assignee', { kind: 'field' as const, fieldKey: 'source' }, { kind: 'assignee' as const }],
    ['date × assignee', { kind: 'date' as const, dateGranularity: 'month' as const }, { kind: 'assignee' as const }],
  ])('сводная %s: итоги не-исполнительской оси и grandTotal считаются по CTE base без record_assignees', async (_name, dimension, dimension2) => {
    for (const kind of ['count', 'sum', 'avg', 'min', 'max'] as ReportMetricKind[]) {
      query.mockClear();
      await runReport({
        objectTypeKey: 'deal',
        dimension,
        dimension2,
        metric: kind === 'count' ? { kind } : { kind, fieldKey: 'amount' },
        chartType: 'table',
      }, viewer);

      expect(query).toHaveBeenCalledTimes(1);
      const [sql, params] = query.mock.calls[0] as [string, unknown[]];
      expectParamsMatchPlaceholders(sql, params);

      expect(sql).toContain('WITH base AS (');
      expect(sql).toContain('by_assignee AS (');
      expect(sql).toContain('SELECT DISTINCT r.id,');
      expect(sql).toContain('FROM base r');
      expect(sql).toContain('FROM by_assignee r');
      expect(sql).toContain('UNION ALL');

      // В CTE base не должно быть JOIN record_assignees.
      const baseCte = sql.slice(sql.indexOf('WITH base AS ('), sql.indexOf('by_assignee AS ('));
      expect(baseCte).not.toContain('record_assignees');

      if (kind === 'count') {
        expect(sql).toContain('count(DISTINCT r.id)::float AS value');
      } else {
        expect(sql).toContain(`${kind.toUpperCase()}(r.metric_val)::float AS value`);
      }
    }
  });

  it('сводная status × assignee корректно собирает не-удвоенные итоги строки и grandTotal при 2 исполнителях на сделке', async () => {
    // 1 сделка на 1 000 000 в статусе «Новая» с 2 исполнителями (Алиса и Борис):
    // из base: grandTotal = 1 000 000, итог «Новая» = 1 000 000;
    // из by_assignee: Алиса = 1 000 000, Борис = 1 000 000, ячейки = по 1 000 000.
    query.mockResolvedValueOnce({
      rows: [
        { l1: null, c1: null, l2: null, c2: null, g1: 1, g2: 1, value: 1_000_000 },
        { l1: 'Новая', c1: '#2563eb', l2: null, c2: null, g1: 0, g2: 1, value: 1_000_000 },
        { l1: null, c1: null, l2: 'Алиса', c2: null, g1: 1, g2: 0, value: 1_000_000 },
        { l1: null, c1: null, l2: 'Борис', c2: null, g1: 1, g2: 0, value: 1_000_000 },
        { l1: 'Новая', c1: '#2563eb', l2: 'Алиса', c2: null, g1: 0, g2: 0, value: 1_000_000 },
        { l1: 'Новая', c1: '#2563eb', l2: 'Борис', c2: null, g1: 0, g2: 0, value: 1_000_000 },
      ],
    });

    const res = await runReport({
      objectTypeKey: 'deal',
      dimension: { kind: 'status' },
      dimension2: { kind: 'assignee' },
      metric: { kind: 'sum', fieldKey: 'amount' },
      chartType: 'table',
    }, viewer);

    expect(res.total).toBe(1_000_000);
    expect(res.pivot!.grandTotal).toBe(1_000_000);
    expect(res.pivot!.rows[0]!.total).toBe(1_000_000);
    expect(res.pivot!.rows[0]!.values).toEqual([1_000_000, 1_000_000]);
    expect(res.pivot!.columns.map((c) => c.total)).toEqual([1_000_000, 1_000_000]);
  });

  it('сводная без assignee остаётся на прямом GROUPING SETS без CTE by_assignee', async () => {
    await runReport({
      objectTypeKey: 'deal',
      dimension: { kind: 'status' },
      dimension2: { kind: 'field', fieldKey: 'source' },
      metric: { kind: 'count' },
      chartType: 'table',
    }, viewer);

    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expectParamsMatchPlaceholders(sql, params);
    expect(sql).not.toContain('by_assignee');
    expect(sql).toContain('GROUP BY GROUPING SETS');
  });
});

describe('#713 / #601 / #602 / #603 — Filter DSL в runReport (between, multilist, TZ-даты, numeric ILIKE)', () => {
  it('#713: пустой и полупустой between по текстовому полю (title) отбрасывается без BETWEEN в SQL', async () => {
    for (const value of [['', ''], ['abc', ''], ['', 'xyz'], ['  ', '  ']]) {
      query.mockClear();
      await runReport({
        objectTypeKey: 'deal',
        dimension: { kind: 'status' },
        metric: { kind: 'count' },
        chartType: 'bar',
        filter: { logic: 'AND', items: [{ field: 'title', op: 'between', value }] },
      }, viewer);
      expect(query.mock.calls[0]![0]).not.toContain('BETWEEN');
    }
  });

  it('#601: runReport передаёт типы полей метамодели в compileFilter для multilist', async () => {
    await runReport({
      objectTypeKey: 'deal',
      dimension: { kind: 'status' },
      metric: { kind: 'count' },
      chartType: 'bar',
      filter: { logic: 'AND', items: [{ field: 'data.tags', op: 'eq', value: 'vip' }] },
    }, viewer);

    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expectParamsMatchPlaceholders(sql, params);
    expect(sql).toContain("jsonb_typeof(r.data->'tags') = 'array'");
    expect(sql).toContain("@> to_jsonb(ARRAY[$");
    expect(params).toContain('vip');
  });

  it('#602: runReport передаёт часовой пояс в compileFilter для календарных дат', async () => {
    await runReport({
      objectTypeKey: 'deal',
      dimension: { kind: 'status' },
      metric: { kind: 'count' },
      chartType: 'bar',
      filter: { logic: 'AND', items: [{ field: 'createdAt', op: 'lte', value: '2026-12-27' }] },
    }, viewer, { timeZone: 'Europe/Moscow' });

    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expectParamsMatchPlaceholders(sql, params);
    expect(sql).toContain('r.created_at < $');
    expect(params).toContain('2026-12-27T21:00:00.000Z');
  });

  it('#603: runReport корректно компилирует contains / startswith по числовым полям', async () => {
    await runReport({
      objectTypeKey: 'deal',
      dimension: { kind: 'status' },
      metric: { kind: 'count' },
      chartType: 'bar',
      filter: {
        logic: 'AND',
        items: [
          { field: 'id', op: 'contains', value: 77 },
          { field: 'data.amount', op: 'startswith', value: 15 },
        ],
      },
    }, viewer);

    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expectParamsMatchPlaceholders(sql, params);
    expect(sql).toContain('r.id::text ILIKE $');
    expect(sql).toContain("r.data->>'amount' ILIKE $");
    expect(params).toContain('%77%');
    expect(params).toContain('15%');
  });
});

describe('#543 — безопасные лимиты выгрузки строк/колонок в runReport', () => {
  it('по умолчанию плоский отчёт использует LIMIT 50, а для экспорта допускает до EXPORT_MAX_FLAT_ROWS с жёстким потолком', async () => {
    const cfg: ReportConfig = {
      objectTypeKey: 'deal',
      dimension: { kind: 'status' },
      metric: { kind: 'count' },
      chartType: 'bar',
    };

    await runReport(cfg, viewer);
    expect(query.mock.calls[0]![0]).toContain(`LIMIT ${MAX_FLAT_ROWS}`);

    query.mockClear();
    await runReport(cfg, viewer, { maxFlatRows: EXPORT_MAX_FLAT_ROWS });
    expect(query.mock.calls[0]![0]).toContain(`LIMIT ${EXPORT_MAX_FLAT_ROWS}`);

    // Чрезмерный лимит зажимается безопасным потолком EXPORT_MAX_FLAT_ROWS.
    query.mockClear();
    await runReport(cfg, viewer, { maxFlatRows: 999_999 });
    expect(query.mock.calls[0]![0]).toContain(`LIMIT ${EXPORT_MAX_FLAT_ROWS}`);
  });

  it('сводная с расширенными лимитами не обрезает >50 строк и >30 колонок, а сверх лимита честно считает truncated*', async () => {
    const pivotRows: Array<Record<string, unknown>> = [
      { l1: null, c1: null, l2: null, c2: null, g1: 1, g2: 1, value: 60 },
    ];
    for (let i = 1; i <= 60; i++) {
      pivotRows.push({ l1: `R${i}`, c1: null, l2: null, c2: null, g1: 0, g2: 1, value: 1 });
    }
    for (let j = 1; j <= 35; j++) {
      pivotRows.push({ l1: null, c1: null, l2: `C${j}`, c2: null, g1: 1, g2: 0, value: 1 });
    }

    const pivotCfg: ReportConfig = {
      objectTypeKey: 'deal',
      dimension: { kind: 'field', fieldKey: 'source' },
      dimension2: { kind: 'status' },
      metric: { kind: 'count' },
      chartType: 'table',
    };

    query.mockResolvedValueOnce({ rows: pivotRows });
    const uiRes = await runReport(pivotCfg, viewer);
    expect(uiRes.pivot!.rows).toHaveLength(50);
    expect(uiRes.pivot!.columns).toHaveLength(30);
    expect(uiRes.pivot!.truncatedRows).toBe(10);
    expect(uiRes.pivot!.truncatedColumns).toBe(5);

    query.mockResolvedValueOnce({ rows: pivotRows });
    const exportRes = await runReport(pivotCfg, viewer, {
      maxPivotRows: EXPORT_MAX_PIVOT_ROWS,
      maxPivotColumns: EXPORT_MAX_PIVOT_COLUMNS,
    });
    expect(exportRes.pivot!.rows).toHaveLength(60);
    expect(exportRes.pivot!.columns).toHaveLength(35);
    expect(exportRes.pivot!.truncatedRows).toBe(0);
    expect(exportRes.pivot!.truncatedColumns).toBe(0);
  });
});
