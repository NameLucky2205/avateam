import { pool } from '../db.js';
import { hiddenFieldKeys, redactFeedActions } from '../permissions.js';
import { deliverySql } from '../helpdesk/delivery.js';
import { recordReadScopeSql, type Viewer } from './scope.js';
import { RELEASE_FEED_KIND } from '../dev/release-feed-kind.js';

// Колонки ленты (edit_history НАМЕРЕННО не выбираем — прошлые тексты наружу не
// отдаём; для удалённых text заменяется на NULL).
// Автор берётся подзапросами, а не JOIN: этот список колонок подставляется в
// пять разных выборок ленты, и присоединять к каждой таблицу пользователей
// пришлось бы правкой всех пяти. Без имени лента показывала одну дату —
// нельзя было понять, человек ответил или агент.
/*
 * Заготовки Planfix вида {event16}, {logintype2} — подписи полей, которые их
 * система подставляла при показе. К нам приехал текст без словаря, и в ленте
 * стояло «{event6}: {logintype2} Иван Петров {event8}: 14-11-2025». Убираем
 * их при чтении: данные не трогаем, а человеку показываем то, что читается.
 */
const PLANFIX_PLACEHOLDER = String.raw`\{[a-z]+[0-9]*\}`;
/** Пустые скобки, остающиеся от «[{event3}]:» после вычистки заготовки. */
const EMPTY_BRACKETS = String.raw`\[[[:space:]]*\][[:space:]]*:?`;
const cleanPlanfix = (expr: string): string => `btrim(
  regexp_replace(
    regexp_replace(
      regexp_replace(${expr}, '${PLANFIX_PLACEHOLDER}', '', 'g'),
      '${EMPTY_BRACKETS}', '', 'g'),
    '[[:space:]]{3,}', E'\n\n', 'g')
)`;

export const ACTION_COLUMNS = `
  id, type, direction, channel,
  CASE
    WHEN is_deleted THEN NULL
    WHEN payload ? '_planfix' THEN ${cleanPlanfix('text')}
    ELSE text
  END AS text,
  CASE
    WHEN payload ? '_planfix' AND payload ? 'html'
      THEN jsonb_set(payload, '{html}', to_jsonb(${cleanPlanfix("payload->>'html'")}))
    -- Номер релиза закрытого продукта выдал бы сам релиз: названия допишет nameReleaseChanges.
    WHEN payload->>'kind' = '${RELEASE_FEED_KIND}' THEN jsonb_build_object('kind', '${RELEASE_FEED_KIND}')
    ELSE payload
  END AS payload,
  author_id AS "authorId", created_at AS "createdAt",
  parent_action_id AS "parentActionId", is_hidden AS "isHidden",
  is_pinned AS "isPinned", is_deleted AS "isDeleted", edited_at AS "editedAt",
  /*
   * Имя автора: у перенесённых из Planfix комментариев оно лежит в payload.
   *
   * Импорт проставил всем 554 516 комментариям владельца аккаунта — переписка
   * компании за годы выглядела написанной одним человеком. Настоящее имя
   * пришло вместе с комментарием, и показать нужно именно его; у кого есть
   * учётка, того по-прежнему находят по author_id (см. authorLogin/Kind).
   */
  COALESCE(
    CASE WHEN payload ? '_planfix' THEN NULLIF(btrim(payload->>'author'), '') END,
    (SELECT NULLIF(btrim(COALESCE(u.name,'') || ' ' || COALESCE(u.surname,'')), '')
       FROM users u WHERE u.id = author_id)
  ) AS "authorName",
  -- У перенесённого комментария логин и вид берём только если автор опознан как
  -- наш пользователь: иначе чужая реплика подписалась бы учёткой владельца.
  CASE WHEN payload ? '_planfix' THEN NULL
       ELSE (SELECT u.login FROM users u WHERE u.id = author_id) END AS "authorLogin",
  CASE WHEN payload ? '_planfix' THEN NULL
       ELSE (SELECT u.kind FROM users u WHERE u.id = author_id) END AS "authorKind",
  -- Ответ клиенту: в очереди / отправлено / ошибка (helpdesk/delivery.ts).
  ${deliverySql('record_actions')} AS delivery`;

