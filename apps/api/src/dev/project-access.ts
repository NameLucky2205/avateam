import { projectVisibilitySchema, type ProjectVisibilityInfo, type ProjectVisibilityInput } from '@avateam/shared';
import { pool, tx, type Db } from '../db.js';
import type { Viewer } from '../records.js';
import { customPermissionReadSql, runWithActorPermissions } from '../permission-context.js';

const error = (message: string, status: number): Error => Object.assign(new Error(message), { status });

/** Traverse all inherited project edges transitively. UNION over IDs terminates cycles. */
function projectContextCte(
  name: string, seedSelect: string,
  override?: { recordIdSql: string; parentIdSql: string; projectIdSql: string },
): string {
  const parent = override ? `CASE WHEN context_record.id = ${override.recordIdSql} THEN ${override.parentIdSql} ELSE context_record.parent_id END` : 'context_record.parent_id';
  const project = override ? `CASE WHEN context_record.id = ${override.recordIdSql} THEN ${override.projectIdSql} ELSE context_record.project_id END` : 'context_record.project_id';
  return `${name}(id) AS (
    ${seedSelect}
    UNION
    SELECT linked.id FROM ${name} context
    JOIN records context_record ON context_record.id = context.id
    CROSS JOIN LATERAL (
      SELECT ${parent} AS id
      UNION SELECT ${project}
      UNION SELECT context_board.project_id FROM record_locations context_location
        JOIN boards context_board ON context_board.id = context_location.board_id
        WHERE context_location.record_id = context_record.id
    ) linked
    WHERE linked.id IS NOT NULL
  )`;
}

/** Обратный обход всех связей: UNION по ID завершает циклы и учитывает каждое размещение. */
function projectDescendantsCte(name: string, seedSelect: string): string {
  return `${name}(id) AS (
    ${seedSelect}
    UNION
    SELECT linked.id FROM ${name} context
    JOIN (
      SELECT child.id, child.parent_id AS ancestor_id FROM records child WHERE child.parent_id IS NOT NULL
      UNION ALL
      SELECT child.id, child.project_id AS ancestor_id FROM records child WHERE child.project_id IS NOT NULL
      UNION ALL
      SELECT context_location.record_id AS id, context_board.project_id AS ancestor_id
        FROM boards context_board JOIN record_locations context_location ON context_location.board_id = context_board.id
       WHERE context_board.project_id IS NOT NULL
    ) linked ON linked.ancestor_id = context.id
  )`;
}

/** Закрытые проекты, в которые зритель userParam не допущен (владелец и выданный доступ — допущены). */
function deniedProjectsSql(userParam: string): string {
  return `SELECT project_acl.project_id FROM project_access project_acl
    WHERE project_acl.mode <> 'all' AND project_acl.owner_id IS DISTINCT FROM ${userParam}
      AND NOT (project_acl.mode = 'selected' AND EXISTS (
        SELECT 1 FROM project_access_users project_grant
        JOIN users project_recipient ON project_recipient.id = project_grant.user_id
          AND project_recipient.account_id = project_grant.account_id
          AND project_recipient.status = 'active' AND project_recipient.kind = 'staff' AND project_recipient.type = 'user'
        WHERE project_grant.project_id = project_acl.project_id
          AND project_grant.account_id = project_acl.account_id AND project_grant.user_id = ${userParam}
      ))`;
}

/** Список скрытых записей строится один раз на запрос, включая все их дочерние связи. */
export function projectVisibilitySql(projectIdSql: string, userParam: string): string {
  const denied = deniedProjectsSql(userParam);
  // Не связываем рекурсивный подзапрос с внешней записью: PostgreSQL может
  // построить hashed SubPlan один раз вместо обхода предков для каждой строки.
  return `((${projectIdSql}) IS NULL OR (${projectIdSql}) NOT IN (
    WITH RECURSIVE ${projectDescendantsCte('denied_project_context', denied)}
    SELECT id FROM denied_project_context
  ))`;
}

