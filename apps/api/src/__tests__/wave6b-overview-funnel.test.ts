import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records/scope.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  hiddenFieldKeys: vi.fn(async () => new Set<string>()),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({
  accountId: async () => 1,
  getObjectTypeByKey: async (key: string) => (
    key === 'task'
      ? { id: 10, key: 'task', name: 'Задача', status_set_id: 1, fields: [] }
      : key === 'deal'
        ? { id: 20, key: 'deal', name: 'Сделка', status_set_id: 2, fields: [] }
        : null
  ),
}));
vi.mock('../user-timezone.js', () => ({ datesTimeZone: async () => 'UTC' }));
vi.mock('../permissions.js', () => ({ hiddenFieldKeys: mocks.hiddenFieldKeys }));
vi.mock('../records.js', () => ({
  recordReadScopeSql: () => '',
}));
vi.mock('../records/scope.js', () => ({
  recordReadScopeSql: () => '',
  withRecordActor: async (_id: number, fn: () => Promise<unknown>) => fn(),
}));

import { getFunnel } from '../records/funnel.js';
import { getOverview, getOverviewRecords } from '../overview.js';

const VIEWER: Viewer = { userId: 7, role: 'admin', isStaff: true };

function sqls(): string[] {
  return mocks.query.mock.calls.map(([sql]) => String(sql));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.hiddenFieldKeys.mockResolvedValue(new Set());
  mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });
});

describe('#657 воронка и обзор: первый назначенный исполнитель (assigned_seq), а не меньший user_id', () => {
  it('getFunnel сортирует ответственного сделки по ra.assigned_seq ASC', async () => {
    await getFunnel('deal', VIEWER);
    const ownerQuery = sqls().find((s) => s.includes('FROM record_assignees ra'));
    expect(ownerQuery).toBeDefined();
    expect(ownerQuery).toContain('ORDER BY ra.assigned_seq ASC, ra.user_id ASC LIMIT 1');
    expect(ownerQuery).not.toContain('ORDER BY ra.user_id LIMIT 1');
  });

  it('getOverview (topOwners) и getOverviewRecords (wonDeals) сортируют по ra.assigned_seq ASC', async () => {
    await getOverview(VIEWER, { period: 'week', scope: 'all', taskScope: 'mine' });
    const topOwnersQuery = sqls().find((s) => s.includes('AS "wonSum"'));
    expect(topOwnersQuery).toBeDefined();
    expect(topOwnersQuery).toContain('ORDER BY ra.assigned_seq ASC, ra.user_id ASC LIMIT 1');
    expect(topOwnersQuery).not.toContain('ORDER BY ra.user_id LIMIT 1');

    mocks.query.mockClear();
    await getOverviewRecords(VIEWER, {
      period: 'week', scope: 'all', taskScope: 'mine', kind: 'wonDeals', ownerId: 7, page: 1, limit: 25,
    });
    const wonQuery = sqls().find((s) => s.includes('FROM record_assignees ra'));
    expect(wonQuery).toBeDefined();
    expect(wonQuery).toContain('ORDER BY ra.assigned_seq ASC, ra.user_id ASC LIMIT 1');
  });
});

describe('#614 обзор: подписи плиток и историческое сравнение в срезах «Я постановщик» и «Наблюдаю»', () => {
  it('в срезе «Я постановщик» (created) подписывает плитки «(я постановщик)» и считает прошлое по постановщику', async () => {
    const res = await getOverview(VIEWER, { period: 'week', scope: 'all', taskScope: 'created' });
    const labels = Object.fromEntries(res.kpis.map((k) => [k.key, k.label]));
    expect(labels.openTasks).toBe('Открытые задачи (я постановщик)');
    expect(labels.todayDue).toBe('Срок сегодня (я постановщик)');
    expect(labels.overdue).toBe('Просрочено — всего (я постановщик)');

    const taskCountQueries = sqls().filter((s) => s.includes('SELECT COUNT(r.id)::int AS n'));
    expect(taskCountQueries).toHaveLength(6);
    const asOfQueries = taskCountQueries.filter((s) => s.includes("ch->>'key' = 'authorId'"));
    expect(asOfQueries).toHaveLength(3);
    for (const q of taskCountQueries) {
      expect(q).not.toContain("role = 'assignee'");
    }
  });

  it('в срезе «Наблюдаю» (watching) подписывает плитки «(наблюдаю)» и считает прошлое по роли auditor', async () => {
    const res = await getOverview(VIEWER, { period: 'week', scope: 'all', taskScope: 'watching' });
    const labels = Object.fromEntries(res.kpis.map((k) => [k.key, k.label]));
    expect(labels.openTasks).toBe('Открытые задачи (наблюдаю)');
    expect(labels.todayDue).toBe('Срок сегодня (наблюдаю)');
    expect(labels.overdue).toBe('Просрочено — всего (наблюдаю)');

    const taskCountQueries = sqls().filter((s) => s.includes('SELECT COUNT(r.id)::int AS n'));
    expect(taskCountQueries).toHaveLength(6);
    const auditorAsOf = taskCountQueries.filter((s) => s.includes("aa.payload->>'role' = 'auditor'"));
    expect(auditorAsOf).toHaveLength(3);
    for (const q of taskCountQueries) {
      expect(q).not.toContain("role = 'assignee'");
    }
  });
});
