// Дашборды: набор сохранённых отчётов на одном экране.
//
// Карточка — ссылка на отчёт, а не копия его конфигурации: правка отчёта
// должна доходить до дашборда, иначе на экране висели бы устаревшие цифры под
// прежним названием. Конфиг отдаётся вместе с карточкой, чтобы экран не делал
// второй запрос за каждым отчётом.
import { z } from 'zod';
import { pool } from './db.js';
import { accountId } from './metamodel.js';
import type { Role } from './auth/sessions.js';
import { canManageOwnedEntity, type ReportConfig } from './reports.js';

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
  createdAt: string;
}

export const dashboardNameSchema = z.string().trim().min(1).max(120);
export const dashboardItemSchema = z.object({
  reportId: z.number().int().positive(),
  width: z.union([z.literal(1), z.literal(2)]).optional(),
});

interface BoardRow { id: number; name: string; createdBy?: number | null; createdAt: Date | string }
interface ItemRow {
  id: number;
  dashboardId: number;
  reportId: number;
  reportName: string;
  config: ReportConfig | null;
  position: number;
  width: number;
}

function iso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

/** Дашборды аккаунта вместе с карточками (один запрос на карточки). */
export async function listDashboards(): Promise<Dashboard[]> {
  const acc = await accountId();
  const boards = (await pool.query(
    `SELECT id, name, created_by AS "createdBy", created_at AS "createdAt" FROM dashboards
      WHERE account_id = $1 ORDER BY name`,
    [acc]
  )).rows as BoardRow[];
  if (boards.length === 0) return [];

  const items = (await pool.query(
    `SELECT i.id, i.dashboard_id AS "dashboardId", i.report_id AS "reportId",
            r.name AS "reportName", r.config, i.position, i.width
       FROM dashboard_items i
       JOIN dashboards d ON d.id = i.dashboard_id
       JOIN reports r ON r.id = i.report_id
      WHERE d.account_id = $1
      ORDER BY i.position, i.id`,
    [acc]
  )).rows as ItemRow[];

  const byBoard = new Map<number, DashboardItem[]>();
  for (const it of items) {
    const list = byBoard.get(Number(it.dashboardId)) ?? [];
    list.push({
      id: Number(it.id),
      reportId: Number(it.reportId),
      reportName: it.reportName,
      config: (it.config ?? {}) as ReportConfig,
      position: it.position,
      width: it.width === 2 ? 2 : 1,
    });
    byBoard.set(Number(it.dashboardId), list);
  }

  return boards.map((b) => ({
    id: Number(b.id),
    name: b.name,
    ...(b.createdBy !== undefined ? { createdBy: b.createdBy == null ? null : Number(b.createdBy) } : {}),
    items: byBoard.get(Number(b.id)) ?? [],
    createdAt: iso(b.createdAt),
  }));
}

async function assertDashboardOwner(acc: number, dashboardId: number, actor?: DashboardActor): Promise<void> {
  if (!actor || actor.role === 'owner' || actor.role === 'admin') return;
  const row = (await pool.query(
    'SELECT created_by AS "createdBy" FROM dashboards WHERE id = $1 AND account_id = $2',
    [dashboardId, acc]
  )).rows[0] as { createdBy: number | null } | undefined;
  if (!row) throw Object.assign(new Error('Дашборд не найден'), { status: 404 });
  if (!canManageOwnedEntity(row.createdBy, actor)) {
    throw Object.assign(new Error('Изменять или удалять чужой дашборд может только его автор или администратор'), { status: 403 });
  }
}

async function assertDashboardItemOwner(acc: number, itemId: number, actor?: DashboardActor): Promise<void> {
  if (!actor || actor.role === 'owner' || actor.role === 'admin') return;
  const row = (await pool.query(
    `SELECT d.created_by AS "createdBy"
       FROM dashboard_items i
       JOIN dashboards d ON d.id = i.dashboard_id
      WHERE i.id = $1 AND d.account_id = $2`,
    [itemId, acc]
  )).rows[0] as { createdBy: number | null } | undefined;
  if (!row) throw Object.assign(new Error('Карточка не найдена'), { status: 404 });
  if (!canManageOwnedEntity(row.createdBy, actor)) {
    throw Object.assign(new Error('Изменять или удалять чужой дашборд может только его автор или администратор'), { status: 403 });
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
  await assertDashboardOwner(acc, id, actor);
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
  await assertDashboardOwner(acc, id, actor);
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
  await assertDashboardOwner(acc, dashboardId, actor);
  const ok = (await pool.query(
    `SELECT 1 FROM dashboards d, reports r
      WHERE d.id = $1 AND d.account_id = $3 AND r.id = $2 AND r.account_id = $3`,
    [dashboardId, reportId, acc]
  )).rowCount;
  if (!ok) {
    throw Object.assign(new Error('Дашборд или отчёт не найден'), { status: 404 });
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
  await assertDashboardItemOwner(acc, itemId, actor);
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
  await assertDashboardItemOwner(acc, itemId, actor);
  await pool.query(
    `UPDATE dashboard_items i SET width = $2
       FROM dashboards d
      WHERE i.id = $1 AND d.id = i.dashboard_id AND d.account_id = $3`,
    [itemId, width, acc]
  );
}