/**
 * Те же скрытые записи, что отсекает projectVisibilitySql, — списком, одним
 * запросом заранее. Нужен экрану, который читает записи несколькими запросами
 * подряд (входной экран документооборота, жучок №221): рекурсивный обход в
 * каждом из них планировщик оценивал в 210 тыс. (108 тыс. строк) при 0 строк на
 * деле, и оценка включала JIT — 60–130 мс компиляции на каждый запрос. Список
 * передают в recordReadScopeSql({ hiddenIds }). NULL в нём не бывает: начало
 * обхода — первичный ключ project_access, дальше — id записей.
 */
export async function hiddenProjectRecordIds(userId: number): Promise<number[]> {
  // Обычно закрытых для зрителя проектов нет — тогда и обходить нечего.
  const denied = (await pool.query(deniedProjectsSql('$1::bigint'), [userId])).rows.map(row => Number(row.project_id));
  if (!denied.length) return [];
  // Обход от известных проектов; та же оценка в сотни тысяч включила бы JIT.
  return tx(async (client) => {
    await client.query('SET LOCAL jit = off');
    const rows = (await client.query(`WITH RECURSIVE ${projectDescendantsCte('denied_project_context',
      'SELECT unnest($1::bigint[])')} SELECT id FROM denied_project_context`, [denied])).rows;
    return rows.map(row => Number(row.id));
  });
}

/**
 * Видимость зрителя, посчитанная один раз на запрос.
 *
 * Обходы проектов (закрытые — projectRecordScopeSql, допущенные —
 * projectMemberScopeSql) стояли рекурсией в каждом запросе со списком записей:
 * поиск, справочник для выпадающих списков, доски. Планировщик оценивал их в
 * сотни тысяч строк при единицах на деле, и оценка включала JIT — сотни
 * функций компиляции на каждый запрос (аудит 22.10.2026: поиск p50 335 мс,
 * справочник 457 мс). Списки считаются здесь двумя лёгкими запросами и
 * передаются в recordReadScopeSql и соседей; правила — те же функции, что
 * строят обходы, своих здесь нет.
 */
export interface ReadScope {
  /** Записи закрытых для зрителя проектов (hiddenProjectRecordIds). */
  hiddenIds?: readonly number[];
  /** Записи проектов, куда участник допущен (memberProjectRecordIds); только для member. */
  memberProjectIds?: readonly number[];
}

/**
 * Какие из записей ids лежат в допущенных проектах участника — обходом ВВЕРХ
 * от каждой записи (родитель, проект, проект доски), а не вниз от всех
 * допущенных проектов.
 *
 * memberProjectRecordIds разворачивает потомков всех открытых проектов — у
 * участника это тысячи записей и ~90 мс на каждый запрос (журнал прода
 * 08–10.11.2026: карточка у участника 250 мс против 46 у администратора). Для
 * карточки нужна видимость пяти известных записей: самой и четырёх подписей
 * связей. Запись — потомок допущенного проекта ровно тогда, когда среди её
 * предков (включая её саму) есть допущенный проект: рёбра те же, что в
 * projectDescendantsCte, пройденные в обратную сторону (projectContextCte).
 *
 * Результат верен ТОЛЬКО для записей из ids: передавать его в
 * recordReadScopeSql можно лишь там, где запрос проверяет именно их.
 */
export async function memberProjectIdsAmong(userId: number, ids: readonly number[]): Promise<number[]> {
  const seeds = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  if (!seeds.length) return [];
  const rows = (await pool.query<{ seed: string }>(
    `WITH RECURSIVE member_record_ancestors(seed, id) AS (
       SELECT s, s FROM unnest($1::bigint[]) s
       UNION
       SELECT ancestors.seed, linked.id FROM member_record_ancestors ancestors
       JOIN records ancestor_record ON ancestor_record.id = ancestors.id
       CROSS JOIN LATERAL (
         SELECT ancestor_record.parent_id AS id
         UNION SELECT ancestor_record.project_id
         UNION SELECT ancestor_board.project_id FROM record_locations ancestor_location
           JOIN boards ancestor_board ON ancestor_board.id = ancestor_location.board_id
           WHERE ancestor_location.record_id = ancestor_record.id
       ) linked
       WHERE linked.id IS NOT NULL
     )
     SELECT DISTINCT seed FROM member_record_ancestors
      WHERE id IN (${permittedProjectsSql('$2::bigint')})`,
    [seeds, userId],
  )).rows;
  return rows.map((row) => Number(row.seed));
}

