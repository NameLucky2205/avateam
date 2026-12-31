import { pool } from '../db.js';
import { accountId, accountTimezone, getObjectTypeByKey, type ObjectType } from '../metamodel.js';
import { RECORD_OPEN_SQL } from '../record-open.js';
import { containsPattern } from '../sql-like.js';
import {
  can,
  fieldRuleCache,
  applyFieldViewRules,
  assertFieldsViewable,
  hiddenFieldKeys,
} from '../permissions.js';
import {
  compileFilter,
  compileSort,
  filterDataKeys,
  filterHasDateOnly,
  sortDataKeys,
  withoutHiddenSort,
} from '../filter.js';
import { resolveTaskViewScope, taskViewScopeSql, type TaskViewOptions } from '../task-view-scope.js';
import { readScopeOf, type ReadScope } from '../dev/project-access.js';
import {
  LIST_SELECT,
  recordReadScopeSql,
  recordSelectForViewer,
  withRecordActor,
  type Viewer,
} from './scope.js';
import { assigneesOfMany } from './assignees.js';
import { addTicketReplyAccess } from '../helpdesk/reply-access.js';
import { t } from '@avateam/shared';

export async function listRecords(
  objectTypeKey: string,
  viewer: Viewer,
  opts?: TaskViewOptions & { teamId?: number; limit?: number; beforeId?: number; q?: string },
// eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any[]> {
  return withRecordActor(viewer.userId, () => listRecordsInPermissionContext(objectTypeKey, viewer, opts));
}

async function listRecordsInPermissionContext(
  objectTypeKey: string,
  viewer: Viewer,
  opts?: TaskViewOptions & { teamId?: number; limit?: number; beforeId?: number; q?: string },
// eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any[]> {
  const acc = await accountId();
  const ot = await getObjectTypeByKey(objectTypeKey);
  if (!ot) return [];
  // Детальные права на просмотр: member без can_view по типу не видит ничего.
  // owner/admin не ограничиваются (can() вернёт true). Дополняет командную
  // видимость (memberScopeSql), не заменяет её.
  if (viewer.role === 'member' && !(await can(ot.id, 'member', 'view'))) return [];
  const params: unknown[] = [acc, ot.id];
  // Видимость — списками один раз (readScopeOf), а не обходом проектов в
  // запросе: справочник выпадающих списков шёл 457 мс в медиане (аудит 22.10.2026).
  const readScope = await readScopeOf(viewer);
  let scope = recordReadScopeSql(viewer, params, readScope);
  if (objectTypeKey === 'task') {
    scope += ` ${taskViewScopeSql(await resolveTaskViewScope(viewer, opts), params, true)}`;
  }
  const select = recordSelectForViewer(LIST_SELECT, viewer, params, readScope);
  if (opts?.teamId != null) {
    params.push(opts.teamId);
    scope += ` AND r.team_id=$${params.length}`;
  }
  /*
   * Поиск по названию прямо в списке.
   *
   * Параметр q принимался и молча выбрасывался: на `?q=zzzqqq` приходили
   * последние задачи, будто найденные. Клиент, доверявший q, показывал не то,
   * что искали. Ищем по названию — по тому, что подписано в колонке.
   */
  if (opts?.q) {
    // % и _ — буквально (жучок №186).
    params.push(containsPattern(opts.q));
    scope += ` AND r.title ILIKE $${params.length}`;
  }
  // Keyset-пагинация: beforeId — курсор (следующая страница = записи с id меньше),
  // limit — размер страницы. Без них возвращаются все записи (экспорт/внутренние вызовы).
  let cursorSql = '';
  if (opts?.beforeId != null) {
    params.push(Math.trunc(opts.beforeId));
    cursorSql = ` AND r.id < $${params.length}`;
  }
  let limitSql = '';
  if (opts?.limit != null) {
    params.push(Math.max(1, Math.trunc(opts.limit)));
    limitSql = ` LIMIT $${params.length}`;
  }
  const rows = (await pool.query(
    `${select} WHERE r.account_id=$1 AND r.object_type_id=$2 AND r.deleted_at IS NULL ${scope}${cursorSql} ORDER BY r.id DESC${limitSql}`,
    params
  )).rows;
  const assigneeMap = await assigneesOfMany(rows.map((r) => r.id));
  // Field-level: правила грузим ОДИН раз на тип (не per-row — иначе N+1 на member).
  const rules = await fieldRuleCache(viewer.role)(ot.id);
  for (const r of rows) {
    r.assignees = assigneeMap.get(r.id) ?? [];
    r.data = applyFieldViewRules(rules, r.data);
  }
  if (objectTypeKey === 'ticket') await addTicketReplyAccess(rows, viewer);
  return rows;
}

