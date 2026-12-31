import { chronicleTypesOfGroups } from '@avateam/shared';
import { pool } from './db.js';
import { readScopeOf, type ReadScope } from './dev/project-access.js';
import { accountId } from './metamodel.js';
import { recordReadScopeSql, type Viewer } from './records.js';
import { hiddenFieldForMemberSql } from './permissions.js';

// Общая хроника аккаунта (аналог Planfix «Действия/Хроника»): единая лента всех
// действий по записям аккаунта. Видимость наследуется от записей: личные
// проекты не раскрываются через общую ленту даже администраторам.
//
// Все фильтры панели считаются здесь, в SQL, а не поверх загруженной страницы.
// Иначе поиск и фильтр по автору врут на любом живом аккаунте: лента отдаёт
// последние N событий, и всё, что старше этой отсечки, «не находится» — при
// том что период выбран шире.

export interface ChronicleItem {
  actionId: number;
  recordId: number;
  recordTitle: string;
  objectTypeKey: string;
  type: string;
  direction: 'in' | 'out' | null;
  channel: string | null;
  text: string | null;
  authorId: number | null;
  authorName: string | null;
  createdAt: string;
  /** Что именно произошло: «Новая → Выполнена», перечень полей, вид события. */
  details?: string | null;
}

export interface ChronicleOptions {
  limit?: number;
  channel?: string;
  type?: string;
  /** Ограничить выборку последними N днями (по a.created_at). null/undefined — всё время. */
  periodDays?: number | null;
  /** Ключи групп событий (см. CHRONICLE_EVENT_GROUPS). Пусто — все типы. */
  eventGroups?: string[];
  /** Ключи типов объектов. Пусто — все. */
  objectTypeKeys?: string[];
  /** Конкретный автор действия. */
  authorId?: number | null;
  /** Поиск по тексту действия, названию записи и имени автора. */
  q?: string;
}

/** Лента плюс то, что нужно панели фильтров: сколько всего и сколько по граням. */
export interface ChronicleResult {
  items: ChronicleItem[];
  /** Сколько событий подходит под фильтры целиком, а не только на странице. */
  total: number;
  /** Счётчики по record_actions.type без учёта фильтра по типам событий. */
  typeCounts: Record<string, number>;
  /** Счётчики по типам объектов без учёта фильтра по типам объектов. */
  objectTypeCounts: Record<string, number>;
  /** Страница обрезана лимитом — подходящих событий больше, чем отдано. */
  truncated: boolean;
}

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;
const MAX_PERIOD_DAYS = 3650;
const MAX_QUERY_LEN = 200;

/** Нормализовать лимит: положительное целое в диапазоне [1, MAX_LIMIT]. */
function clampLimit(limit: number | undefined): number {
  if (limit == null || !Number.isFinite(limit) || limit <= 0) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.floor(limit));
}

/**
 * Нормализовать период (дней): целое в диапазоне [1, MAX_PERIOD_DAYS] либо null
 * (всё время — фильтр не применяется). Нечисловое/вне диапазона значение игнорируется.
 */
function normalizePeriodDays(days: number | null | undefined): number | null {
  if (days == null || !Number.isFinite(days)) return null;
  const n = Math.floor(days);
  if (n < 1 || n > MAX_PERIOD_DAYS) return null;
  return n;
}

/** Экранирование спецсимволов LIKE — иначе «100%» найдёт «100» и что угодно после. */
function likePattern(q: string): string {
  const escaped = q.trim().slice(0, MAX_QUERY_LEN).replace(/[\\%_]/g, (c) => `\\${c}`);
  return `%${escaped}%`;
}

const CYR_FOLD_FROM = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯё';
const CYR_FOLD_TO = 'абвгдеежзийклмнопрстуфхцчшщъыьэюяе';

/**
 * Нормализация имени для сверки отображаемого автора из Planfix с пользователем (#617).
 * Явный translate кириллицы + lower() гарантирует корректный case-folding и
 * сворачивание Ё/ё → е даже при LC_CTYPE=C.
 */
function normalizePersonNameSql(expr: string): string {
  return `translate(lower(btrim(regexp_replace(${expr}, '[[:space:]' || chr(160) || chr(8239) || ']+', ' ', 'g'))), '${CYR_FOLD_FROM}', '${CYR_FOLD_TO}')`;
}

const PLANFIX_AUTHOR_TRIM_SQL = `NULLIF(btrim(regexp_replace(COALESCE(a.payload->>'author', ''), '[[:space:]' || chr(160) || chr(8239) || ']+', ' ', 'g')), '')`;
/** Комментарий импортирован из Planfix и несёт непустое имя настоящего автора в payload. */
const HAS_PLANFIX_AUTHOR_SQL = `(a.payload ? '_planfix' AND ${PLANFIX_AUTHOR_TRIM_SQL} IS NOT NULL)`;