/**
 * Видимость для запроса, который проверяет только записи ids (карточка,
 * точечная проверка). Закрытые проекты — общим списком (обычно пустым), а
 * допущенные проекты участника — обходом вверх от этих записей.
 */
export async function readScopeForRecords(viewer: Viewer, ids: readonly number[]): Promise<ReadScope> {
  const [hiddenIds, memberProjectIds] = await Promise.all([
    hiddenProjectRecordIds(viewer.userId),
    viewer.role === 'member' ? memberProjectIdsAmong(viewer.userId, ids) : Promise.resolve(undefined),
  ]);
  return memberProjectIds ? { hiddenIds, memberProjectIds } : { hiddenIds };
}

export async function readScopeOf(viewer: Viewer): Promise<ReadScope> {
  const [hiddenIds, memberProjectIds] = await Promise.all([
    hiddenProjectRecordIds(viewer.userId),
    viewer.role === 'member' ? memberProjectRecordIds(viewer.userId) : Promise.resolve(undefined),
  ]);
  return memberProjectIds ? { hiddenIds, memberProjectIds } : { hiddenIds };
}

/**
 * Видимость для отборов «на мне», «я постановщик», «наблюдаю» (GitLab #388).
 *
 * readScopeOf разворачивает ВСЕ записи допущенных проектов участника — десятки
 * тысяч номеров параметром в каждый запрос. Своим записям список не нужен:
 * автора, исполнителя и наблюдателя memberScopeSql пропускает сам. Проверять
 * по проектам остаётся только проекты досок — их и считаем.
 *
 * Верно ТОЛЬКО там, где каждая запись запроса — своя или проект доски. Чужие
 * записи (релиз, блокер) добавляют через memberProjectIdsAmong.
 */
export async function ownReadScope(viewer: Viewer): Promise<ReadScope> {
  if (viewer.role !== 'member') return readScopeOf(viewer);
  const boards = await pool.query<{ id: string }>(
    'SELECT DISTINCT project_id AS id FROM boards WHERE archived_at IS NULL AND project_id IS NOT NULL');
  return readScopeForRecords(viewer, boards.rows.map((row) => Number(row.id)));
}

/**
 * Условие «запись idSql не из закрытого проекта» по готовому списку — пара
 * к projectVisibilitySql. Пустой список — условия нет; NULL проходит, как там.
 */
export function notHiddenSql(idSql: string, hiddenIds: readonly number[], params: unknown[]): string {
  if (!hiddenIds.length) return 'TRUE';
  return `((${idSql}) IS NULL OR NOT ((${idSql}) = ANY($${params.push([...hiddenIds])}::bigint[])))`;
}

/** Every inherited association restricts the record, including a public child of a private project. */
export function projectRecordScopeSql(userParam: string, alias = 'r'): string {
  return projectVisibilitySql(`${alias}.id`, userParam);
}