/**
 * Записи для виджета «Мой день»: задачи выбранного исполнителя; другие типы —
 * автор ИЛИ участник = текущий пользователь.
 * только открытые (RECORD_OPEN_SQL), с условием по сроку, ограничено limit.
 * Возвращает ту же RecordRow-форму, что listRecords (assignees + field-фильтрация),
 * но БЕЗ загрузки всей таблицы типа — точечный запрос с LIMIT (замена full-scan).
 */
export async function listMyRecordsForDay(
  objectTypeKey: string,
  viewer: Viewer,
  opts: TaskViewOptions & { due?: 'today' | 'overdue'; todayStart?: number; todayEnd?: number; limit: number },
// eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any[]> {
  const acc = await accountId();
  const ot = await getObjectTypeByKey(objectTypeKey);
  if (!ot) return [];
  if (viewer.role === 'member' && !(await can(ot.id, 'member', 'view'))) return [];
  const params: unknown[] = [acc, ot.id];
  // «Открыта» — одно правило для «Моего дня», плиток и списков (record-open.ts).
  // Записи «На удаление» (тестовые, ошибочные) в «Моём дне» не показываются и
  // не считаются — как в плитках и пайплайне «Обзора» (жучки №211, №213).
  let where = `r.account_id=$1 AND r.object_type_id=$2 AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL AND ${RECORD_OPEN_SQL}`;
  if (objectTypeKey === 'task') {
    where += ` ${taskViewScopeSql(await resolveTaskViewScope(viewer, opts), params, true)}`;
  } else {
    const idx = params.push(viewer.userId);
    where += ` AND (r.author_id=$${idx} OR EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id=r.id AND ra.user_id=$${idx}))`;
  }
  const readScope = await readScopeOf(viewer);
  where += ` ${recordReadScopeSql(viewer, params, readScope)}`;
  const select = recordSelectForViewer(LIST_SELECT, viewer, params, readScope);
  let orderBy = 'r.id DESC';
  if (opts.due === 'today' && opts.todayStart != null && opts.todayEnd != null) {
    params.push(new Date(opts.todayStart).toISOString(), new Date(opts.todayEnd).toISOString());
    where += ` AND r.due_at >= $${params.length - 1} AND r.due_at < $${params.length}`;
    orderBy = 'r.due_at ASC NULLS LAST, r.id DESC';
  } else if (opts.due === 'overdue') {
    // Просрочено — день срока прошёл, а не «раньше текущей минуты» (жучок №191).
    // Без границы дня отдали бы все открытые задачи под видом просроченных.
    if (opts.todayStart == null) throw new Error('listMyRecordsForDay: для просроченных нужна граница дня (todayStart)');
    params.push(new Date(opts.todayStart).toISOString());
    where += ` AND r.due_at < $${params.length}`;
    orderBy = 'r.due_at ASC NULLS LAST, r.id DESC';
  }
  params.push(Math.max(1, Math.trunc(opts.limit)));
  const rows = (await pool.query(
    `${select} WHERE ${where} ORDER BY ${orderBy} LIMIT $${params.length}`,
    params
  )).rows;
  const assigneeMap = await assigneesOfMany(rows.map((r) => r.id));
  const rules = await fieldRuleCache(viewer.role)(ot.id);
  for (const r of rows) {
    r.assignees = assigneeMap.get(r.id) ?? [];
    r.data = applyFieldViewRules(rules, r.data);
  }
  if (objectTypeKey === 'ticket') await addTicketReplyAccess(rows, viewer);
  return rows;
}

