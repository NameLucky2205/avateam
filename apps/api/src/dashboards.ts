// Дашборды: набор сохранённых отчётов на одном экране.
//
// Карточка — ссылка на отчёт, а не копия его конфигурации: правка отчёта
// должна доходить до дашборда, иначе на экране висели бы устаревшие цифры под
// прежним названием. Конфиг отдаётся вместе с карточкой, чтобы экран не делал
// второй запрос за каждым отчётом.
import { z } from 'zod';
import { pool } from './db.js';
import { accountId } from './metamodel.js';
import { actingRole } from './auth/acting-role.js';
import type { Role } from './auth/sessions.js';
import { currentPermissionActor } from './permission-context.js';
import { canManageOwnedEntity, visibleReportDefinitions, type ReportConfig } from './reports.js';

export interface DashboardActor {
  userId: number;
  role: Role;
}

/** Карточка дашборда: ссылка на отчёт плюс его конфигурация для показа. */
export interface DashboardItem {
  id: number;
  reportId: number;
  reportName: string;
  config: ReportConfig;
  position: number;
  width: 1 | 2;
}

export interface Dashboard {
  id: number;
  name: string;
  createdBy?: number | null;
  items: DashboardItem[];
  /** Есть ли на дашборде карточки, скрытые от текущего пользователя. */
  hasHiddenItems?: boolean;
  createdAt: string;
}

export const dashboardNameSchema = z.string().trim().min(1).max(120);
export const dashboardItemSchema = z.object({
  reportId: z.number().int().positive(),
  width: z.union([z.literal(1), z.literal(2)]).optional(),
});

interface BoardRow {
  id: number;
  name: string;
  createdBy?: number | null;
  createdAt: Date | string;
  hasPrivateHidden?: boolean;
}
interface ItemRow {
  id: number;
  dashboardId: number;
  reportId: number;
  reportName: string;
  config: ReportConfig | null;
  position: number;
  width: number;
  reportShared?: boolean | null;
  reportCreatedBy?: number | null;
}

function iso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function ambientActorId(): number | null {
  try {
    return currentPermissionActor();
  } catch {
    return null;
  }
}

/**
 * Fail-closed актор: без явного actor и без ALS-контекста доступа к приватным
 * отчётам и операциям изменения дашбордов нет.
 */
const FAIL_CLOSED_ACTOR: DashboardActor = { userId: -1, role: 'member' };

/**
 * Определить текущего пользователя: явный actor, иначе ALS-контекст запроса.
 * При отсутствии актора или сбое чтения роли срабатывает fail-closed ('member', userId=-1).
 * Учитывает потолок роли текущего запроса (actingRole).
 */
async function resolveActor(acc: number, actor?: DashboardActor): Promise<DashboardActor> {
  if (actor) {
    const userId = typeof actor.userId === 'number' && Number.isFinite(actor.userId) ? actor.userId : -1;
    const rawRole: Role = actor.role === 'owner' || actor.role === 'admin' ? actor.role : 'member';
    const role = actingRole(userId > 0 ? userId : null, rawRole);
    return { userId, role };
  }
  const userId = ambientActorId();
  if (userId == null) return FAIL_CLOSED_ACTOR;
  const row = (await pool.query(
    'SELECT role FROM users WHERE id = $1 AND account_id = $2',
    [userId, acc],
  )).rows[0] as { role?: Role } | undefined;
  const rawRole: Role = row?.role === 'owner' || row?.role === 'admin' ? row.role : 'member';
  return { userId, role: actingRole(userId, rawRole) };
}

function isReportAccessibleToMember(
  shared: boolean | null | undefined,
  reportCreatedBy: number | null | undefined,
  userId: number,
): boolean {
  if (shared !== false) return true;
  return reportCreatedBy != null && userId > 0 && Number(reportCreatedBy) === userId;
}