/** Проекты, в которые зритель userParam допущен явно: открытый доступ, владелец, выданный доступ. */
function permittedProjectsSql(userParam: string): string {
  return `SELECT member_project_acl.project_id FROM project_access member_project_acl
    WHERE ((member_project_acl.mode = 'all' AND EXISTS (
        SELECT 1 FROM users member_staff WHERE member_staff.id=${userParam}
          AND member_staff.status='active' AND member_staff.kind='staff'
      ))
      OR member_project_acl.owner_id = ${userParam}
      OR (member_project_acl.mode = 'selected' AND EXISTS (
        SELECT 1 FROM project_access_users member_project_grant
        JOIN users member_recipient ON member_recipient.id=member_project_grant.user_id
          AND member_recipient.account_id=member_project_grant.account_id
          AND member_recipient.status='active' AND member_recipient.kind='staff' AND member_recipient.type='user'
        WHERE member_project_grant.project_id = member_project_acl.project_id
          AND member_project_grant.account_id = member_project_acl.account_id
          AND member_project_grant.user_id = ${userParam}
      )))`;
}

/** Explicit public access or a grant establishes membership without changing a team. */
export function projectMemberScopeSql(userParam: string, alias = 'r'): string {
  return `${alias}.id IN (
    WITH RECURSIVE ${projectDescendantsCte('member_project_context', permittedProjectsSql(userParam))}
    SELECT id FROM member_project_context
  )`;
}

/**
 * Те же записи, что пропускает projectMemberScopeSql, — списком, заранее
 * (пара к hiddenProjectRecordIds). У участника этот обход стоит в каждом
 * запросе со списком записей, и его оценка вместе с обходом закрытых проектов
 * переваливала порог JIT даже без единого закрытого проекта.
 */
export async function memberProjectRecordIds(userId: number): Promise<number[]> {
  const seeds = (await pool.query(permittedProjectsSql('$1::bigint'), [userId])).rows.map(row => Number(row.project_id));
  if (!seeds.length) return [];
  return tx(async (client) => {
    await client.query('SET LOCAL jit = off');
    const rows = (await client.query(`WITH RECURSIVE ${projectDescendantsCte('member_project_context',
      'SELECT unnest($1::bigint[])')} SELECT id FROM member_project_context`, [seeds])).rows;
    return rows.map(row => Number(row.id));
  });
}

export async function canAccessProject(projectId: number, viewer: Viewer, db: Db = pool): Promise<boolean> {
  return runWithActorPermissions(viewer.userId, () => canAccessProjectInPermissionContext(projectId, viewer, db));
}

async function canAccessProjectInPermissionContext(projectId: number, viewer: Viewer, db: Db = pool): Promise<boolean> {
  const params: unknown[] = [projectId, viewer.userId];
  const customScope = customPermissionReadSql(viewer, params);
  // Keep the type's can_view / own / team restrictions; grants extend only
  // the default member relationship, just as memberScopeSql does for records.
  const permissionRole = viewer.role === 'admin' ? "'admin'" : "'member'";
  const permission = viewer.role === 'member' || viewer.role === 'admin' ? `AND NOT EXISTS (
    SELECT 1 FROM object_permissions project_permission
    WHERE project_permission.object_type_id = r.object_type_id AND project_permission.role = ${permissionRole}
      AND NOT project_permission.can_view
  )` : '';
  const memberScope = viewer.role === 'member' ? `AND CASE COALESCE(
    (SELECT row_scope FROM object_permissions WHERE object_type_id = r.object_type_id AND role = 'member'), 'all')
    WHEN 'own' THEN (r.author_id = $2 OR EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = r.id AND ra.user_id = $2))
    WHEN 'team' THEN r.team_id IN (SELECT team_id FROM team_members WHERE user_id = $2)
    ELSE (r.author_id = $2 OR r.team_id IN (SELECT team_id FROM team_members WHERE user_id = $2)
      OR EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = r.id AND ra.user_id = $2)
      OR (r.project_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM records parent_project WHERE parent_project.id = r.project_id
          AND (parent_project.author_id = $2
            OR parent_project.team_id IN (SELECT team_id FROM team_members WHERE user_id = $2)
            OR EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = parent_project.id AND ra.user_id = $2))
      ))
      OR ${projectMemberScopeSql('$2')}) END` : '';
  const result = await db.query(
    `SELECT 1 FROM records r JOIN object_types ot ON ot.id = r.object_type_id
     WHERE r.id = $1 AND ot.key = 'project' AND r.deleted_at IS NULL
       AND ${projectRecordScopeSql('$2')}
       ${permission}
       ${memberScope} ${customScope}`, params
  );
  return result.rows.length > 0;
}

