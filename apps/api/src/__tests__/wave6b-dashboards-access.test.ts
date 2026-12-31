import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReportConfig } from '../reports.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  currentPermissionActor: vi.fn<() => number | null>(() => null),
  visibleReportDefinitions: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../permission-context.js', () => ({
  currentPermissionActor: mocks.currentPermissionActor,
}));
vi.mock('../reports.js', () => ({
  canManageOwnedEntity: (
    createdBy: number | null | undefined,
    actor: { userId: number; role: string },
  ) => actor.role === 'owner' || actor.role === 'admin' || (createdBy != null && Number(createdBy) === actor.userId),
  visibleReportDefinitions: mocks.visibleReportDefinitions,
}));

import {
  addDashboardItem,
  deleteDashboard,
  listDashboards,
  removeDashboardItem,
  renameDashboard,
  setDashboardItemWidth,
} from '../dashboards.js';
import { runWithActingRole } from '../auth/acting-role.js';

const CFG_SHARED: ReportConfig = {
  objectTypeKey: 'task',
  dimension: { kind: 'status' },
  metric: { kind: 'count' },
  chartType: 'bar',
};
const CFG_PRIVATE: ReportConfig = {
  objectTypeKey: 'deal',
  dimension: { kind: 'status' },
  metric: { kind: 'sum', fieldKey: 'amount' },
  filter: { op: 'and', items: [{ field: 'title', op: 'contains', value: 'Секретный клиент' }] },
  chartType: 'bar',
};
const CFG_HIDDEN_FIELD: ReportConfig = {
  objectTypeKey: 'deal',
  dimension: { kind: 'field', fieldKey: 'margin' },
  metric: { kind: 'sum', fieldKey: 'margin' },
  chartType: 'bar',
};

const ALICE = { userId: 10, role: 'member' as const };
const BOB = { userId: 20, role: 'member' as const };
const ADMIN = { userId: 1, role: 'admin' as const };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.currentPermissionActor.mockReturnValue(null);
  mocks.visibleReportDefinitions.mockImplementation(async (configs: readonly ReportConfig[]) => new Set(configs));
});