// ─── Поиск (Filter DSL) ──────────────────────────────────────────────────────

export interface SearchOpts extends TaskViewOptions {
  objectTypeKey?: string;
  filter?: unknown;       // {logic, items} — компилируется compileFilter
  sort?: unknown;         // [{field, dir}]
  page?: number;
  limit?: number;
  /*
   * Потолок limit. Списки ограничены 200 строками, чтобы один запрос не тянул
   * полбазы; выгрузке (экспорт CSV) нужен свой, больший потолок — иначе файл
   * молча обрезался на 200 записях при заявленных десяти тысячах.
   */
  maxLimit?: number;
  /** Считать ли total (по умолчанию да); false — meta.total = null. */
  withTotal?: boolean;
}
export interface SearchResult {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any[];
  /** total = null, если его не просили (withTotal: false). */
  meta: { total: number | null; page: number; limit: number };
}

export const SEARCH_FROM = `
  FROM records r
  JOIN object_types ot ON ot.id = r.object_type_id
  LEFT JOIN statuses s ON s.id = r.status_id
  LEFT JOIN teams tm ON tm.id = r.team_id
`;

/**
 * Собирает WHERE поиска: аккаунт + тип объекта + RBAC row-scope + пользовательский
 * фильтр. Вынесено из searchRecordsByFilter, чтобы счётчики папок
 * (countRecordsByBuckets) считались по ТОМУ ЖЕ условию, что и сам список.
 * Разъехавшиеся определения — как раз причина, по которой счётчики врут.
 *
 * Нет can_view — возвращаем null для пустой выдачи. Неизвестный тип — 404.
 */
function fieldTypesOf(ot: ObjectType | null): Map<string, string> | undefined {
  if (!ot?.fields?.length) return undefined;
  const map = new Map<string, string>();
  for (const f of ot.fields) {
    if (f.key && f.type) map.set(f.key, f.type);
  }
  return map.size > 0 ? map : undefined;
}

export async function buildSearchWhere(
  viewer: Viewer,
  opts: TaskViewOptions & { objectTypeKey?: string; filter?: unknown },
  params: unknown[]
): Promise<{ sql: string; objectType: ObjectType | null; readScope: ReadScope; timeZone?: string } | null> {
  const acc = await accountId();
  params.push(acc);
  // Корзина: мягко удалённые записи (records.deleted_at) исключаются из поиска
  // и счётчиков папок по умолчанию — у Корзины свой отдельный запрос (listTrash).
  const where: string[] = [`r.account_id=$${params.length}`, 'r.deleted_at IS NULL'];

  let ot: ObjectType | null = null;
  if (opts.objectTypeKey) {
    ot = await getObjectTypeByKey(opts.objectTypeKey);
    /*
     * Неизвестный тип — это ошибка запроса, а не «ничего не нашлось».
     *
     * Раньше поиск отвечал 200 и пустым списком: на экране «Записей нет» при
     * полной базе, и отличить сбой от честной пустоты было невозможно. Ровно
     * так выглядели однократные «0 записей» в списке сделок.
     */
    if (!ot) throw Object.assign(new Error(t('Тип объекта «{v0}» не найден', { v0: opts.objectTypeKey })), { status: 404 });
    if (viewer.role === 'member' && !(await can(ot.id, 'member', 'view'))) return null;
    params.push(ot.id);
    where.push(`r.object_type_id=$${params.length}`);
  }

  // Видимость списками один раз: поиск и счётчики папок шли с обходом
  // проектов и JIT в каждом запросе (поиск p50 335 мс, аудит 22.10.2026).
  const readScope = await readScopeOf(viewer);
  const scope = recordReadScopeSql(viewer, params, readScope);
  if (scope) where.push(scope.replace(/^AND\s+/, ''));
  if (!opts.objectTypeKey || opts.objectTypeKey === 'task') {
    const taskScope = taskViewScopeSql(await resolveTaskViewScope(viewer, opts), params, opts.objectTypeKey === 'task');
    if (taskScope) where.push(taskScope.replace(/^AND\s+/, ''));
  }

  // Условие по скрытому от роли полю — отказ, а не выдача (жучок №236): по
  // числу найденных записей значение подбирается не хуже, чем по колонке.
  await assertFieldsViewable(ot?.id ?? null, viewer.role, filterDataKeys(opts.filter));
  // Пользовательский фильтр (Filter DSL → параметризованный SQL).
  const fieldTypes = fieldTypesOf(ot);
  const timeZone = filterHasDateOnly(opts.filter) ? await accountTimezone() : undefined;
  const compiled = compileFilter(opts.filter, params, { timeZone, fieldTypes });
  if (compiled.sql && compiled.sql !== 'TRUE') where.push(`(${compiled.sql})`);

  return { sql: where.join(' AND '), objectType: ot, readScope, timeZone };
}