export async function assertProjectAccess(projectId: number, viewer: Viewer, db: Db = pool): Promise<void> {
  if (!(await canAccessProject(projectId, viewer, db))) throw error('Проект не найден', 404);
}

/** Used before operations such as merging, which would discard a protected association. */
export async function hasRestrictedProjectScope(recordId: number): Promise<boolean> {
  return (await pool.query(
    `WITH RECURSIVE ${projectContextCte('project_context', 'SELECT $1::bigint')}
     SELECT 1 FROM project_context context JOIN project_access acl ON acl.project_id = context.id
     WHERE acl.mode <> 'all' LIMIT 1`, [recordId]
  )).rows.length > 0;
}

/** A board move may release inherited restrictions only for their immutable creators. */
export async function assertProjectScopeChange(
  db: Db, sourceProjectId: number, destinationProjectId: number | null, actorId: number,
): Promise<void> {
  const lost = (await db.query(
    `WITH RECURSIVE ${projectContextCte('source_context', 'SELECT $1::bigint')},
       ${projectContextCte('destination_context', 'SELECT $2::bigint')}
     SELECT 1 FROM source_context context JOIN project_access acl ON acl.project_id=context.id
     WHERE acl.mode <> 'all' AND acl.owner_id IS DISTINCT FROM $3
       AND NOT EXISTS (SELECT 1 FROM destination_context retained WHERE retained.id=acl.project_id)
     LIMIT 1`, [sourceProjectId, destinationProjectId, actorId]
  )).rows.length > 0;
  if (lost) throw error('Перенести доску из закрытого проекта может только создатель проекта', 403);
}

/** A copy has no placements: retain their full inherited restrictions through its project reference. */
export async function projectForRecordClone(
  recordId: number, refs: { projectId?: number | null; parentId?: number | null },
): Promise<number | null> {
  const missing = (await pool.query<{ projectId: number }>(
    `WITH RECURSIVE ${projectContextCte('clone_source_context', 'SELECT $1::bigint')},
       ${projectContextCte('clone_retained_context', 'SELECT $2::bigint UNION SELECT $3::bigint')}
     SELECT acl.project_id AS "projectId"
     FROM clone_source_context context JOIN project_access acl ON acl.project_id = context.id
     WHERE acl.mode <> 'all'
       AND NOT EXISTS (SELECT 1 FROM clone_retained_context retained WHERE retained.id = acl.project_id)`,
    [recordId, refs.parentId ?? null, refs.projectId ?? null]
  )).rows;
  if (!missing.length) return refs.projectId ?? null;
  if (missing.length > 1) throw error('Задача связана с несколькими закрытыми проектами — её нельзя копировать без сохранения всех прав', 403);
  const projectId = Number(missing[0]!.projectId);
  // Replacing an existing project reference must not lose another independent
  // restriction, even if that existing project is public below a private ancestor.
  const lost = (await pool.query(
    `WITH RECURSIVE ${projectContextCte('clone_source_context', 'SELECT $1::bigint')},
       ${projectContextCte('clone_replacement_context', 'SELECT $2::bigint UNION SELECT $3::bigint')}
     SELECT 1 FROM clone_source_context context JOIN project_access acl ON acl.project_id = context.id
     WHERE acl.mode <> 'all'
       AND NOT EXISTS (SELECT 1 FROM clone_replacement_context replacement WHERE replacement.id = acl.project_id)
     LIMIT 1`, [recordId, refs.parentId ?? null, projectId]
  )).rows.length > 0;
  if (lost) throw error('Задача связана с несколькими закрытыми проектами — её нельзя копировать без сохранения всех прав', 403);
  return projectId;
}

