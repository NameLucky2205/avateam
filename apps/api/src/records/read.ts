import { pool } from '../db.js';
import type { Role } from '../auth/sessions.js';
import { actingRole } from '../auth/acting-role.js';
import {
  can,
  fieldRuleCache,
  applyFieldViewRules,
  hiddenKeysOf,
  redactFeedActions,
} from '../permissions.js';
import {
  getProjectVisibility,
  readScopeForRecords,
  type ReadScope,
} from '../dev/project-access.js';
import { recordLocations } from '../dev/record-locations.js';
import {
  RECORD_SELECT,
  canView,
  recordSelectForViewer,
  withRecordActor,
  type Viewer,
} from './scope.js';
import { rightsOfViewer } from './rights.js';
import { assigneesOf } from './assignees.js';
import { addTicketReplyAccess } from '../helpdesk/reply-access.js';
import { ACTION_COLUMNS, ACTIONS_PAGE, enrichFieldChangeActions, feedActionsSql } from './feed.js';

/** Прочитать запись. Если передан viewer — применяется проверка видимости (иначе null). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getRecord(id: number, viewer?: Viewer): Promise<any | null> {
  return withRecordActor(viewer?.userId, () => getRecordInPermissionContext(id, viewer));
}

async function getRecordInPermissionContext(
  id: number,
  viewer?: Viewer,
  opts?: { skipEnrich?: boolean },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any | null> {
  // Запись в Корзине ведёт себя как несуществующая для обычного чтения:
  // карточка, лента, RBAC-проверки — везде «не найдена». Восстановление и
  // список Корзины идут отдельными функциями (restoreRecord/listTrash), которые
  // сознательно игнорируют deleted_at.
  const params: unknown[] = [id];
  // Видимость нужна ровно пяти записям: самой карточке и четырём подписям
  // связей. Их и проверяем — обходом вверх от них (readScopeForRecords), а не
  // разворотом всех допущенных проектов участника, как в списках (readScopeOf).
  let readScope: ReadScope = {};
  if (viewer) {
    const refs = (await pool.query<{ ids: (number | string | null)[] }>(
      `SELECT ARRAY[r.id, r.counterparty_id, r.project_id, r.parent_id, r.contact_id] AS ids
         FROM records r WHERE r.id=$1 AND r.deleted_at IS NULL`, [id],
    )).rows[0];
    if (!refs) return null;
    readScope = await readScopeForRecords(viewer, refs.ids.filter((v) => v != null).map(Number));
  }
  const select = recordSelectForViewer(RECORD_SELECT, viewer, params, readScope);
  const row = (await pool.query(`${select} WHERE r.id=$1 AND r.deleted_at IS NULL`, params)).rows[0];
  if (!row) return null;
  // Детальные права на просмотр по типу объекта: member без can_view не видит
  // запись (owner/admin не ограничиваются). Применяется только когда задан viewer.
  if (viewer && viewer.role === 'member' && !(await can(row.objectTypeId, 'member', 'view'))) return null;
  if (viewer && !(await canView(row, viewer, readScope))) return null;
  if (row.objectTypeKey === 'project') row.projectVisibility = await getProjectVisibility(id, viewer);
  // Может ли смотрящий удалить запись — по праву удаления типа. Без него
  // карточка предлагает «Поставить на удаление», а не кнопку, на которую
  // сервер ответит «Недостаточно прав» (жучки №163, №172).
  // Права смотрящего на запись (жучок №228): карточка прячет то, на что сервер
  // ответил бы отказом. canDelete оставлен для прежних экранов — то же, что rights.delete.
  if (viewer) {
    row.rights = await rightsOfViewer(id, viewer);
    row.canDelete = row.rights?.delete === true;
  }
  row.assignees = await assigneesOf(id);
  if (viewer && row.objectTypeKey === 'ticket') await addTicketReplyAccess([row], viewer);
  // Все доски записи, а не только первичная: открытая с доски карточка
  // показывает место на ЭТОЙ доске (жучок №79, dev/record-locations.ts).
  row.locations = await recordLocations(id, viewer);
  // Field-level: правила роли на поля типа — для data и для ленты «было → стало».
  const rules = viewer ? await fieldRuleCache(viewer.role)(row.objectTypeId) : new Map();
  const hidden = hiddenKeysOf(rules);
  // Лента с пагинацией: последние ACTIONS_PAGE действий (в хронологическом порядке) +
  // все закреплённые (могут быть старше окна). actionsMeta даёт фронту total/hasMore/oldestId.
  // Счётчик ленты считается по тому же условию, что и сама лента: иначе внешний
  // пользователь увидит «ещё 5 сообщений», которых ему не покажут.
  const statsParams: unknown[] = [id];
  const stats = (await pool.query(
    `SELECT count(*)::int AS n, min(id) AS minid FROM record_actions
      WHERE record_id=$1${feedActionsSql(viewer, hidden, statsParams)}`, statsParams
  )).rows[0] as { n: number; minid: number | null };
  const recentParams: unknown[] = [id, ACTIONS_PAGE];
  const recent = (await pool.query(
    `SELECT ${ACTION_COLUMNS} FROM record_actions
      WHERE record_id=$1${feedActionsSql(viewer, hidden, recentParams)} ORDER BY id DESC LIMIT $2`, recentParams
  )).rows.reverse();
  const oldestId: number | null = recent.length ? recent[0].id : null;
  const hasMore = oldestId != null && stats.minid != null && oldestId > stats.minid;
  // Закреплённые старше окна — добавляем, чтобы «pinned» всегда были видны.
  const pinnedParams: unknown[] = [id, oldestId];
  const extraPinned = oldestId != null
    ? (await pool.query(
        `SELECT ${ACTION_COLUMNS} FROM record_actions
          WHERE record_id=$1 AND is_pinned=true AND id < $2${feedActionsSql(viewer, hidden, pinnedParams)} ORDER BY id`,
        pinnedParams
      )).rows
    : [];
  const rawActions = redactFeedActions([...extraPinned, ...recent], hidden);
  row.actions = opts?.skipEnrich
    ? rawActions
    : await enrichFieldChangeActions(id, rawActions, Number(row.objectTypeId), viewer);
  row.actionsMeta = { total: stats.n, loaded: row.actions.length, hasMore, oldestId };
  // Field-level: при наличии viewer скрываем поля без can_view для его роли.
  if (viewer) {
    row.data = applyFieldViewRules(rules, row.data);
    row.readOnlyFieldKeys = [...rules].filter(([, rule]) => rule.canView && !rule.canEdit).map(([key]) => key);
  }
  return row;
}

/**
 * Запись после правки — глазами того, кто правил.
 *
 * createRecord/updateRecord/setStatus/moveRecord возвращали getRecord(id) без
 * смотрящего, то есть с полным data и полной лентой. HTTP-маршруты потом
 * перечитывали запись с правами, а create_record в MCP и ассистенте и POST
 * /api/records отдавали ответ как есть — со скрытыми от участника полями
 * (значения по умолчанию, вычисляемые поля). Вырезаем скрытое по роли актора
 * здесь, чтобы ни один вызывающий не мог об этом забыть. Видимость самой
 * записи по-прежнему проверяет маршрут.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function recordForActor(id: number, actorId: number | null): Promise<any | null> {
  if (actorId == null) return getRecord(id);
  const row = await getRecordInPermissionContext(id, undefined, { skipEnrich: true });
  if (!row) return row;
  const user = (await pool.query<{ role: Role; isStaff: boolean }>(
    'SELECT role, is_staff AS "isStaff" FROM users WHERE id=$1',
    [actorId],
  )).rows[0];
  const role: Role = actingRole(actorId, user?.role ?? 'member');
  const isStaff = user?.isStaff ?? false;
  const rawActions = Array.isArray(row.actions) ? row.actions : [];
  if ((role === 'owner' || role === 'admin') && isStaff) {
    return {
      ...row,
      actions: await enrichFieldChangeActions(id, rawActions, Number(row.objectTypeId)),
    };
  }
  const viewer: Viewer = { userId: actorId, role, isStaff };
  const rules = await fieldRuleCache(role)(row.objectTypeId);
  const hidden = hiddenKeysOf(rules);
  const visibleActions = isStaff
    ? rawActions
    : rawActions.filter((a: { isHidden?: boolean; is_hidden?: boolean }) => !a.isHidden && !a.is_hidden);
  return {
    ...row,
    data: applyFieldViewRules(rules, row.data),
    actions: await enrichFieldChangeActions(
      id,
      redactFeedActions(visibleActions, hidden),
      Number(row.objectTypeId),
      viewer,
    ),
  };
}