// Размер страницы ленты: у карточек бывают тысячи комментариев (макс 6234) — грузим
// последние ACTIONS_PAGE, старшие догружаются по кнопке (listRecordActionsBefore).
export const ACTIONS_PAGE = 60;

/**
 * Условие видимости внутренних комментариев для ленты записи.
 *
 * Внутренний комментарий (is_hidden) — это обсуждение команды по ходу переписки
 * с клиентом. Его не должен видеть внешний пользователь: клиент или контакт с
 * личным кабинетом, у которого нет статуса сотрудника (users.is_staff, миграция
 * 0066). Все свои видят его как раньше — включая аудитора: аудитор внутри
 * компании, он лишь не правит записи.
 *
 * Отсекаем в SQL, а не при сборке ответа: текст внутреннего обсуждения не должен
 * покидать сервер вообще. Фильтр по флагу в JSON, который потом «не показывает»
 * клиент, — это не ограничение доступа, а договорённость с интерфейсом.
 *
 * viewer не задан — вызов внутренний (сценарии, воркер): ограничивать нечего.
 */
function hiddenActionsSql(viewer?: Viewer): string {
  return viewer && !viewer.isStaff ? ' AND is_hidden = false' : '';
}

/**
 * Пустой комментарий из Planfix в ленту не попадает (жучок №136).
 *
 * Было: у сделки #50725 в ленте стоял «ПланФикс 20.01.2026, 23:55» без
 * единого слова — перенос записал реплику, от которой после очистки разметки
 * остались пробелы (неразрывные и нулевой ширины тоже). Человек открывал её,
 * искал текст и не находил. Отсекаем только перенесённые (payload._planfix):
 * свой пустой комментарий бывает носителем файла, его не трогаем. Данные не
 * удаляем — это фильтр показа, и счётчик ленты считается по нему же.
 */
const NOT_EMPTY_IMPORTED_COMMENT_SQL = ` AND NOT (type = 'comment' AND payload ? '_planfix'
  AND regexp_replace(translate(COALESCE(text, ''), chr(160) || chr(8203) || chr(8288) || chr(65279), ''), '[[:space:]]', '', 'g') = '')`;

/**
 * «Изменил поля», где все изменения — по скрытым от смотрящего полям (жучок №235).
 *
 * Такое действие участнику не показывается вовсе (почему не «изменено скрытое
 * поле» — см. redactFeedActions в permissions.ts). Отсекаем в SQL, а не только
 * при сборке ответа: счётчик ленты и «показать более ранние» считаются по этому
 * же условию, иначе лента обещала бы сообщения, которых не покажет. Действие,
 * где менялись и видимые поля, остаётся — скрытые изменения из него вырезает
 * redactFeedActions. CASE — потому что Postgres не обещает порядок вычисления
 * AND, а jsonb_array_elements на не-массиве падает.
 */
function hiddenFieldChangeSql(hidden: ReadonlySet<string>, params: unknown[]): string {
  if (hidden.size === 0) return '';
  params.push([...hidden]);
  return ` AND NOT (type = 'field_change' AND CASE
      WHEN jsonb_typeof(payload->'changes') = 'array' THEN
        jsonb_array_length(payload->'changes') > 0
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(payload->'changes') ch
                         WHERE NOT (COALESCE(ch->>'key', '') = ANY($${params.length}::text[])))
      ELSE false END)`;
}

/**
 * Условие ленты записи: видимость внутренних комментариев, без пустых
 * перенесённых и без правок только скрытых полей. Значения уходят в params.
 */
export function feedActionsSql(viewer: Viewer | undefined, hidden: ReadonlySet<string>, params: unknown[]): string {
  return `${hiddenActionsSql(viewer)}${NOT_EMPTY_IMPORTED_COMMENT_SQL}${hiddenFieldChangeSql(hidden, params)}`;
}