/**
 * Универсальный поиск записей по Filter DSL c той же RBAC-видимостью, что и listRecords.
 * Если задан objectTypeKey — применяется полный per-type RBAC (can_view + row_scope);
 * без него те же права применяются отдельно для типа каждой записи.
 * owner/admin — без ограничений. Пагинация + total.
 */
export async function searchRecordsByFilter(viewer: Viewer, opts: SearchOpts): Promise<SearchResult> {
  return withRecordActor(viewer.userId, () => searchRecordsByFilterInPermissionContext(viewer, opts));
}

async function searchRecordsByFilterInPermissionContext(viewer: Viewer, opts: SearchOpts): Promise<SearchResult> {
  const page = Math.max(1, Math.trunc(Number(opts.page) || 1));
  const limit = Math.min(opts.maxLimit ?? 200, Math.max(1, Math.trunc(Number(opts.limit) || 50)));
  const params: unknown[] = [];

  const wantTotal = opts.withTotal !== false;
  const built = await buildSearchWhere(viewer, opts, params);
  if (!built) return { data: [], meta: { total: wantTotal ? 0 : null, page, limit } };
  /*
   * Сортировка по скрытому полю выдаёт порядок его значений. Её не отклоняем,
   * а пропускаем: сохранённый общий вид с сортировкой по такому полю иначе
   * ронял бы участнику весь список. Колонки этого поля у него и так нет.
   */
  const sortKeys = sortDataKeys(opts.sort);
  const hiddenForSort = sortKeys.length
    ? await hiddenFieldKeys(built.objectType?.id ?? null, viewer.role, sortKeys) : new Set<string>();
  const sort = withoutHiddenSort(opts.sort, hiddenForSort);
  const whereSql = built.sql;
  // count(*) — полный проход по набору. Догрузка списка (до десяти страниц)
  // пересчитывала его на каждой; цифру берут с первой, дальше — withTotal:false.
  const total = wantTotal ? Number((await pool.query(
    `SELECT count(*)::int AS n ${SEARCH_FROM} WHERE ${whereSql}`, params
  )).rows[0].n) : null;

  const orderBy = compileSort(sort);
  const select = recordSelectForViewer(LIST_SELECT, viewer, params, built.readScope);
  params.push(limit); const limIdx = params.length;
  params.push((page - 1) * limit); const offIdx = params.length;
  const rows = (await pool.query(
    `${select} WHERE ${whereSql} ORDER BY ${orderBy} LIMIT $${limIdx} OFFSET $${offIdx}`,
    params
  )).rows;

  const assigneeMap = await assigneesOfMany(rows.map((r) => r.id));
  // Field-level: кэш правил на (objectTypeId) — cross-type поиск может вернуть
  // разные типы, но per-type запрос выполняется один раз (устраняет N+1).
  const getRules = fieldRuleCache(viewer.role);
  for (const r of rows) {
    r.assignees = assigneeMap.get(r.id) ?? [];
    r.data = applyFieldViewRules(await getRules(r.objectTypeId), r.data);
  }
  await addTicketReplyAccess(rows, viewer);
  return { data: rows, meta: { total, page, limit } };
}

export interface CountOpts extends TaskViewOptions {
  objectTypeKey?: string;
  /** Общий фильтр — применяется ко всем корзинам (например, фильтр левого меню). */
  filter?: unknown;
  /** Корзины: имя папки → Filter DSL. Считаются одним проходом по таблице. */
  buckets: Record<string, unknown>;
}
export interface CountResult {
  counts: Record<string, number>;
  total: number;
}

