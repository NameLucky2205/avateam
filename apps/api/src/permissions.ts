// Детальные права доступа по типам объектов × роль (admin/member).
//
// Консервативная модель (обратная совместимость):
//   • если строки прав в БД нет — действие разрешено по умолчанию
//     (view/create/edit = true, delete = false);
//   • owner и admin прикладной логикой НЕ ограничиваются:
//       - owner → всегда true (даже если в БД есть запись для admin/member);
//       - admin → по своей строке прав, а при её отсутствии — по дефолту;
//   • реально ограничивается только member по своей строке прав.
//
// Управляемые роли — только 'admin' и 'member'. owner намеренно не хранится:
// у него доступ всегда полный.
import { pool, tx } from './db.js';
import { accountId } from './metamodel.js';
import type { Role } from './auth/sessions.js';
import { auditPermissionChange, hasPermissionRole, permissionRoleAllows, permissionRoleScope } from './permission-context.js';
import { t as tr } from '@avateam/shared';

export type ManagedRole = 'admin' | 'member';
export type PermissionAction = 'view' | 'create' | 'edit' | 'delete';

/** Видимость записей (row-level) для роли: все / только свои / своей команды. */
export type RowScope = 'all' | 'own' | 'team' | 'own_and_team' | 'none';
const ROW_SCOPES: readonly RowScope[] = ['all', 'own', 'team'] as const;

function isRowScope(v: unknown): v is RowScope {
  return v === 'all' || v === 'own' || v === 'team';
}

export interface ObjectPermission {
  role: ManagedRole;
  canView: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  rowScope: RowScope;
}

const MANAGED_ROLES: readonly ManagedRole[] = ['admin', 'member'] as const;

/** Дефолт прав, когда строки в БД нет: разрешено всё, кроме удаления; видимость — все. */
function defaultPermission(role: ManagedRole): ObjectPermission {
  return { role, canView: true, canCreate: true, canEdit: true, canDelete: false, rowScope: 'all' };
}

interface PermissionRow {
  role: string;
  canView: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  rowScope: string;
}

/** Прочитать id типа объекта по ключу (в рамках текущего аккаунта). */
async function objectTypeIdByKey(key: string): Promise<number | null> {
  const acc = await accountId();
  const row = (await pool.query(
    'SELECT id FROM object_types WHERE account_id=$1 AND key=$2',
    [acc, key]
  )).rows[0] as { id: number } | undefined;
  return row ? row.id : null;
}

/** Загрузить сохранённые строки прав для типа объекта (по id). */
async function loadRows(objectTypeId: number): Promise<Map<ManagedRole, PermissionRow>> {
  const rows = (await pool.query(
    `SELECT role, can_view AS "canView", can_create AS "canCreate",
            can_edit AS "canEdit", can_delete AS "canDelete", row_scope AS "rowScope"
       FROM object_permissions WHERE object_type_id=$1`,
    [objectTypeId]
  )).rows as PermissionRow[];
  const map = new Map<ManagedRole, PermissionRow>();
  for (const r of rows) {
    if (r.role === 'admin' || r.role === 'member') map.set(r.role, r);
  }
  return map;
}

/**
 * Вернуть права для управляемых ролей (admin, member) типа объекта.
 * Отсутствующие в БД роли заполняются дефолтом. owner не включается.
 * Неизвестный ключ типа → дефолты для admin/member (без ошибки).
 */
export async function getPermissions(objectTypeKey: string): Promise<ObjectPermission[]> {
  const otId = await objectTypeIdByKey(objectTypeKey);
  const rows = otId == null ? new Map<ManagedRole, PermissionRow>() : await loadRows(otId);
  return MANAGED_ROLES.map((role): ObjectPermission => {
    const r = rows.get(role);
    if (!r) return defaultPermission(role);
    return {
      role,
      canView: r.canView,
      canCreate: r.canCreate,
      canEdit: r.canEdit,
      canDelete: r.canDelete,
      rowScope: isRowScope(r.rowScope) ? r.rowScope : 'all',
    };
  });
}