/** Скрытые от смотрящего поля типа записи; без смотрящего (внутренний вызов) — ничего. */
export async function hiddenFieldsOfRecord(recordId: number, viewer?: Viewer): Promise<Set<string>> {
  if (!viewer || viewer.role !== 'member') return new Set();
  const ot = (await pool.query(
    'SELECT object_type_id AS "otId" FROM records WHERE id=$1', [recordId]
  )).rows[0] as { otId: number } | undefined;
  return ot ? hiddenFieldKeys(Number(ot.otId), viewer.role) : new Set();
}

export interface FieldChangeItem {
  key: string;
  label?: string;
  old?: unknown;
  new?: unknown;
  [k: string]: unknown;
}

type RefKind = 'user' | 'record' | 'team' | 'directory';

/** Встроенные поля-ссылки записи (колонки records, логируются в mutations.ts). */
const BUILTIN_REF_KINDS: Readonly<Record<string, RefKind>> = {
  projectId: 'record',
  counterpartyId: 'record',
  parentId: 'record',
  contactId: 'record',
  teamId: 'team',
  authorId: 'user',
};

/** Типы пользовательских полей метамодели, хранящие id связанной сущности. */
const FIELD_TYPE_REF_KINDS: Readonly<Record<string, RefKind>> = {
  employee: 'user',
  user: 'user',
  users: 'user',
  contact: 'record',
  task: 'record',
  project: 'record',
  record: 'record',
  relation: 'record',
  directory: 'directory',
};