/** Больше корзин за раз не принимаем: это папки левого меню, а не аналитика. */
const MAX_BUCKETS = 20;

/**
 * Счётчики папок одним запросом: count(*) FILTER (WHERE …) на каждую корзину.
 *
 * Зачем отдельная функция, а не N вызовов поиска: папок семь, и семь round-trip'ов
 * на каждую перерисовку меню — это семь полных проходов по records. Здесь проход
 * один, а условие видимости и общий фильтр те же самые (buildSearchWhere), что и
 * у списка, — счётчик не может разойтись с тем, что человек увидит, открыв папку.
 */
export async function countRecordsByBuckets(viewer: Viewer, opts: CountOpts): Promise<CountResult> {
  return withRecordActor(viewer.userId, () => countRecordsByBucketsInPermissionContext(viewer, opts));
}

async function countRecordsByBucketsInPermissionContext(viewer: Viewer, opts: CountOpts): Promise<CountResult> {
  const names = Object.keys(opts.buckets ?? {});
  if (names.length > MAX_BUCKETS) {
    throw Object.assign(new Error(t('Слишком много корзин (максимум {v0})', { v0: MAX_BUCKETS })), { status: 400 });
  }
  const empty: CountResult = {
    counts: Object.fromEntries(names.map((n) => [n, 0])),
    total: 0,
  };
  if (!names.length) return empty;

  const params: unknown[] = [];
  /*
   * Счётчики — не поиск. Поиск на неизвестный тип обязан ответить 404 (иначе
   * «пусто» неотличимо от сбоя), а папка меню с протухшим типом не должна
   * ломать всё меню: честный ответ счётчика — нули.
   */
  let built: Awaited<ReturnType<typeof buildSearchWhere>>;
  try {
    built = await buildSearchWhere(viewer, opts, params);
  } catch (e) {
    if ((e as { status?: number; code?: string }).status === 404
      && (e as { code?: string }).code !== 'TASK_SCOPE_USER_NOT_FOUND') return empty;
    throw e;
  }
  if (!built) return empty;
  // Папка с условием по скрытому от роли полю: её счётчик выдал бы значения
  // поля (жучок №236). Падать всем меню из-за одной папки нельзя — такая папка
  // считается как FALSE, а сама выдача по ней ответит 403 в поиске.
  const bucketKeys = new Map(names.map((name) => [name, filterDataKeys(opts.buckets[name])] as const));
  const hidden = await hiddenFieldKeys(built.objectType?.id ?? null, viewer.role, [...bucketKeys.values()].flat());
  const touchesHidden = (name: string): boolean => bucketKeys.get(name)!.some((k) => hidden.has(k));

  const fieldTypes = fieldTypesOf(built.objectType);
  const needsBucketTz = names.some((name) => !touchesHidden(name) && filterHasDateOnly(opts.buckets[name]));
  const bucketTimeZone = built.timeZone ?? (needsBucketTz ? await accountTimezone() : undefined);

  // Имя корзины в SQL не попадает: подставляем позиционный псевдоним b0..bN, а
  // соответствие «псевдоним → имя» держим на нашей стороне. Так имя корзины,
  // пришедшее от клиента, физически не может стать частью запроса.
  const selects = names.map((name, i) => {
    if (touchesHidden(name)) return `0 AS "b${i}"`;
    const compiled = compileFilter(opts.buckets[name], params, { timeZone: bucketTimeZone, fieldTypes });
    const cond = compiled.sql && compiled.sql !== 'TRUE' ? compiled.sql : 'TRUE';
    return `count(*) FILTER (WHERE ${cond})::int AS "b${i}"`;
  });

  const row = (await pool.query(
    `SELECT count(*)::int AS "total", ${selects.join(', ')} ${SEARCH_FROM} WHERE ${built.sql}`,
    params
  )).rows[0] as Record<string, number>;

  return {
    total: Number(row.total),
    counts: Object.fromEntries(names.map((name, i) => [name, Number(row[`b${i}`] ?? 0)])),
  };
}