export interface PermissionInput {
  role: ManagedRole;
  canView: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  /** Опционально: видимость записей (row-level). Если не передано — 'all'. */
  rowScope?: RowScope;
}

/**
 * Upsert прав по (object_type_id, role) для управляемых ролей (admin/member).
 * Записи для owner и неизвестных ролей игнорируются. Возвращает актуальный
 * список (как getPermissions). Бросает 404, если тип объекта не найден.
 */
export async function setPermissions(
  objectTypeKey: string,
  perms: readonly PermissionInput[]
): Promise<ObjectPermission[]> {
  const otId = await objectTypeIdByKey(objectTypeKey);
  if (otId == null) throw Object.assign(new Error('Тип объекта не найден'), { status: 404 });
  const acc = await accountId();
  const before = await getPermissions(objectTypeKey);
  await tx(async (client) => {
  for (const p of perms) {
    if (p.role !== 'admin' && p.role !== 'member') continue;
    // rowScope не передан → не трогаем существующий (COALESCE при обновлении,
    // 'all' при вставке). Это защищает row_scope от сброса легаси-роутом
    // PUT /permissions (server.ts), который не присылает rowScope.
    const rowScope: RowScope | null = isRowScope(p.rowScope) ? p.rowScope : null;
    await client.query(
      `INSERT INTO object_permissions
         (account_id, object_type_id, role, can_view, can_create, can_edit, can_delete, row_scope)
       VALUES ($1,$2,$3,$4,$5,$6,$7, COALESCE($8,'all'))
       ON CONFLICT (object_type_id, role) DO UPDATE SET
         can_view = EXCLUDED.can_view,
         can_create = EXCLUDED.can_create,
         can_edit = EXCLUDED.can_edit,
         can_delete = EXCLUDED.can_delete,
         row_scope = COALESCE($8, object_permissions.row_scope)`,
      [acc, otId, p.role, p.canView, p.canCreate, p.canEdit, p.canDelete, rowScope]
    );
  }
  await auditPermissionChange('object_permissions', 'object-type:' + otId, before, perms, client);
  });
  return getPermissions(objectTypeKey);
}

/** Достать булево действие из строки прав. */
function rowAllows(row: PermissionRow, action: PermissionAction): boolean {
  switch (action) {
    case 'view': return row.canView;
    case 'create': return row.canCreate;
    case 'edit': return row.canEdit;
    case 'delete': return row.canDelete;
  }
}

/** Дефолтное разрешение действия при отсутствии строки прав. */
function defaultAllows(action: PermissionAction): boolean {
  return action !== 'delete';
}

/**
 * Может ли роль выполнить действие над типом объекта.
 * owner → всегда true; admin/member → по строке прав, а при её отсутствии —
 * по консервативному дефолту (view/create/edit разрешены, delete запрещён).
 * Принимает либо ключ типа (string), либо id типа (number) — один запрос в БД.
 */
export async function can(
  objectType: string | number,
  role: Role,
  action: PermissionAction
): Promise<boolean> {
  const otId = typeof objectType === 'number'
    ? objectType
    : await objectTypeIdByKey(objectType);
  if (otId == null) return hasPermissionRole() ? false : role === 'owner' || defaultAllows(action);
  if (!permissionRoleAllows(otId, action)) return false;
  if (role === 'owner') return true;
  if (role !== 'admin' && role !== 'member') return defaultAllows(action);

  const row = (await pool.query(
    `SELECT role, can_view AS "canView", can_create AS "canCreate",
            can_edit AS "canEdit", can_delete AS "canDelete"
       FROM object_permissions WHERE object_type_id=$1 AND role=$2`,
    [otId, role]
  )).rows[0] as PermissionRow | undefined;

  if (!row) return defaultAllows(action);
  return rowAllows(row, action);
}

/**
 * Типы объектов аккаунта, доступные роли на ПРОСМОТР, — одним запросом.
 * Для cross-type поиска: can() в цикле по типам давал N запросов на каждый
 * поисковый запрос. Логика та же, что в can(): owner — все; нет строки прав —
 * консервативный дефолт (view разрешён); есть строка — по can_view.
 */