/** Дашборды аккаунта вместе с карточками (один запрос на карточки). */
export async function listDashboards(actor?: DashboardActor): Promise<Dashboard[]> {
  const acc = await accountId();
  const effectiveActor = await resolveActor(acc, actor);
  const restrictMember = effectiveActor.role === 'member';
  const boards = (await pool.query(
    restrictMember
      ? `SELECT d.id, d.name, d.created_by AS "createdBy", d.created_at AS "createdAt",
                EXISTS (
                  SELECT 1 FROM dashboard_items di
                    JOIN reports r ON r.id = di.report_id AND r.account_id = d.account_id
                   WHERE di.dashboard_id = d.id
                     AND r.shared IS FALSE AND (r.created_by IS NULL OR r.created_by <> $2)
                ) AS "hasPrivateHidden"
           FROM dashboards d
          WHERE d.account_id = $1 ORDER BY d.name`
      : `SELECT id, name, created_by AS "createdBy", created_at AS "createdAt" FROM dashboards
          WHERE account_id = $1 ORDER BY name`,
    restrictMember ? [acc, effectiveActor.userId] : [acc]
  )).rows as BoardRow[];
  if (boards.length === 0) return [];

  const hiddenBoardIds = new Set<number>();
  if (restrictMember) {
    for (const b of boards) {
      if (b.hasPrivateHidden) hiddenBoardIds.add(Number(b.id));
    }
  }

  const items = (await pool.query(
    `SELECT i.id, i.dashboard_id AS "dashboardId", i.report_id AS "reportId",
            r.name AS "reportName", r.config, i.position, i.width,
            r.shared AS "reportShared", r.created_by AS "reportCreatedBy"
       FROM dashboard_items i
       JOIN dashboards d ON d.id = i.dashboard_id
       JOIN reports r ON r.id = i.report_id
      WHERE d.account_id = $1 AND r.account_id = $1${
        restrictMember ? ' AND (r.shared IS NOT FALSE OR r.created_by = $2)' : ''
      }
      ORDER BY i.position, i.id`,
    restrictMember ? [acc, effectiveActor.userId] : [acc]
  )).rows as ItemRow[];

  const accessibleRows: ItemRow[] = [];
  for (const it of items) {
    if (restrictMember && !isReportAccessibleToMember(it.reportShared, it.reportCreatedBy, effectiveActor.userId)) {
      hiddenBoardIds.add(Number(it.dashboardId));
      continue;
    }
    accessibleRows.push(it);
  }

  const builtItems = accessibleRows.map((it) => ({
    dashboardId: Number(it.dashboardId),
    item: {
      id: Number(it.id),
      reportId: Number(it.reportId),
      reportName: it.reportName,
      config: (it.config ?? {}) as ReportConfig,
      position: it.position,
      width: (it.width === 2 ? 2 : 1) as 1 | 2,
    },
  }));

  const visibleConfigs = restrictMember && builtItems.length > 0
    ? await visibleReportDefinitions(builtItems.map((entry) => entry.item.config), effectiveActor.role)
    : null;

  const byBoard = new Map<number, DashboardItem[]>();
  for (const entry of builtItems) {
    if (visibleConfigs && !visibleConfigs.has(entry.item.config)) {
      hiddenBoardIds.add(entry.dashboardId);
      continue;
    }
    const list = byBoard.get(entry.dashboardId) ?? [];
    list.push(entry.item);
    byBoard.set(entry.dashboardId, list);
  }

  const mapped: Dashboard[] = boards.map((b) => {
    const id = Number(b.id);
    return {
      id,
      name: b.name,
      ...(b.createdBy !== undefined ? { createdBy: b.createdBy == null ? null : Number(b.createdBy) } : {}),
      items: byBoard.get(id) ?? [],
      hasHiddenItems: restrictMember ? hiddenBoardIds.has(id) : false,
      createdAt: iso(b.createdAt),
    };
  });

  if (!restrictMember) return mapped;
  return mapped.filter((b) => (
    b.items.length > 0 || (!b.hasHiddenItems && canManageOwnedEntity(b.createdBy, effectiveActor))
  ));
}

async function assertNoHiddenDashboardItems(
  acc: number,
  dashboardId: number,
  actor: DashboardActor,
): Promise<void> {
  if (actor.role !== 'member') return;
  const rows = (await pool.query(
    `SELECT r.config, r.shared AS "reportShared", r.created_by AS "reportCreatedBy"
       FROM dashboard_items i
       JOIN reports r ON r.id = i.report_id
      WHERE i.dashboard_id = $1 AND r.account_id = $2`,
    [dashboardId, acc],
  )).rows as Array<{
    config: ReportConfig | null;
    reportShared?: boolean | null;
    reportCreatedBy?: number | null;
  }>;
  if (rows.length === 0) return;
  for (const row of rows) {
    if (!isReportAccessibleToMember(row.reportShared, row.reportCreatedBy, actor.userId)) {
      throw Object.assign(new Error('Дашборд не найден'), { status: 404 });
    }
  }
  const configs = rows.map((row) => (row.config ?? {}) as ReportConfig);
  const visible = await visibleReportDefinitions(configs, actor.role);
  if (configs.some((cfg) => !visible.has(cfg))) {
    throw Object.assign(new Error('Дашборд не найден'), { status: 404 });
  }
}