function planfixAuthorMatchesUserSql(userAlias: string): string {
  return `NULLIF(btrim(COALESCE(${userAlias}.name, '') || ' ' || COALESCE(${userAlias}.surname, '')), '') IS NOT NULL`
    + ` AND ${normalizePersonNameSql("COALESCE(a.payload->>'author', '')")} IN (`
    + `${normalizePersonNameSql(`COALESCE(${userAlias}.name, '') || ' ' || COALESCE(${userAlias}.surname, '')`)}, `
    + `${normalizePersonNameSql(`COALESCE(${userAlias}.surname, '') || ' ' || COALESCE(${userAlias}.name, '')`)})`;
}

/** Условия WHERE и их параметры: собираются один раз — для ленты и для счётчиков. */
interface Where {
  sql: string;
  params: unknown[];
}

/**
 * Общая часть WHERE: доступ, период и все фильтры панели.
 * `skip` исключает одну грань: её счётчики должны показывать, сколько
 * останется ПРИ выборе значения, а не после уже применённого выбора.
 */
function buildWhere(
  viewer: Viewer,
  acc: number,
  opts: ChronicleOptions | undefined,
  skip?: 'eventGroups' | 'objectTypeKeys',
  readScope: ReadScope = {},
): Where {
  const params: unknown[] = [acc];
  let sql = recordReadScopeSql(viewer, params, readScope);
  // Внутренние комментарии не попадают в общую хронику внешнему пользователю:
  // хроника отдаёт a.text, то есть тот же текст, что и лента записи.
  if (!viewer.isStaff) sql += ' AND a.is_hidden = false';
  // Правка только скрытых от участника полей в его хронику не попадает — то же
  // правило, что в ленте записи (жучок №235, records.ts hiddenFieldChangeSql).
  if (viewer.role === 'member') {
    sql += ` AND NOT (a.type = 'field_change' AND CASE
        WHEN jsonb_typeof(a.payload->'changes') = 'array' THEN
          jsonb_array_length(a.payload->'changes') > 0
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(a.payload->'changes') ch
                           WHERE NOT ${hiddenFieldForMemberSql('r.object_type_id', "ch->>'key'")})
        ELSE false END)`;
  }

  if (opts?.channel) {
    params.push(opts.channel);
    sql += ` AND a.channel = $${params.length}`;
  }
  if (opts?.type) {
    params.push(opts.type);
    sql += ` AND a.type = $${params.length}`;
  }

  const periodDays = normalizePeriodDays(opts?.periodDays);
  if (periodDays != null) {
    // Параметризованный период: число дней передаётся как $-параметр, без интерполяции в SQL.
    params.push(periodDays);
    sql += ` AND a.created_at >= now() - make_interval(days => $${params.length})`;
  }

  if (skip !== 'eventGroups' && opts?.eventGroups?.length) {
    const types = chronicleTypesOfGroups(opts.eventGroups);
    if (types.length === 0) {
      // Выбраны только неизвестные группы — честно ничего не показываем,
      // а не «всё подряд».
      sql += ' AND false';
    } else {
      params.push(types);
      sql += ` AND a.type = ANY($${params.length}::text[])`;
    }
  }

  if (skip !== 'objectTypeKeys' && opts?.objectTypeKeys?.length) {
    params.push(opts.objectTypeKeys);
    sql += ` AND ot.key = ANY($${params.length}::text[])`;
  }

  if (opts?.authorId != null) {
    params.push(opts.authorId);
    const idx = params.length;
    // Для импортированных из Planfix комментариев a.author_id указывает на
    // владельца импорта, а отображается payload->>'author' (#617). Фильтр по
    // автору и «Только моё» должны сверяться с отображаемым автором.
    sql += ` AND (`
      + `(NOT ${HAS_PLANFIX_AUTHOR_SQL} AND a.author_id = $${idx})`
      + ` OR (${HAS_PLANFIX_AUTHOR_SQL} AND EXISTS (`
      + `SELECT 1 FROM users tu WHERE tu.id = $${idx} AND tu.account_id = $1 AND ${planfixAuthorMatchesUserSql('tu')})))`;
  }

  const q = (opts?.q ?? '').trim();
  if (q) {
    params.push(likePattern(q));
    const idx = params.length;
    /*
     * Ищем так, чтобы планировщик мог взять индексы.
     *
     * Условие вида «текст ИЛИ название ИЛИ автор» через OR по трём таблицам
     * заставляло читать всю ленту: поиск шёл минутами. Текст действия сверяем
     * напрямую (по нему есть триграммный индекс), а совпадения по названию
     * записи и по имени автора ищем подзапросами — каждый по своему индексу.
     * Для комментариев Planfix с payload->>'author' ищем именно по этому имени,
     * а не по владельцу импорта из a.author_id (#617).
     */
    sql += ` AND (a.text ILIKE $${idx} ESCAPE '\\'`
      + ` OR r.id IN (SELECT id FROM records WHERE account_id = $1 AND deleted_at IS NULL AND title ILIKE $${idx} ESCAPE '\\')`
      + ` OR (NOT ${HAS_PLANFIX_AUTHOR_SQL}`
      + `     AND a.author_id IN (SELECT id FROM users`
      + `                          WHERE account_id = $1`
      + `                            AND ((COALESCE(name, '') || ' ' || COALESCE(surname, '')) ILIKE $${idx} ESCAPE '\\'`
      + `                              OR (COALESCE(surname, '') || ' ' || COALESCE(name, '')) ILIKE $${idx} ESCAPE '\\')))`
      + ` OR (${HAS_PLANFIX_AUTHOR_SQL} AND ${PLANFIX_AUTHOR_TRIM_SQL} ILIKE $${idx} ESCAPE '\\'))`;
  }

  return { sql, params };
}