export async function viewableObjectTypeIds(role: Role): Promise<number[]> {
  const acc = await accountId();
  const all = ((await pool.query(
    'SELECT id FROM object_types WHERE account_id=$1', [acc]
  )).rows as { id: number }[]).map((t) => t.id).filter((id) => permissionRoleAllows(id, 'view'));
  if (role === 'owner' || (role !== 'admin' && role !== 'member')) return all;
  if (!all.length) return all;

  const blocked = new Set(
    ((await pool.query(
      `SELECT object_type_id AS id FROM object_permissions
        WHERE role=$1 AND NOT can_view AND object_type_id = ANY($2::int[])`,
      [role, all]
    )).rows as { id: number }[]).map((r) => r.id)
  );
  return all.filter((id) => !blocked.has(id));
}

// ─────────────────────────────────────────────────────────────────────────
// ROW-LEVEL: видимость записей по row_scope роли.
// ─────────────────────────────────────────────────────────────────────────

/**
 * row_scope роли для типа объекта. owner/admin → всегда 'all' (не ограничиваются).
 * member → по своей строке прав; при отсутствии строки — 'all' (обратная
 * совместимость; для member 'all' означает текущее поведение memberScopeSql:
 * команда + автор + исполнитель — см. records.ts).
 */
export async function getRowScope(objectType: string | number, role: Role): Promise<RowScope> {
  const otId = typeof objectType === 'number' ? objectType : await objectTypeIdByKey(objectType);
  if (otId == null) return hasPermissionRole() ? 'none' : 'all';
  const customScope = permissionRoleScope(otId);
  if (customScope === 'none' || role !== 'member') return customScope;
  const row = (await pool.query(
    `SELECT row_scope AS "rowScope" FROM object_permissions WHERE object_type_id=$1 AND role=$2`,
    [otId, role]
  )).rows[0] as { rowScope: string } | undefined;
  const baseScope = row && isRowScope(row.rowScope) ? row.rowScope : 'all';
  if (baseScope === 'all') return customScope;
  if (customScope === 'all' || customScope === baseScope) return baseScope;
  return 'own_and_team';
}

/** Контекст пользователя для построения row-scope SQL-условия. */
export interface ScopeViewer {
  userId: number;
  role: Role;
}

/**
 * SQL-условие видимости записей по row_scope роли пользователя.
 * Возвращает строку, которую можно дописать к WHERE через ` AND (...)`:
 *   • 'all'  → '' (нет ограничения; для member текущая логика остаётся в records.ts);
 *   • 'own'  → автор ИЛИ исполнитель = viewer;
 *   • 'team' → запись принадлежит одной из команд viewer.
 * paramIndex — индекс плейсхолдера, по которому в params лежит viewer.userId.
 * Алиас таблицы records предполагается 'r' (как в RECORD_SELECT/records.ts).
 * owner/admin → '' (не ограничиваются). Пустая строка = «без условия».
 */
export function rowScopeSql(scope: RowScope, viewer: ScopeViewer, paramIndex: number): string {
  if (viewer.role !== 'member' && !hasPermissionRole()) return '';
  if (scope === 'none') return 'FALSE';
  if (scope === 'own_and_team') return '(' + rowScopeSql('own', viewer, paramIndex) + ') AND (' + rowScopeSql('team', viewer, paramIndex) + ')';
  if (scope === 'own') {
    return `(r.author_id=$${paramIndex}
             OR EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id=r.id AND ra.user_id=$${paramIndex}))`;
  }
  if (scope === 'team') {
    return `r.team_id IN (SELECT team_id FROM team_members WHERE user_id=$${paramIndex})`;
  }
  return ''; // 'all' — без ограничения (для member дефолт оставляет memberScopeSql)
}

// ─────────────────────────────────────────────────────────────────────────
// FIELD-LEVEL: права на отдельные поля типа объекта × роль.
// ─────────────────────────────────────────────────────────────────────────

export interface FieldPermission {
  fieldKey: string;
  role: ManagedRole;
  canView: boolean;
  canEdit: boolean;
}