function parsePositiveId(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^[1-9]\d{0,15}$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

function extractRefIds(value: unknown): number[] {
  const single = parsePositiveId(value);
  if (single != null) return [single];
  if (Array.isArray(value) && value.length > 0) {
    const ids: number[] = [];
    for (const item of value) {
      const id = parsePositiveId(item);
      if (id != null) ids.push(id);
    }
    return ids;
  }
  return [];
}

function resolveRefValue(value: unknown, names: ReadonlyMap<number, string>): unknown {
  const single = parsePositiveId(value);
  if (single != null) return names.get(single) ?? value;
  if (Array.isArray(value) && value.length > 0) {
    let anyResolved = false;
    const parts = value.map((item) => {
      const id = parsePositiveId(item);
      if (id != null) {
        const label = names.get(id);
        if (label) {
          anyResolved = true;
          return label;
        }
      }
      return String(item);
    });
    return anyResolved ? parts.join(', ') : value;
  }
  return value;
}

/**
 * Подменить сырые id полей-ссылок в массивах изменений `field_change` на
 * человеческие имена пользователей, записей (проектов/контактов/задач), команд
 * и значений справочников.
 *
 * Обогащение идёт на чтении (лента и «История»), чтобы и старые исторические
 * записи вида «Пользователи: — → 81» / «Проект: — → 60785» читались по-человечески,
 * не ломая хранимые в БД сырые значения. Входные объекты не мутируются.
 */
export async function enrichFieldChangeGroups<T extends FieldChangeItem>(
  recordId: number,
  groups: readonly (readonly T[])[],
  objectTypeId?: number | null,
  viewer?: Viewer,
): Promise<T[][]> {
  // Быстрый путь: собираем ключи изменений, где вообще есть числовые id.
  const customKeysWithIds = new Set<string>();
  let hasAnyIds = false;
  for (const group of groups) {
    for (const ch of group) {
      if (!ch || typeof ch.key !== 'string') continue;
      if (extractRefIds(ch.old).length === 0 && extractRefIds(ch.new).length === 0) continue;
      hasAnyIds = true;
      if (!(ch.key in BUILTIN_REF_KINDS)) customKeysWithIds.add(ch.key);
    }
  }
  if (!hasAnyIds) return groups.map((g) => [...g]);

  const kindByKey = new Map<string, RefKind>(Object.entries(BUILTIN_REF_KINDS));
  if (customKeysWithIds.size > 0) {
    let otId = objectTypeId ?? null;
    if (otId == null) {
      const rec = (await pool.query(
        'SELECT object_type_id AS "otId" FROM records WHERE id=$1', [recordId]
      )).rows[0] as { otId: number } | undefined;
      otId = rec ? Number(rec.otId) : null;
    }
    if (otId != null) {
      const frows = (await pool.query(
        'SELECT key, type FROM fields WHERE object_type_id=$1 AND key = ANY($2::text[])',
        [otId, [...customKeysWithIds]]
      )).rows as { key: string; type: string }[];
      for (const f of frows) {
        const refKind = FIELD_TYPE_REF_KINDS[f.type];
        if (refKind) kindByKey.set(f.key, refKind);
      }
    }
  }

  const idsByKind: Record<RefKind, Set<number>> = {
    user: new Set(),
    record: new Set(),
    team: new Set(),
    directory: new Set(),
  };
  for (const group of groups) {
    for (const ch of group) {
      if (!ch || typeof ch.key !== 'string') continue;
      const kind = kindByKey.get(ch.key);
      if (!kind) continue;
      for (const id of extractRefIds(ch.old)) idsByKind[kind].add(id);
      for (const id of extractRefIds(ch.new)) idsByKind[kind].add(id);
    }
  }

  const totalRefs = idsByKind.user.size + idsByKind.record.size + idsByKind.team.size + idsByKind.directory.size;
  if (totalRefs === 0) return groups.map((g) => [...g]);

  const namesByKind: Record<RefKind, Map<number, string>> = {
    user: new Map(),
    record: new Map(),
    team: new Map(),
    directory: new Map(),
  };

  await Promise.all([
    idsByKind.user.size > 0
      ? pool.query(
          `SELECT id, NULLIF(btrim(COALESCE(name,'') || ' ' || COALESCE(surname,'')), '') AS name, login
             FROM users WHERE id = ANY($1::bigint[])`,
          [[...idsByKind.user]]
        ).then((r) => {
          for (const row of r.rows as { id: number | string; name: string | null; login: string | null }[]) {
            const label = row.name?.trim() || row.login?.trim();
            if (label) namesByKind.user.set(Number(row.id), label);
          }
        })
      : Promise.resolve(),
    idsByKind.record.size > 0
      ? (() => {
          const recParams: unknown[] = [[...idsByKind.record]];
          const scopeSql = viewer ? `AND r.deleted_at IS NULL ${recordReadScopeSql(viewer, recParams)}` : '';
          return pool.query(
            `SELECT r.id, NULLIF(btrim(r.title), '') AS title
               FROM records r
              WHERE r.id = ANY($1::bigint[])
                ${scopeSql}`,
            recParams
          ).then((r) => {
            for (const row of r.rows as { id: number | string; title: string | null }[]) {
              if (row.title) namesByKind.record.set(Number(row.id), row.title);
            }
          });
        })()
      : Promise.resolve(),
    idsByKind.team.size > 0
      ? pool.query(
          `SELECT id, NULLIF(btrim(name), '') AS name
             FROM teams WHERE id = ANY($1::bigint[])`,
          [[...idsByKind.team]]
        ).then((r) => {
          for (const row of r.rows as { id: number | string; name: string | null }[]) {
            if (row.name) namesByKind.team.set(Number(row.id), row.name);
          }
        })
      : Promise.resolve(),
    idsByKind.directory.size > 0
      ? pool.query(
          `SELECT id, NULLIF(btrim(value::text), '') AS value
             FROM directory_values WHERE id = ANY($1::bigint[])`,
          [[...idsByKind.directory]]
        ).then((r) => {
          for (const row of r.rows as { id: number | string; value: string | null }[]) {
            if (row.value) namesByKind.directory.set(Number(row.id), row.value);
          }
        })
      : Promise.resolve(),
  ]);

  return groups.map((group) => group.map((ch) => {
    if (!ch || typeof ch.key !== 'string') return ch;
    const kind = kindByKey.get(ch.key);
    if (!kind) return ch;
    const names = namesByKind[kind];
    if (names.size === 0) return ch;
    const nextOld = resolveRefValue(ch.old, names);
    const nextNew = resolveRefValue(ch.new, names);
    if (nextOld === ch.old && nextNew === ch.new) return ch;
    return { ...ch, old: nextOld, new: nextNew };
  }));
}

/**
 * «Изменён релиз задачи»: назвать релизы тем, кто видит продукт (GitLab #386). Остальные
 * видят ту же строку без названий. Импорт отложен: релизы сами зависят от записей.
 */
export async function nameReleaseChanges<T extends object>(
  entries: readonly T[], isChange: (entry: T) => boolean, viewer?: Viewer,
): Promise<T[]> {
  const idOf = (entry: T): number => Number((entry as { id?: unknown }).id);
  const ids = viewer ? entries.filter(isChange).map(idOf) : [];
  if (!viewer || !ids.length) return [...entries];
  const { releaseChangeTexts } = await import('../dev/product-releases.js');
  const texts = await releaseChangeTexts(viewer, ids);
  return entries.map((entry) => {
    const text = isChange(entry) ? texts.get(idOf(entry)) : undefined;
    return text ? { ...entry, text } : entry;
  });
}
const isReleaseChange = (a: Record<string, unknown>): boolean => (a.payload as { kind?: unknown } | null)?.kind === RELEASE_FEED_KIND;

/** Обогатить ленту записи именами: ссылки в `field_change` и релизы продукта. */
export async function enrichFieldChangeActions<T extends Record<string, unknown>>(
  recordId: number,
  actions: readonly T[],
  objectTypeId?: number | null,
  viewer?: Viewer,
): Promise<T[]> {
  const indexes: number[] = [];
  const groups: FieldChangeItem[][] = [];
  for (let i = 0; i < actions.length; i++) {
    const a = actions[i]!;
    if (a.type !== 'field_change') continue;
    const payload = a.payload as { changes?: unknown } | null | undefined;
    if (!payload || !Array.isArray(payload.changes) || payload.changes.length === 0) continue;
    indexes.push(i);
    groups.push(payload.changes as FieldChangeItem[]);
  }
  if (groups.length === 0) return nameReleaseChanges(actions, isReleaseChange, viewer);
  const enriched = await enrichFieldChangeGroups(recordId, groups, objectTypeId, viewer);
  const out = [...actions];
  for (let j = 0; j < indexes.length; j++) {
    const idx = indexes[j]!;
    const a = out[idx]!;
    const payload = a.payload as Record<string, unknown>;
    out[idx] = { ...a, payload: { ...payload, changes: enriched[j]! } };
  }
  return nameReleaseChanges(out, isReleaseChange, viewer);
}

/**
 * Догрузка более ранних действий ленты (кнопка «показать более ранние»).
 * Возвращает страницу действий с id < beforeId в хронологическом порядке + hasMore.
 * Видимость записи проверяется вызывающим (роут) через recordVisibleTo.
 */
export async function listRecordActionsBefore(
  recordId: number, beforeId: number, limit?: number, viewer?: Viewer,
): Promise<{ actions: Record<string, unknown>[]; hasMore: boolean; oldestId: number | null }> {
  const lim = Math.min(200, Math.max(1, Math.trunc(limit ?? ACTIONS_PAGE)));
  const hidden = await hiddenFieldsOfRecord(recordId, viewer);
  const pageParams: unknown[] = [recordId, Math.trunc(beforeId), lim];
  const page = (await pool.query(
    `SELECT ${ACTION_COLUMNS} FROM record_actions
      WHERE record_id=$1 AND id < $2${feedActionsSql(viewer, hidden, pageParams)} ORDER BY id DESC LIMIT $3`,
    pageParams
  )).rows.reverse();
  const oldestId: number | null = page.length ? page[0].id : null;
  const minParams: unknown[] = [recordId];
  const minId = (await pool.query(
    `SELECT min(id) AS minid FROM record_actions WHERE record_id=$1${feedActionsSql(viewer, hidden, minParams)}`, minParams
  )).rows[0]?.minid as number | null;
  const hasMore = oldestId != null && minId != null && oldestId > minId;
  const actions = await enrichFieldChangeActions(recordId, redactFeedActions(page, hidden), null, viewer);
  return { actions, hasMore, oldestId };
}