/** A collaborator may edit a closed task, but only its project owner can release its contents. */
export async function assertRecordPrivacyChange(
  db: Db, recordId: number, actorId: number | null,
  patch: { projectId?: number | null; parentId?: number | null },
): Promise<void> {
  if (actorId == null || (patch.projectId === undefined && patch.parentId === undefined)) return;
  const after = {
    recordIdSql: '$1',
    parentIdSql: 'CASE WHEN $3 THEN $4::bigint ELSE context_record.parent_id END',
    projectIdSql: 'CASE WHEN $5 THEN $6::bigint ELSE context_record.project_id END',
  };
  const lost = (await db.query(
    `WITH RECURSIVE ${projectContextCte('old_context', 'SELECT $1::bigint')},
       ${projectContextCte('new_context', 'SELECT $1::bigint', after)}
     SELECT 1 FROM old_context context JOIN project_access acl ON acl.project_id = context.id
     WHERE acl.mode <> 'all' AND acl.owner_id IS DISTINCT FROM $2
       AND NOT EXISTS (SELECT 1 FROM new_context retained WHERE retained.id = acl.project_id)
     LIMIT 1`,
    [recordId, actorId, patch.parentId !== undefined, patch.parentId ?? null, patch.projectId !== undefined, patch.projectId ?? null]
  )).rows.length > 0;
  if (lost) throw error('Перенести задачу из закрытого проекта может только создатель проекта', 403);
}

interface AccessRow {
  authorId: number | null;
  mode: ProjectVisibilityInput['mode'] | null;
  ownerId: number | null;
  hasAcl: boolean;
  userIds: number[];
}

function visibilityInfo(row: AccessRow, viewer?: Viewer): ProjectVisibilityInfo {
  return {
    mode: row.mode ?? 'all',
    userIds: row.mode === 'selected' ? row.userIds : [],
    ownerId: row.hasAcl ? row.ownerId : row.authorId,
    canManage: !!viewer && (row.hasAcl ? row.ownerId === viewer.userId
      : row.authorId === viewer.userId || (row.authorId == null && (viewer.role === 'owner' || viewer.role === 'admin'))),
  };
}

async function accessRow(db: Db, projectId: number): Promise<AccessRow | undefined> {
  const row = (await db.query<AccessRow>(
    `SELECT r.author_id AS "authorId", pa.mode, pa.owner_id AS "ownerId",
            pa.project_id IS NOT NULL AS "hasAcl",
            ARRAY(SELECT pau.user_id FROM project_access_users pau WHERE pau.project_id = r.id ORDER BY pau.user_id) AS "userIds"
       FROM records r JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN project_access pa ON pa.project_id = r.id
      WHERE r.id = $1 AND ot.key = 'project'`, [projectId]
  )).rows[0];
  // pg's int8 scalar parser does not apply to int8[]; API recipient IDs are numbers.
  return row ? { ...row, userIds: row.userIds.map(Number) } : undefined;
}

export async function getProjectVisibility(projectId: number, viewer?: Viewer): Promise<ProjectVisibilityInfo> {
  if (viewer) await assertProjectAccess(projectId, viewer);
  const row = await accessRow(pool, projectId);
  if (!row) throw error('Проект не найден', 404);
  return visibilityInfo(row, viewer);
}

/** Validate in the model as well: MCP and internal callers can skip HTTP schemas. */
export function normalizeProjectVisibility(input: unknown): ProjectVisibilityInput {
  const parsed = projectVisibilitySchema.safeParse(input);
  if (!parsed.success) throw error(parsed.error.issues[0]?.message ?? 'Некорректная видимость проекта', 400);
  return { mode: parsed.data.mode, userIds: parsed.data.mode === 'selected' ? [...new Set(parsed.data.userIds)].sort((a, b) => a - b) : [] };
}