interface FieldPermissionRow {
  fieldKey: string;
  role: string;
  canView: boolean;
  canEdit: boolean;
}

/**
 * «Редактировать, не видя» не бывает (жучок №237).
 *
 * Было: в «Правах на поля» можно было снять «Просмотр» и оставить «Ред.». Поле
 * пропадало из ответа, а карточка рисовала его пустым редактируемым — участник
 * вписывал значение и вслепую перезаписывал то, чего не должен знать. Теперь
 * снятый просмотр снимает и правку: при сохранении, при чтении старых строк
 * (до миграции 0194 такие лежали в базе) и в проверке записи.
 */
export function normalizeFieldRule(canView: boolean, canEdit: boolean): { canView: boolean; canEdit: boolean } {
  return { canView, canEdit: canView && canEdit };
}

/**
 * Прочитать все сохранённые field-права для типа объекта (только admin/member).
 * Поля, для которых строки нет, не возвращаются — потребитель трактует их как
 * разрешённые по умолчанию (can_view=true, can_edit=true). Неизвестный ключ → [].
 */
export async function getFieldPermissions(objectTypeKey: string): Promise<FieldPermission[]> {
  const otId = await objectTypeIdByKey(objectTypeKey);
  if (otId == null) return [];
  const rows = (await pool.query(
    `SELECT field_key AS "fieldKey", role, can_view AS "canView", can_edit AS "canEdit"
       FROM field_permissions WHERE object_type_id=$1 ORDER BY field_key, role`,
    [otId]
  )).rows as FieldPermissionRow[];
  return rows
    .filter((r) => r.role === 'admin' || r.role === 'member')
    .map((r): FieldPermission => ({
      fieldKey: r.fieldKey,
      role: r.role as ManagedRole,
      ...normalizeFieldRule(r.canView, r.canEdit),
    }));
}

export interface FieldPermissionInput {
  fieldKey: string;
  role: ManagedRole;
  canView: boolean;
  canEdit: boolean;
}

/**
 * Полностью переустановить field-права типа объекта (delete + insert в транзакции
 * не требуется — upsert по уникальному ключу). Записи для owner/неизвестных ролей
 * игнорируются. Возвращает актуальный список. Бросает 404, если тип не найден.
 */
export async function setFieldPermissions(
  objectTypeKey: string,
  perms: readonly FieldPermissionInput[]
): Promise<FieldPermission[]> {
  const otId = await objectTypeIdByKey(objectTypeKey);
  if (otId == null) throw Object.assign(new Error('Тип объекта не найден'), { status: 404 });
  const acc = await accountId();
  const before = await getFieldPermissions(objectTypeKey);
  await tx(async (client) => {
  for (const p of perms) {
    if (p.role !== 'admin' && p.role !== 'member') continue;
    if (typeof p.fieldKey !== 'string' || !p.fieldKey) continue;
    await client.query(
      `INSERT INTO field_permissions
         (account_id, object_type_id, field_key, role, can_view, can_edit)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (account_id, object_type_id, field_key, role) DO UPDATE SET
         can_view = EXCLUDED.can_view,
         can_edit = EXCLUDED.can_edit`,
      [acc, otId, p.fieldKey, p.role, p.canView, normalizeFieldRule(p.canView, p.canEdit).canEdit]
    );
  }
  await auditPermissionChange('field_permissions', 'object-type:' + otId, before, perms, client);
  });
  return getFieldPermissions(objectTypeKey);
}

/**
 * Загрузить карту field-прав для конкретной роли по id типа объекта.
 * Ключ — field_key; значение — {canView, canEdit}. Поля без строки отсутствуют
 * в карте → потребитель трактует их как разрешённые по умолчанию.
 */
async function loadFieldRulesFor(
  objectTypeId: number, role: ManagedRole
): Promise<Map<string, { canView: boolean; canEdit: boolean }>> {
  const rows = (await pool.query(
    `SELECT field_key AS "fieldKey", can_view AS "canView", can_edit AS "canEdit"
       FROM field_permissions WHERE object_type_id=$1 AND role=$2`,
    [objectTypeId, role]
  )).rows as { fieldKey: string; canView: boolean; canEdit: boolean }[];
  const map = new Map<string, { canView: boolean; canEdit: boolean }>();
  for (const r of rows) map.set(r.fieldKey, normalizeFieldRule(r.canView, r.canEdit));
  return map;
}

