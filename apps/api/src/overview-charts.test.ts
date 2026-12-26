import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runReport, type ReportConfig } from './reports.js';
import { drillDownRecords } from './reports-drill.js';

const { query, check, scope } = vi.hoisted(() => ({
  query: vi.fn(),
  check: vi.fn(),
  scope: (user: { userId: number }, params: unknown[]) => `AND visible_to(r.id, $${params.push(user.userId)})`,
}));
vi.mock('./db.js', () => ({ pool: { query } }));
vi.mock('./permission-context.js', () => ({
  runWithActorPermissions: (_id: number, fn: () => unknown) => fn(),
}));
vi.mock('./metamodel.js', () => ({ accountId: async () => 3, getObjectTypeByKey: async () => ({ fields: [] }) }));
vi.mock('./permissions.js', () => ({ assertFieldsViewable: check }));
vi.mock('./records/scope.js', () => ({ recordReadScopeSql: scope }));
vi.mock('./records.js', () => ({ recordReadScopeSql: scope }));
vi.mock('./user-timezone.js', () => ({ datesTimeZone: async () => 'Asia/Yakutsk' }));
vi.mock('./filter.js', () => ({ compileFilter: () => ({ sql: 'TRUE' }), filterDataKeys: () => [] }));

const viewer = { userId: 31, isStaff: true, role: 'member' as const };
const dates = { dateFrom: '2026-10-12T15:00:00.000Z', dateTo: '2026-10-19T15:00:00.000Z' };
const sales: ReportConfig = {
  objectTypeKey: 'deal', dimension: { kind: 'date', dateGranularity: 'day' }, metric: { kind: 'sum', fieldKey: 'amount' }, chartType: 'line',
};
beforeEach(() => {
  check.mockReset();
  query.mockReset().mockImplementation(async (sql: string) => {
    if (sql.includes('label_raw')) return { rows: [{ label_raw: new Date(dates.dateFrom), value: 700, record_count: 26 }] };
    if (sql.includes('SELECT DISTINCT ON (r.id)')) return { rows: [{ id: 8, createdAt: dates.dateFrom }] };
    return { rows: [{ n: 26, value: 700 }] };
  });
});

describe('Окно и срез графиков «Обзора»', () => {
  it.each([
    ['mine', 7, 'r.author_id ='], ['team', 7, 'r.team_id ='],
    ['team', undefined, 'team_members WHERE user_id ='], ['all', 7, 'visible_to(r.id'],
  ] as const)('график и список сделок используют %s с командой %s', async (overviewScope, teamId, fragment) => {
    const opts = { ...dates, teamId, overviewScope };
    const chart = await runReport(sales, viewer, opts);
    expect(chart.rows[0]).toMatchObject({ value: 700, recordCount: 26, key: dates.dateFrom });
    const data = await drillDownRecords(sales, viewer, { ...opts, page: 2, limit: 25 }, chart.rows[0]!.key!, null);
    expect(data.total).toBe(chart.rows[0]!.recordCount);
    expect(data.rows).toHaveLength(1);
    expect(query.mock.calls.at(-1)![1].slice(-2)).toEqual([25, 25]);
    for (const [sql, params] of query.mock.calls) {
      expect(sql).toContain(fragment);
      expect(sql).toContain('visible_to(r.id');
      expect(sql).toContain('r.account_id = $1 AND r.deleted_at IS NULL');
      expect(sql).toContain('r.delete_requested_at IS NULL');
      expect(params.slice(0, 4)).toEqual([3, 'deal', dates.dateFrom, dates.dateTo]);
      if (overviewScope === 'mine' || overviewScope === 'all') expect(sql).not.toContain('r.team_id');
    }
    expect(query.mock.calls[0]![0]).toContain('count(DISTINCT r.id)::int AS record_count');
    expect(query.mock.calls.at(-1)![0]).toContain('::timestamptz');
  });

  it('клик и график одинаково проверяют доступ к денежному полю', async () => {
    check.mockRejectedValue(Object.assign(new Error('Нет доступа'), { status: 403 }));
    await expect(runReport(sales, viewer, dates)).rejects.toMatchObject({ status: 403 });
    await expect(drillDownRecords(sales, viewer, dates, dates.dateFrom, null)).rejects.toMatchObject({ status: 403 });
    expect(query).not.toHaveBeenCalled();
    expect(check).toHaveBeenCalledWith('deal', 'member', expect.arrayContaining(['amount']));
  });

  it('отсутствующий и пустой источник объединены по той же метке, что и в списке', async () => {
    await runReport({ ...sales, dimension: { kind: 'field', fieldKey: 'source' }, metric: { kind: 'count' } }, viewer, dates);
    expect(query.mock.calls[0]![0]).toContain('GROUP BY COALESCE(NULLIF(r.data->>');
  });

  it('одноимённые исполнители одной задачи не удваивают столбец и общий итог', async () => {
    const cfg: ReportConfig = { objectTypeKey: 'task', dimension: { kind: 'assignee' }, chartType: 'bar', metric: { kind: 'count' } };
    const opts = { ...dates, teamId: 7 };
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('label_raw')) return { rows: [{ label_raw: 'Ирина', value: 1 }] };
      if (sql.includes('SELECT DISTINCT ON (r.id)')) return { rows: [{ id: 8, createdAt: dates.dateFrom }] };
      if (sql.includes('AS n')) return { rows: [{ n: 1 }] };
      return { rows: [{ value: sql.includes('count(DISTINCT r.id)') ? 1 : 2 }] };
    });
    const chart = await runReport(cfg, viewer, opts);
    const group = await drillDownRecords(cfg, viewer, opts, 'Ирина', null);
    const all = await drillDownRecords(cfg, viewer, opts, null, null);
    expect(chart.rows[0]!.value).toBe(group.total);
    expect(chart.total).toBe(all.total);
    expect(chart.total).toBe(1);
    for (const [sql] of query.mock.calls.slice(0, 2)) {
      expect(sql).toContain('count(DISTINCT r.id)::float AS value');
    }
    for (const [sql] of query.mock.calls) {
      expect(sql).toContain("task_executor.role = 'assignee'");
      expect(sql).toContain('r.team_id =');
    }
  });
});