function withoutCreator(input: ProjectVisibilityInput, ownerId: number | null): ProjectVisibilityInput {
  const userIds = input.userIds.filter(id => id !== ownerId);
  if (input.mode === 'selected' && !userIds.length) throw error('Выберите хотя бы одного другого сотрудника', 400);
  return { mode: input.mode, userIds };
}

async function validateRecipients(db: Db, acc: number, input: ProjectVisibilityInput): Promise<void> {
  if (!input.userIds.length) return;
  const users = (await db.query<{ id: number }>(
    `SELECT id FROM users WHERE account_id = $1 AND id = ANY($2::bigint[])
       AND status = 'active' AND kind = 'staff' AND type = 'user'`, [acc, input.userIds]
  )).rows;
  if (users.length !== input.userIds.length) throw error('Выберите действующих сотрудников своего аккаунта', 400);
}

async function writeVisibility(db: Db, projectId: number, acc: number, input: ProjectVisibilityInput): Promise<void> {
  await db.query('UPDATE project_access SET mode = $1 WHERE project_id = $2 AND account_id = $3', [input.mode, projectId, acc]);
  await db.query('DELETE FROM project_access_users WHERE project_id = $1 AND account_id = $2', [projectId, acc]);
  if (input.userIds.length) await db.query(
    `INSERT INTO project_access_users(project_id, user_id, account_id)
     SELECT $1, uid, $2 FROM unnest($3::bigint[]) uid`, [projectId, acc, input.userIds]
  );
}

/** Must run on the record creation transaction, before record.created is emitted. */
export async function createProjectVisibility(
  db: Db, projectId: number, acc: number, actorId: number | null, input?: unknown,
): Promise<void> {
  const visibility = withoutCreator(normalizeProjectVisibility(input ?? { mode: 'all', userIds: [] }), actorId);
  if (actorId == null && visibility.mode !== 'all') throw error('У закрытого проекта должен быть создатель', 400);
  await validateRecipients(db, acc, visibility);
  await db.query(
    `INSERT INTO project_access(project_id, account_id, owner_id, mode) VALUES($1, $2, $3, $4)`,
    [projectId, acc, actorId, visibility.mode]
  );
  // The creator remains implicit through owner_id and is not a removable grant.
  if (visibility.userIds.length) await db.query(
    `INSERT INTO project_access_users(project_id, user_id, account_id)
     SELECT $1, uid, $2 FROM unnest($3::bigint[]) uid`, [projectId, acc, visibility.userIds]
  );
}

/** Lock the project, so concurrent legacy ownership establishment has one winner. */
export async function saveProjectVisibility(
  db: Db, projectId: number, acc: number, actorId: number | null, input: unknown,
): Promise<{ before: ProjectVisibilityInput; after: ProjectVisibilityInput }> {
  if (actorId == null) throw error('Нужен вход в систему', 401);
  const visibility = withoutCreator(normalizeProjectVisibility(input), actorId);
  await db.query('SELECT id FROM records WHERE id = $1 AND account_id = $2 FOR UPDATE', [projectId, acc]);
  const row = await accessRow(db, projectId);
  if (!row) throw error('Видимость можно настроить только у проекта', 400);
  const actor = (await db.query<{ role: Viewer['role']; isStaff: boolean }>(
    'SELECT role, is_staff AS "isStaff" FROM users WHERE id = $1 AND account_id = $2', [actorId, acc]
  )).rows[0];
  if (!actor || !visibilityInfo(row, { userId: actorId, role: actor.role, isStaff: actor.isStaff }).canManage) {
    throw error('Настраивать видимость может только создатель проекта', 403);
  }
  await validateRecipients(db, acc, visibility);
  const before = { mode: row.mode ?? 'all', userIds: row.userIds } as ProjectVisibilityInput;
  if (!row.hasAcl) await db.query(
    `INSERT INTO project_access(project_id, account_id, owner_id, mode) VALUES($1, $2, $3, $4)`,
    [projectId, acc, actorId, visibility.mode]
  );
  await writeVisibility(db, projectId, acc, visibility);
  return { before, after: visibility };
}