/**
 * Убрать из data поля, недоступные роли на просмотр (can_view=false).
 * owner/admin не ограничиваются — data возвращается как есть. Возвращает НОВЫЙ
 * объект (исходный не мутируется). Поля без явной строки прав остаются видимыми.
 */
export async function filterRecordFieldsForViewer(
  objectType: string | number,
  role: Role,
  data: Record<string, unknown> | null | undefined
): Promise<Record<string, unknown>> {
  if (role !== 'member') return { ...(data ?? {}) };
  const otId = typeof objectType === 'number' ? objectType : await objectTypeIdByKey(objectType);
  if (otId == null) return { ...(data ?? {}) };
  const rules = await loadFieldRulesFor(otId, 'member');
  return applyFieldViewRules(rules, data);
}

/** Тип карты field-правил, возвращаемой loadFieldRulesFor/fieldRuleCache. */
export type FieldRuleMap = Map<string, { canView: boolean; canEdit: boolean }>;

/**
 * Синхронно применить карту field-правил к data: удалить поля с can_view=false.
 * Возвращает НОВЫЙ объект (исходный не мутируется). Пустая карта → data как есть.
 */
export function applyFieldViewRules(
  rules: FieldRuleMap,
  data: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  const safe: Record<string, unknown> = { ...(data ?? {}) };
  if (rules.size === 0) return safe;
  for (const [key, rule] of rules) {
    if (!rule.canView && key in safe) delete safe[key];
  }
  return safe;
}

/**
 * Кэширующий загрузчик field-правил на время ОДНОГО запроса (список записей).
 * Устраняет N+1: правила по (objectTypeId) грузятся один раз и переиспользуются
 * для всех строк выдачи. Для owner/admin всегда пустая карта (правила не применяются).
 * Использовать в циклах listRecords/searchRecordsByFilter вместо per-row вызова
 * filterRecordFieldsForViewer.
 */
export function fieldRuleCache(role: Role): (objectTypeId: number) => Promise<FieldRuleMap> {
  const empty: FieldRuleMap = new Map();
  if (role !== 'member') return async () => empty;
  const cache = new Map<number, FieldRuleMap>();
  return async (objectTypeId: number): Promise<FieldRuleMap> => {
    const cached = cache.get(objectTypeId);
    if (cached) return cached;
    const rules = await loadFieldRulesFor(objectTypeId, 'member');
    cache.set(objectTypeId, rules);
    return rules;
  };
}

/**
 * Запретить запись полей, недоступных роли на редактирование (can_edit=false).
 * owner/admin не ограничиваются. dataKeys — ключи полей из патча/создания.
 * Бросает Error со status:403 при попытке записать защищённое поле.
 */