/** FROM/JOIN общий у ленты и у счётчиков — фильтры ссылаются на a/r/ot/u. */
const FROM_SQL = `
  FROM record_actions a
  JOIN records r ON r.id = a.record_id
  JOIN object_types ot ON ot.id = r.object_type_id
  LEFT JOIN users u ON u.id = a.author_id
 WHERE r.account_id = $1 AND r.deleted_at IS NULL AND a.is_deleted = false`;

/** Счётчики по одной грани: ключ → сколько событий. */
/** Потолок пересчёта при поиске: выше него точное число ничего не добавляет. */
const SEARCH_COUNT_CAP = 2000;

async function countsBy(
  expr: string,
  viewer: Viewer,
  acc: number,
  opts: ChronicleOptions | undefined,
  skip: 'eventGroups' | 'objectTypeKeys',
  readScope: ReadScope,
): Promise<Record<string, number>> {
  const where = buildWhere(viewer, acc, opts, skip, readScope);
  // При поиске грани тоже считаем по ограниченной выборке: иначе каждый ввод
  // разворачивает три полных прохода по ленте.
  const searching = (opts?.q ?? '').trim().length > 0;
  const rows = (await pool.query(
    searching
      ? `SELECT key, count(*)::int AS n FROM (
           SELECT ${expr} AS key ${FROM_SQL} ${where.sql} LIMIT ${SEARCH_COUNT_CAP}
         ) t GROUP BY 1`
      : `SELECT ${expr} AS key, count(*)::int AS n ${FROM_SQL} ${where.sql} GROUP BY 1`,
    where.params
  )).rows as Array<{ key: string | null; n: number }>;

  const out: Record<string, number> = {};
  for (const row of rows) {
    if (row.key != null) out[row.key] = row.n;
  }
  return out;
}

/**
 * Список колонок ленты хроники — общий для обычной выборки и поисковой
 * (поисковая идёт через materialized CTE, см. getChronicle).
 */
function itemsSelect(viewer: Viewer): string {
  // Ключи скрытых от участника полей не перечисляются в подробностях (№235).
  const visibleKey = viewer.role === 'member'
    ? ` AND NOT ${hiddenFieldForMemberSql('r.object_type_id', "c->>'key'")}`
    : '';
  return `a.id AS "actionId", a.record_id AS "recordId", r.title AS "recordTitle",
        ot.key AS "objectTypeKey", a.type, a.direction, a.channel, a.text,
        CASE WHEN ${HAS_PLANFIX_AUTHOR_SQL} THEN
          (SELECT tu.id FROM users tu
            WHERE tu.account_id = $1 AND ${planfixAuthorMatchesUserSql('tu')}
            ORDER BY (tu.id = a.author_id) DESC, tu.id ASC
            LIMIT 1)
          ELSE a.author_id
        END AS "authorId",
        /*
         * У перенесённых из Planfix комментариев автор указан в payload:
         * импорт проставил всем author_id владельца аккаунта, и в Хронике
         * реплики клиентов выглядели написанными им. Настоящее имя
         * приехало вместе с комментарием — его и показываем.
         */
        COALESCE(
          CASE WHEN a.payload ? '_planfix' THEN ${PLANFIX_AUTHOR_TRIM_SQL} END,
          NULLIF(btrim(COALESCE(u.name, '') || ' ' || COALESCE(u.surname, '')), '')
        ) AS "authorName",
        a.created_at AS "createdAt",
        -- Подробность события: без неё «сменил статус» и «изменил поле»
        -- в ленте не отличались друг от друга и ничего не сообщали.
        -- Статусы ищем по id из payload (старые записи) и по ключу
        -- (новые); поля перечисляем ключами, служебные пропускаем.
        (CASE
           WHEN a.type IN ('status_change','status_changed') THEN NULLIF(concat_ws(' → ',
             COALESCE(
               (SELECT s.name FROM statuses s
                 WHERE s.id = CASE WHEN a.payload->>'from' ~ '^[0-9]+$'
                                   THEN (a.payload->>'from')::bigint END),
               a.payload->>'fromKey'),
             COALESCE(
               (SELECT s.name FROM statuses s
                 WHERE s.id = CASE WHEN a.payload->>'to' ~ '^[0-9]+$'
                                   THEN (a.payload->>'to')::bigint END),
               a.payload->>'toKey')), '')
           WHEN a.type = 'field_change' THEN
             (SELECT string_agg(c->>'key', ', ')
                FROM jsonb_array_elements(COALESCE(a.payload->'changes', '[]'::jsonb)) c
               WHERE left(COALESCE(c->>'key',''), 1) <> '_'${visibleKey})
           WHEN a.type = 'system' THEN a.payload->>'kind'
         END) AS "details"`;
}