async function assertDashboardOwner(acc: number, dashboardId: number, actor: DashboardActor): Promise<void> {
  if (actor.role === 'owner' || actor.role === 'admin') return;
  const row = (await pool.query(
    'SELECT created_by AS "createdBy" FROM dashboards WHERE id = $1 AND account_id = $2',
    [dashboardId, acc]
  )).rows[0] as { createdBy: number | null } | undefined;
  if (!row) throw Object.assign(new Error('Дашборд не найден'), { status: 404 });
  if (!canManageOwnedEntity(row.createdBy, actor)) {
    throw Object.assign(new Error('Изменять или удалять чужой дашборд может только его автор или администратор'), { status: 403 });
  }
}

async function assertDashboardItemOwner(acc: number, itemId: number, actor: DashboardActor): Promise<void> {
  if (actor.role === 'owner' || actor.role === 'admin') return;
  const row = (await pool.query(
    `SELECT d.created_by AS "createdBy",
            r.shared AS "reportShared", r.created_by AS "reportCreatedBy", r.config AS "reportConfig"
       FROM dashboard_items i
       JOIN dashboards d ON d.id = i.dashboard_id
       JOIN reports r ON r.id = i.report_id
      WHERE i.id = $1 AND d.account_id = $2 AND r.account_id = $2`,
    [itemId, acc]
  )).rows[0] as {
    createdBy: number | null;
    reportShared?: boolean | null;
    reportCreatedBy?: number | null;
    reportConfig?: ReportConfig | null;
  } | undefined;
  if (!row) throw Object.assign(new Error('Карточка не найдена'), { status: 404 });
  if (!canManageOwnedEntity(row.createdBy, actor)) {
    throw Object.assign(new Error('Изменять или удалять чужой дашборд может только его автор или администратор'), { status: 403 });
  }
  if (!isReportAccessibleToMember(row.reportShared, row.reportCreatedBy, actor.userId)) {
    throw Object.assign(new Error('Карточка не найдена'), { status: 404 });
  }
  if (row.reportConfig != null) {
    const config = row.reportConfig;
    if (!(await visibleReportDefinitions([config], actor.role)).has(config)) {
      throw Object.assign(new Error('Карточка не найдена'), { status: 404 });
    }
  }
}

export async function createDashboard(name: string, createdBy: number | null): Promise<Dashboard> {
  const acc = await accountId();
  try {
    const row = (await pool.query(
      `INSERT INTO dashboards (account_id, name, created_by) VALUES ($1, $2, $3)
       RETURNING id, name, created_by AS "createdBy", created_at AS "createdAt"`,
      [acc, name.trim(), createdBy]
    )).rows[0] as BoardRow;
    return {
      id: Number(row.id),
      name: row.name,
      ...(row.createdBy !== undefined ? { createdBy: row.createdBy == null ? null : Number(row.createdBy) } : {}),
      items: [],
      createdAt: iso(row.createdAt),
    };
  } catch (e) {
    if ((e as { code?: string }).code === '23505') {
      throw Object.assign(new Error('Дашборд с таким названием уже есть'), { status: 409 });
    }
    throw e;
  }
}

export async function renameDashboard(id: number, name: string, actor?: DashboardActor): Promise<boolean> {
  const acc = await accountId();
  const effectiveActor = await resolveActor(acc, actor);
  await assertNoHiddenDashboardItems(acc, id, effectiveActor);
  await assertDashboardOwner(acc, id, effectiveActor);
  try {
    const r = await pool.query(
      'UPDATE dashboards SET name = $1 WHERE id = $2 AND account_id = $3',
      [name.trim(), id, acc]
    );
    return (r.rowCount ?? 0) > 0;
  } catch (e) {
    if ((e as { code?: string }).code === '23505') {
      throw Object.assign(new Error('Дашборд с таким названием уже есть'), { status: 409 });
    }
    throw e;
  }
}