export async function assertCanEditFields(
  objectType: string | number,
  role: Role,
  dataKeys: readonly string[]
): Promise<void> {
  if (role !== 'member') return;
  if (!dataKeys.length) return;
  const otId = typeof objectType === 'number' ? objectType : await objectTypeIdByKey(objectType);
  if (otId == null) return;
  const rules = await loadFieldRulesFor(otId, 'member');
  if (rules.size === 0) return;
  for (const key of dataKeys) {
    const rule = rules.get(key);
    if (rule && !rule.canEdit) {
      throw Object.assign(
        new Error(tr('Недостаточно прав: редактирование поля «{v0}» запрещено', { v0: key })),
        { status: 403 }
      );
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────
// СКРЫТЫЕ ПОЛЯ ВНЕ КАРТОЧКИ: лента, история, отчёты, фильтры, метамодель.
//
// Убрать ключ из data карточки мало: значение поля утекало всеми путями, где
// его читают не из data напрямую — «было → стало» в ленте (жучок №235),
// группировка отчёта по data->>key (№236), подпись и редактор поля в карточке,
// собранные по метамодели (№237), фильтр и сортировка списка (по выдаче
// «data.interest = X» значение подбирается за десяток запросов). Все эти места
// спрашивают одно — какие поля скрыты от роли — и спрашивают здесь.
// ─────────────────────────────────────────────────────────────────────────

/**
 * Ключи полей, скрытых от роли на просмотр.
 *
 * objectType — тип записи; null — отчёт или поиск по всем типам сразу: тогда
 * скрытым считается поле, скрытое хотя бы в одном типе аккаунта. Иначе отчёт
 * «по всем типам, разрез по interest» раскрыл бы значения сделок, где поле
 * закрыто, — строка `data->>'interest'` у всех типов одна и та же.
 * Для owner/admin проверяется только явный запрос к архивному результату сделки.
 */
export async function hiddenFieldKeys(
  objectType: string | number | null, role: Role, requested: readonly string[] = []
): Promise<Set<string>> {
  const hidden = await roleHiddenFields(objectType, role);
  // Старый клиент может обратиться к архивному результату в обход метамодели.
  // Проверка нужна только по запросу ключа. У другого типа он может быть рабочим.
  if (requested.includes('closed_result') && !hidden.has('closed_result')) {
    const params: unknown[] = [await accountId()];
    const scope = objectType == null ? '' : typeof objectType === 'number'
      ? `AND ot.id=$${params.push(objectType)}`
      : `AND ot.key=$${params.push(objectType)}`;
    const archived = await pool.query(
      `SELECT 1 FROM fields f JOIN object_types ot ON ot.id=f.object_type_id
        WHERE ot.account_id=$1 AND f.key='closed_result' AND f.options->>'retired'='true'
          ${scope} LIMIT 1`, params
    );
    if (archived.rows.length) hidden.add('closed_result');
  }
  return hidden;
}

async function roleHiddenFields(objectType: string | number | null, role: Role): Promise<Set<string>> {
  if (role !== 'member') return new Set();
  if (objectType == null) {
    const acc = await accountId();
    const rows = (await pool.query(
      `SELECT DISTINCT fp.field_key AS "fieldKey"
         FROM field_permissions fp JOIN object_types ot ON ot.id = fp.object_type_id
        WHERE ot.account_id=$1 AND fp.role='member' AND NOT fp.can_view`,
      [acc]
    )).rows as { fieldKey: string }[];
    return new Set(rows.map((r) => r.fieldKey));
  }
  const otId = typeof objectType === 'number' ? objectType : await objectTypeIdByKey(objectType);
  if (otId == null) return new Set();
  return hiddenKeysOf(await loadFieldRulesFor(otId, 'member'));
}

/** Ключи с can_view=false из карты правил. Чистая функция. */
export function hiddenKeysOf(rules: FieldRuleMap): Set<string> {
  const out = new Set<string>();
  for (const [key, rule] of rules) if (!rule.canView) out.add(key);
  return out;
}

/**
 * Отказать, если запрос ссылается на скрытое поле (измерение и метрика отчёта,
 * условие фильтра, сортировка). 403, а не молчаливый пропуск условия: пропуск
 * вернул бы «все записи» под видом отфильтрованных, а это неправда на экране.
 * Чистая функция — множество скрытых ключей приходит готовым.
 */
export function assertNoHiddenFields(keys: Iterable<string>, hidden: ReadonlySet<string>): void {
  if (hidden.size === 0) return;
  for (const key of keys) {
    if (hidden.has(key)) {
      throw Object.assign(
        new Error(tr('Недостаточно прав: поле «{v0}» вам недоступно', { v0: key })),
        { status: 403 }
      );
    }
  }
}

/** То же, что assertNoHiddenFields, с загрузкой правил роли для типа (null — все типы). */
export async function assertFieldsViewable(
  objectType: string | number | null, role: Role, keys: readonly string[]
): Promise<void> {
  if (keys.length === 0) return;
  assertNoHiddenFields(keys, await hiddenFieldKeys(objectType, role, keys));
}

/**
 * Метамодель типа без скрытых полей: карточка, колонки списка, конструктор
 * отчётов и фильтры строятся по ней. Пока скрытое поле оставалось в описании
 * типа, карточка рисовала его подписью «—» и пустым полем ввода (жучок №237).
 * Возвращает НОВЫЙ объект.
 */
export function withoutHiddenFields<T extends { fields: readonly { key: string }[] }>(
  ot: T, hidden: ReadonlySet<string>
): T {
  if (hidden.size === 0) return ot;
  return { ...ot, fields: ot.fields.filter((f) => !hidden.has(f.key)) };
}

/** Изменение поля в ленте: {key, label, old, new}. */
interface FieldChangeLike { key?: unknown }

/** Изменения без скрытых полей. Чистая функция; не массив → пустой массив. */
export function visibleFieldChanges<C extends FieldChangeLike>(
  changes: unknown, hidden: ReadonlySet<string>
): C[] {
  if (!Array.isArray(changes)) return [];
  return (changes as C[]).filter((c) => !(typeof c?.key === 'string' && hidden.has(c.key)));
}

/**
 * Лента записи без следов скрытых полей (жучок №235).
 *
 * Выбрано «строки нет», а не «изменено скрытое поле»: подпись поля в карточке
 * участнику уже не показывается (№237), и строка «изменено скрытое поле» в
 * ленте выдавала бы и само поле, и моменты его правки — по датам «Интерес»
 * сделки читается не хуже, чем по значению. Действие, где менялись и видимые
 * поля, остаётся — без скрытых изменений. Действие, где менялись только
 * скрытые, исключается ещё в SQL (hiddenFieldChangeSql в records.ts), чтобы
 * счётчик ленты считался по тому же правилу; здесь его досекаем на случай
 * вызова без SQL-условия. Возвращает НОВЫЙ массив, исходный не мутируется.
 */
export function redactFeedActions<A extends { type?: unknown; payload?: unknown }>(
  actions: readonly A[], hidden: ReadonlySet<string>
): A[] {
  if (hidden.size === 0) return [...actions];
  const out: A[] = [];
  for (const a of actions) {
    if (a.type !== 'field_change') { out.push(a); continue; }
    const payload = (a.payload && typeof a.payload === 'object' ? a.payload : {}) as Record<string, unknown>;
    const before = Array.isArray(payload.changes) ? payload.changes : [];
    const changes = visibleFieldChanges(before, hidden);
    if (before.length > 0 && changes.length === 0) continue;
    out.push(changes.length === before.length ? a : { ...a, payload: { ...payload, changes } });
  }
  return out;
}

/**
 * SQL-условие «поле скрыто от участника в этом типе» — для запросов, которые
 * идут по многим записям разных типов сразу (хроника) и не могут загрузить
 * правила заранее. Аргументы — ДОВЕРЕННЫЕ SQL-выражения из кода (колонка,
 * ->> по json), не ввод: ввод сюда не попадает никогда.
 */
export function hiddenFieldForMemberSql(typeIdExpr: string, keyExpr: string): string {
  return `EXISTS (SELECT 1 FROM field_permissions fp
                   WHERE fp.object_type_id = ${typeIdExpr} AND fp.role = 'member'
                     AND NOT fp.can_view AND fp.field_key = ${keyExpr})`;
}

/**
 * Значение поля записи в SQL с учётом прав роли: скрытое от участника — NULL.
 * Для выборок, где поле нужно как колонка (карточки досок, «Мои задачи»):
 * правила по типу каждой строки проверяются в том же запросе. key — ключ
 * поля из кода, не ввод; на всякий случай проверяется форма.
 */
export function visibleDataSql(
  role: Role | undefined, typeIdExpr: string, key: string, expr: string
): string {
  if (!/^[a-zA-Z0-9_]+$/.test(key)) throw new Error(tr('visibleDataSql: недопустимый ключ поля «{v0}»', { v0: key }));
  if (role !== 'member') return expr;
  return `(CASE WHEN ${hiddenFieldForMemberSql(typeIdExpr, `'${key}'`)} THEN NULL ELSE ${expr} END)`;
}