describe('#613 дашборды: изоляция личных (shared=false) и недоступных отчётов', () => {
  it('скрывает чужой личный отчёт (название, reportId, config) от другого участника в SQL и в ответе', async () => {
    const executed: Array<{ sql: string; params?: unknown[] }> = [];
    mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      executed.push({ sql, params });
      if (sql.includes('FROM dashboards')) {
        return {
          rows: [
            { id: 1, name: 'Общий дашборд', createdBy: 1, createdAt: '2026-12-01T00:00:00Z' },
            { id: 2, name: 'Личный дашборд Алисы', createdBy: 10, createdAt: '2026-12-02T00:00:00Z' },
          ],
        };
      }
      if (sql.includes('FROM dashboard_items i')) {
        // Возвращаем все строки, чтобы проверить также JS defense-in-depth фильтр.
        return {
          rows: [
            {
              id: 101, dashboardId: 1, reportId: 50, reportName: 'Общий отчёт',
              config: CFG_SHARED, position: 0, width: 1, reportShared: true, reportCreatedBy: 10,
            },
            {
              id: 102, dashboardId: 1, reportId: 51, reportName: 'Секретный отчёт Алисы',
              config: CFG_PRIVATE, position: 1, width: 2, reportShared: false, reportCreatedBy: 10,
            },
            {
              id: 103, dashboardId: 2, reportId: 51, reportName: 'Секретный отчёт Алисы',
              config: CFG_PRIVATE, position: 0, width: 1, reportShared: false, reportCreatedBy: 10,
            },
          ],
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const forBob = await listDashboards(BOB);
    const itemsQuery = executed.find((q) => q.sql.includes('FROM dashboard_items i'))!;
    expect(itemsQuery.sql).toContain('(r.shared IS NOT FALSE OR r.created_by = $2)');
    expect(itemsQuery.params).toEqual([1, BOB.userId]);

    // Боб видит только общий дашборд и только общий отчёт; личный дашборд Алисы и её личный отчёт не утекают.
    expect(forBob).toHaveLength(1);
    expect(forBob[0]?.id).toBe(1);
    expect(forBob[0]?.hasHiddenItems).toBe(true);
    expect(forBob[0]?.items.map((it) => it.reportId)).toEqual([50]);
    expect(JSON.stringify(forBob)).not.toContain('Секретный отчёт Алисы');
    expect(JSON.stringify(forBob)).not.toContain('Секретный клиент');
  });

  it('автор личного отчёта и администратор видят его на дашборде', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM dashboards')) {
        return { rows: [{ id: 2, name: 'Личный дашборд Алисы', createdBy: 10, createdAt: '2026-12-02T00:00:00Z' }] };
      }
      if (sql.includes('FROM dashboard_items i')) {
        return {
          rows: [{
            id: 103, dashboardId: 2, reportId: 51, reportName: 'Секретный отчёт Алисы',
            config: CFG_PRIVATE, position: 0, width: 1, reportShared: false, reportCreatedBy: 10,
          }],
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const forAlice = await listDashboards(ALICE);
    expect(forAlice).toHaveLength(1);
    expect(forAlice[0]?.items.map((it) => it.reportName)).toEqual(['Секретный отчёт Алисы']);

    const forAdmin = await listDashboards(ADMIN);
    expect(forAdmin).toHaveLength(1);
    expect(forAdmin[0]?.items.map((it) => it.reportName)).toEqual(['Секретный отчёт Алисы']);
  });

  it('при вызове listDashboards() без actor (как в reports-routes.ts) берёт пользователя из ALS и скрывает чужие личные отчёты', async () => {
    mocks.currentPermissionActor.mockReturnValue(BOB.userId);
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT role FROM users')) {
        return { rows: [{ role: 'member' }] };
      }
      if (sql.includes('FROM dashboards')) {
        return { rows: [{ id: 1, name: 'Общий', createdBy: 1, createdAt: '2026-12-01T00:00:00Z' }] };
      }
      if (sql.includes('FROM dashboard_items i')) {
        return {
          rows: [
            {
              id: 101, dashboardId: 1, reportId: 50, reportName: 'Общий',
              config: CFG_SHARED, position: 0, width: 1, reportShared: true, reportCreatedBy: 1,
            },
            {
              id: 102, dashboardId: 1, reportId: 51, reportName: 'Личный Алисы',
              config: CFG_PRIVATE, position: 1, width: 1, reportShared: false, reportCreatedBy: 10,
            },
          ],
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const boards = await listDashboards();
    expect(boards).toHaveLength(1);
    expect(boards[0]?.items.map((it) => it.reportId)).toEqual([50]);
  });

  it('фильтрует виджеты со скрытыми для участника полями через visibleReportDefinitions', async () => {
    mocks.visibleReportDefinitions.mockImplementation(async (configs: readonly ReportConfig[]) => (
      new Set(configs.filter((c) => c.metric.fieldKey !== 'margin'))
    ));
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM dashboards')) {
        return { rows: [{ id: 1, name: 'Финансы', createdBy: 1, createdAt: '2026-12-01T00:00:00Z' }] };
      }
      if (sql.includes('FROM dashboard_items i')) {
        return {
          rows: [
            {
              id: 104, dashboardId: 1, reportId: 60, reportName: 'Маржа',
              config: CFG_HIDDEN_FIELD, position: 0, width: 1, reportShared: true, reportCreatedBy: 1,
            },
          ],
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const boards = await listDashboards(BOB);
    expect(boards).toEqual([]);
  });

  it('addDashboardItem отклоняет 404 добавление чужого личного отчёта или отчёта со скрытым полем', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT created_by')) return { rows: [{ createdBy: BOB.userId }] };
      if (sql.includes('FROM dashboards d, reports r')) {
        return { rows: [{ config: CFG_PRIVATE, reportShared: false, reportCreatedBy: ALICE.userId }] };
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(addDashboardItem(2, 51, 1, BOB)).rejects.toMatchObject({ status: 404 });

    // Отчёт со скрытым полем также отклоняется 404.
    mocks.visibleReportDefinitions.mockResolvedValueOnce(new Set());
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT created_by')) return { rows: [{ createdBy: BOB.userId }] };
      if (sql.includes('FROM dashboards d, reports r')) {
        return { rows: [{ config: CFG_HIDDEN_FIELD, reportShared: true, reportCreatedBy: ADMIN.userId }] };
      }
      return { rows: [], rowCount: 0 };
    });
    await expect(addDashboardItem(2, 60, 1, BOB)).rejects.toMatchObject({ status: 404 });

    // Свой личный отчёт на свой дашборд добавить можно.
    mocks.visibleReportDefinitions.mockImplementation(async (configs: readonly ReportConfig[]) => new Set(configs));
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT created_by')) return { rows: [{ createdBy: ALICE.userId }] };
      if (sql.includes('FROM dashboards d, reports r')) {
        return { rows: [{ config: CFG_PRIVATE, reportShared: false, reportCreatedBy: ALICE.userId }] };
      }
      return { rows: [], rowCount: 1 };
    });
    await expect(addDashboardItem(2, 51, 1, ALICE)).resolves.toBeUndefined();
  });

  it('setDashboardItemWidth, removeDashboardItem, renameDashboard и deleteDashboard не дают участнику трогать скрытый чужой личный или скрытый по полям виджет', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT d.created_by')) {
        return {
          rows: [{
            createdBy: BOB.userId,
            reportShared: false,
            reportCreatedBy: ALICE.userId,
            reportConfig: CFG_PRIVATE,
          }],
        };
      }
      if (sql.includes('FROM dashboard_items i')) {
        return {
          rows: [{
            config: CFG_PRIVATE,
            reportShared: false,
            reportCreatedBy: ALICE.userId,
          }],
        };
      }
      if (sql.includes('SELECT created_by')) return { rows: [{ createdBy: BOB.userId }] };
      return { rows: [], rowCount: 0 };
    });

    await expect(setDashboardItemWidth(102, 2, BOB)).rejects.toMatchObject({ status: 404 });
    await expect(removeDashboardItem(102, BOB)).rejects.toMatchObject({ status: 404 });
    await expect(renameDashboard(2, 'Новое имя', BOB)).rejects.toMatchObject({ status: 404 });
    await expect(deleteDashboard(2, undefined, BOB)).rejects.toMatchObject({ status: 404 });

    // То же для карточки со скрытым полем (shared = true, но поле margin скрыто от member).
    mocks.visibleReportDefinitions.mockImplementation(async (configs: readonly ReportConfig[]) => (
      new Set(configs.filter((c) => c.metric.fieldKey !== 'margin'))
    ));
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM dashboard_items i')) {
        return {
          rows: [
            { config: CFG_SHARED, reportShared: true, reportCreatedBy: BOB.userId },
            { config: CFG_HIDDEN_FIELD, reportShared: true, reportCreatedBy: ADMIN.userId },
          ],
        };
      }
      if (sql.includes('SELECT created_by')) return { rows: [{ createdBy: BOB.userId }] };
      return { rows: [], rowCount: 0 };
    });
    await expect(renameDashboard(2, 'Новое имя', BOB)).rejects.toMatchObject({ status: 404 });
    await expect(deleteDashboard(2, undefined, BOB)).rejects.toMatchObject({ status: 404 });
  });

  it('H2: без actor и без ALS-актора dashboards.ts закрывается fail-closed и учитывает actingRole', async () => {
    mocks.currentPermissionActor.mockReturnValue(null);
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM dashboards')) {
        return { rows: [{ id: 2, name: 'Личный', createdBy: 10, createdAt: '2026-12-02T00:00:00Z' }] };
      }
      if (sql.includes('FROM dashboard_items i')) {
        return {
          rows: [{
            id: 103, dashboardId: 2, reportId: 51, reportName: 'Секретный',
            config: CFG_PRIVATE, position: 0, width: 1, reportShared: false, reportCreatedBy: 10,
          }],
        };
      }
      if (sql.includes('SELECT created_by')) return { rows: [{ createdBy: 10 }] };
      return { rows: [], rowCount: 0 };
    });

    // Без актора — приватный отчёт и приватный дашборд скрыты, мутации запрещены (404/403).
    expect(await listDashboards()).toEqual([]);
    await expect(renameDashboard(2, 'Хак')).rejects.toMatchObject({ status: 404 });
    await expect(deleteDashboard(2)).rejects.toMatchObject({ status: 404 });

    // Внутри actingRole('member') для userId=1 (чьё поле в users='admin') listDashboards ограничивает как member.
    mocks.currentPermissionActor.mockReturnValue(ADMIN.userId);
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT role FROM users')) return { rows: [{ role: 'admin' }] };
      if (sql.includes('FROM dashboards')) {
        return { rows: [{ id: 1, name: 'Смешанный', createdBy: 1, createdAt: '2026-12-01T00:00:00Z', hasPrivateHidden: true }] };
      }
      if (sql.includes('FROM dashboard_items i')) {
        return {
          rows: [
            {
              id: 101, dashboardId: 1, reportId: 50, reportName: 'Общий',
              config: CFG_SHARED, position: 0, width: 1, reportShared: true, reportCreatedBy: 1,
            },
            {
              id: 102, dashboardId: 1, reportId: 51, reportName: 'Личный Алисы',
              config: CFG_PRIVATE, position: 1, width: 1, reportShared: false, reportCreatedBy: 10,
            },
          ],
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const capped = await runWithActingRole({ userId: ADMIN.userId, role: 'member' }, () => listDashboards());
    expect(capped).toHaveLength(1);
    expect(capped[0]?.hasHiddenItems).toBe(true);
    expect(capped[0]?.items.map((it) => it.reportId)).toEqual([50]);
  });
});