/**
 * Последние действия по аккаунту (record_actions JOIN records), видимые viewer'у,
 * с учётом всех фильтров панели. Всё параметризовано.
 */
export async function getChronicle(
  viewer: Viewer,
  opts?: ChronicleOptions
): Promise<ChronicleResult> {
  const acc = await accountId();
  const limit = clampLimit(opts?.limit);
  const readScope = await readScopeOf(viewer);
  const where = buildWhere(viewer, acc, opts, undefined, readScope);
  const searching = (opts?.q ?? '').trim().length > 0;
  const ITEMS_SELECT = itemsSelect(viewer);

  /*
   * Поисковая лента идёт через materialized CTE.
   *
   * Планировщик оценивал совпадения как частые и для «ORDER BY created_at LIMIT N»
   * выбирал скан по индексу created_at с по-строчной проверкой условия поиска —
   * включая триграммный подзапрос по названию записи НА КАЖДУЮ строку ленты.
   * Поиск слова, которого нет в базе, превращался в 554 545 перепроверок и
   * фактически не заканчивался (замер: >5 минут против ~1 секунды).
   *
   * MATERIALIZED заставляет сначала вычислить совпадения хорошим планом
   * (тот же, что у count-запроса — триграммный bitmap), а потом уже читать и
   * сортировать найденное. Совпадений при поиске немного, вторая фаза почти
   * бесплатна. Без поиска CTE не нужен: лента просто читает хвост индекса.
   */
  const itemsSql = searching
    ? `WITH matched AS MATERIALIZED (
         SELECT a.id AS action_id ${FROM_SQL} ${where.sql}
       )
       SELECT ${ITEMS_SELECT} ${FROM_SQL} AND a.id IN (SELECT action_id FROM matched)
        -- «Новые сверху» — это по времени, а не по номеру: импортные действия
        -- вставлялись пачкой, и лента показывала июнь между сентябрьскими
        -- событиями. id остаётся вторым ключом — для устойчивого порядка.
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT $${where.params.length + 1}`
    : `SELECT ${ITEMS_SELECT} ${FROM_SQL} ${where.sql}
        -- «Новые сверху» — это по времени, а не по номеру: импортные действия
        -- вставлялись пачкой, и лента показывала июнь между сентябрьскими
        -- событиями. id остаётся вторым ключом — для устойчивого порядка.
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT $${where.params.length + 1}`;

  const [itemsRes, totalRes, typeCounts, objectTypeCounts] = await Promise.all([
    pool.query(itemsSql, [...where.params, limit]),
    /*
     * При поиске точное «всего» не считаем.
     *
     * Слово вроде «счет» встречается в тринадцати тысячах действий, и полный
     * пересчёт по полумиллиону строк занимал секунды на каждый ввод. Считаем
     * до потолка: «больше N» человеку говорит ровно столько же, сколько точное
     * число, а ждать не заставляет.
     */
    pool.query(
      searching
        ? `SELECT count(*)::int AS n FROM (SELECT 1 ${FROM_SQL} ${where.sql} LIMIT ${SEARCH_COUNT_CAP}) t`
        : `SELECT count(*)::int AS n ${FROM_SQL} ${where.sql}`,
      where.params
    ),
    countsBy('a.type', viewer, acc, opts, 'eventGroups', readScope),
    countsBy('ot.key', viewer, acc, opts, 'objectTypeKeys', readScope),
  ]);

  const total = (totalRes.rows[0] as { n: number } | undefined)?.n ?? 0;
  return {
    items: itemsRes.rows as ChronicleItem[],
    total,
    typeCounts,
    objectTypeCounts,
    truncated: total > itemsRes.rows.length,
  };
}