export async function deleteDashboard(id: number, checkedItemIds?: number[], actor?: DashboardActor): Promise<void> {
  const acc = await accountId();
  const effectiveActor = await resolveActor(acc, actor);
  await assertNoHiddenDashboardItems(acc, id, effectiveActor);
  await assertDashboardOwner(acc, id, effectiveActor);
  // Не удалять каскадно карточку, добавленную после проверки прав участника.
  const result = await pool.query(
    `DELETE FROM dashboards d WHERE d.id = $1 AND d.account_id = $2
      AND ($3::bigint[] IS NULL OR NOT EXISTS (
        SELECT 1 FROM dashboard_items i WHERE i.dashboard_id = d.id AND i.id <> ALL($3::bigint[])
      ))`, [id, acc, checkedItemIds ?? null],
  );
  if (checkedItemIds && !result.rowCount) {
    throw Object.assign(new Error('Дашборд изменился. Обновите список'), { status: 409 });
  }
}

/**
 * Добавить отчёт на дашборд. Оба обязаны принадлежать аккаунту: без проверки
 * карточка на чужой отчёт молча создалась бы и падала при показе.
 * Повторное добавление того же отчёта — не ошибка, а no-op (двойной клик).
 */
export async function addDashboardItem(
  dashboardId: number, reportId: number, width: 1 | 2 = 1, actor?: DashboardActor,
): Promise<void> {
  const acc = await accountId();
  const effectiveActor = await resolveActor(acc, actor);
  await assertDashboardOwner(acc, dashboardId, effectiveActor);
  const row = (await pool.query(
    `SELECT r.config, r.shared AS "reportShared", r.created_by AS "reportCreatedBy"
       FROM dashboards d, reports r
      WHERE d.id = $1 AND d.account_id = $3 AND r.id = $2 AND r.account_id = $3`,
    [dashboardId, reportId, acc]
  )).rows[0] as {
    config: ReportConfig | null;
    reportShared?: boolean | null;
    reportCreatedBy?: number | null;
  } | undefined;
  if (!row) {
    throw Object.assign(new Error('Дашборд или отчёт не найден'), { status: 404 });
  }
  if (effectiveActor.role === 'member') {
    if (!isReportAccessibleToMember(row.reportShared, row.reportCreatedBy, effectiveActor.userId)) {
      throw Object.assign(new Error('Дашборд или отчёт не найден'), { status: 404 });
    }
    const config = (row.config ?? {}) as ReportConfig;
    if (!(await visibleReportDefinitions([config], effectiveActor.role)).has(config)) {
      throw Object.assign(new Error('Дашборд или отчёт не найден'), { status: 404 });
    }
  }

  await pool.query(
    `INSERT INTO dashboard_items (dashboard_id, report_id, position, width)
     VALUES ($1, $2,
             COALESCE((SELECT MAX(position) + 1 FROM dashboard_items WHERE dashboard_id = $1), 0),
             $3)
     ON CONFLICT (dashboard_id, report_id) DO NOTHING`,
    [dashboardId, reportId, width]
  );
}

/** Убрать карточку. Чужие/несуществующие — no-op, как и у прочих удалений. */
export async function removeDashboardItem(itemId: number, actor?: DashboardActor): Promise<void> {
  const acc = await accountId();
  const effectiveActor = await resolveActor(acc, actor);
  await assertDashboardItemOwner(acc, itemId, effectiveActor);
  await pool.query(
    `DELETE FROM dashboard_items i
      USING dashboards d
      WHERE i.id = $1 AND d.id = i.dashboard_id AND d.account_id = $2`,
    [itemId, acc]
  );
}

/** Ширина карточки: 1 — половина сетки, 2 — во всю ширину. */
export async function setDashboardItemWidth(itemId: number, width: 1 | 2, actor?: DashboardActor): Promise<void> {
  const acc = await accountId();
  const effectiveActor = await resolveActor(acc, actor);
  await assertDashboardItemOwner(acc, itemId, effectiveActor);
  await pool.query(
    `UPDATE dashboard_items i SET width = $2
       FROM dashboards d
      WHERE i.id = $1 AND d.id = i.dashboard_id AND d.account_id = $3`,
    [itemId, width, acc]
  );
}
