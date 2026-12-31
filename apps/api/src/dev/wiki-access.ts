/*
 * Права на вики Разработки — то, что нужно правилам wiki-rights.ts, из базы
 * (GitLab #134). Здесь одно место, где считается «страница закрыта»: пометка
 * admin_only (0213) на ней самой или на любом предке. Новый путь, читающий
 * dev_wiki_pages или файлы статей (картинки, вложения, поиск), обязан пройти
 * через соответствующую проверку этой модели. У базы техподдержки также
 * проверяется членство в разрешённой команде, включая прямые ссылки на файлы.
 */
import { pool, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { canReadHelpdeskKnowledge, helpdeskTeamAccessSql } from '../helpdesk/knowledge-access.js';
import type { Viewer } from '../records.js';
import { isManagerRole, type Verdict } from '../record-rights.js';
import { canAccessProject, projectMemberScopeSql, projectVisibilitySql } from './project-access.js';
import {
  wikiBranchVerdict, wikiCreateUnderVerdict, wikiDeleteVerdict, wikiEditVerdict, wikiMoveVerdict, wikiReadVerdict, wikiSecretFileVerdict, wikiSecretVerdict,
  WIKI_MOVE_OUT_DENIED, WIKI_PRIVATE_PROJECT_MOVE_DENIED, WIKI_STAFF_ONLY,
  type WikiPageFacts, type WikiSpace,
} from './wiki-rights.js';

function throwUnless(verdict: Verdict): void {
  if (!verdict.ok) throw Object.assign(new Error(verdict.error), { status: verdict.status });
}

/**
 * Рекурсия «закрытые страницы аккаунта»: помеченные и все их потомки. path —
 * страховка от уже испорченного дерева (кольцо), как в wiki.ts.
 */
function closedWikiBody(accParam: string): string {
  return `SELECT cw.id, ARRAY[cw.id] AS path FROM dev_wiki_pages cw
       WHERE cw.account_id = ${accParam} AND cw.admin_only
      UNION ALL
      SELECT cc.id, closed_wiki.path || cc.id FROM dev_wiki_pages cc JOIN closed_wiki ON cc.parent_id = closed_wiki.id
       WHERE cc.account_id = ${accParam} AND NOT cc.id = ANY(closed_wiki.path)`;
}

/** Подзапрос: id закрытых страниц аккаунта. accParam — номер параметра аккаунта, например '$1'. */
export function closedWikiIdsSql(accParam: string): string {
  return `(WITH RECURSIVE closed_wiki AS (${closedWikiBody(accParam)}) SELECT id FROM closed_wiki)`;
}

/**
 * Номер пользователя литералом SQL. Берётся из сессии, а не из запроса, но в
 * текст запроса попадает только проверенное целое.
 */
function userLiteral(viewer: Pick<Viewer, 'userId'>): string {
  const id = Number(viewer.userId);
  if (!Number.isSafeInteger(id) || id <= 0) throw Object.assign(new Error('Требуется вход'), { status: 401 });
  return `${id}::bigint`;
}

/**
 * Доступ по списку (0277). Общие части рекурсии:
 *  - wiki_pass — страницы, куда смотрящий допущен: ветки под строками списка,
 *    выданными ему или его команде (level — любой или только 'edit') — до
 *    вложенной страницы со своим списком, и ветки закрытых списком папок,
 *    которые он сам создал (владелец папки видит и правит всё в ней);
 *  - wiki_denied — ветки закрытых списком страниц, куда он не допущен.
 * path — страховка от кольца в дереве, как в closedWikiBody.
 *
 * Следствие: чтобы видеть вложенную закрытую страницу, нужен допуск ко всему
 * пути до неё. Человек, названный только в списке вложенной страницы, без
 * допуска к закрытой папке выше её не увидит — папка выше закрывает всю ветку.
 */
function passBody(accParam: string, user: string, editOnly: boolean): string {
  // own — допуск от владения закрытой папкой: он идёт вниз без остановок.
  // Допуск по строке списка у вложенной закрытой страницы останавливается:
  // у неё свой список, и доступ к папке выше в него не входит.
  return `SELECT seed.id, ARRAY[seed.id] AS path, seed.own FROM (
        SELECT g.page_id AS id, false AS own FROM dev_wiki_access g
         WHERE g.account_id = ${accParam}${editOnly ? " AND g.level = 'edit'" : ''}
           AND (g.user_id = ${user} OR g.team_id IN (
                 SELECT m.team_id FROM team_members m JOIN teams t ON t.id = m.team_id
                  WHERE m.user_id = ${user} AND t.account_id = ${accParam}))
        UNION
        SELECT o.id, true AS own FROM dev_wiki_pages o
         WHERE o.account_id = ${accParam} AND o.access_mode = 'restricted' AND o.created_by = ${user}
      ) seed
      UNION ALL
      SELECT pc.id, wiki_pass.path || pc.id, wiki_pass.own FROM dev_wiki_pages pc JOIN wiki_pass ON pc.parent_id = wiki_pass.id
       WHERE pc.account_id = ${accParam} AND NOT pc.id = ANY(wiki_pass.path)
         AND (wiki_pass.own OR pc.access_mode <> 'restricted')`;
}

/** Подзапрос: id страниц, закрытых списком доступа для этого смотрящего. */
export function deniedWikiIdsSql(accParam: string, viewer: Pick<Viewer, 'userId'>): string {
  const user = userLiteral(viewer);
  return `(WITH RECURSIVE wiki_pass AS (${passBody(accParam, user, false)}),
      wiki_denied AS (
        SELECT dr.id, ARRAY[dr.id] AS path FROM dev_wiki_pages dr
         WHERE dr.account_id = ${accParam} AND dr.access_mode = 'restricted'
           AND dr.id NOT IN (SELECT id FROM wiki_pass)
        UNION ALL
        SELECT dc.id, wiki_denied.path || dc.id FROM dev_wiki_pages dc JOIN wiki_denied ON dc.parent_id = wiki_denied.id
         WHERE dc.account_id = ${accParam} AND NOT dc.id = ANY(wiki_denied.path)
      ) SELECT id FROM wiki_denied)`;
}

/** Подзапрос: id страниц, которые смотрящий правит по списку (или как владелец закрытой папки). */
export function editGrantWikiIdsSql(accParam: string, viewer: Pick<Viewer, 'userId'>): string {
  return `(WITH RECURSIVE wiki_pass AS (${passBody(accParam, userLiteral(viewer), true)}) SELECT id FROM wiki_pass)`;
}

/** Подзапрос: id страниц внутри веток, закрытых списком (сама закрытая страница и всё под ней). */
export function listedWikiIdsSql(accParam: string): string {
  return `(WITH RECURSIVE wiki_listed AS (
        SELECT lr.id, ARRAY[lr.id] AS path FROM dev_wiki_pages lr
         WHERE lr.account_id = ${accParam} AND lr.access_mode = 'restricted'
        UNION ALL
        SELECT lc.id, wiki_listed.path || lc.id FROM dev_wiki_pages lc JOIN wiki_listed ON lc.parent_id = wiki_listed.id
         WHERE lc.account_id = ${accParam} AND NOT lc.id = ANY(wiki_listed.path)
      ) SELECT id FROM wiki_listed)`;
}

/**
 * Подзапрос: id страниц, принадлежащих проекту (напрямую или через папку-предка),
 * к которому у смотрящего нет доступа по правилам project-access.ts (GitLab #309).
 *
 * Действует на ВСЕ роли, включая owner/admin, для приватных проектов других
 * создателей (`projectVisibilitySql`), а также учитывает права объекта `project`
 * и `memberScope` для участников.
 */
export function deniedProjectWikiIdsSql(accParam: string, viewer: Pick<Viewer, 'role' | 'userId'>): string {
  const user = userLiteral(viewer);
  const permissionRole = viewer.role === 'admin' ? "'admin'" : "'member'";
  const rolePermissionCheck = viewer.role === 'member' || viewer.role === 'admin'
    ? `AND NOT EXISTS (
         SELECT 1 FROM object_permissions pp
          WHERE pp.object_type_id = pr.object_type_id
            AND pp.role = ${permissionRole}
            AND NOT pp.can_view
       )`
    : '';
  const memberScopeCheck = viewer.role === 'member'
    ? `AND CASE COALESCE(
         (SELECT row_scope FROM object_permissions WHERE object_type_id = pr.object_type_id AND role = 'member'), 'all')
         WHEN 'own' THEN (pr.author_id = ${user} OR EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = pr.id AND ra.user_id = ${user}))
         WHEN 'team' THEN pr.team_id IN (SELECT team_id FROM team_members WHERE user_id = ${user})
         ELSE (pr.author_id = ${user}
           OR pr.team_id IN (SELECT team_id FROM team_members WHERE user_id = ${user})
           OR EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = pr.id AND ra.user_id = ${user})
           OR (pr.project_id IS NOT NULL AND EXISTS (
             SELECT 1 FROM records parent_project WHERE parent_project.id = pr.project_id
               AND (parent_project.author_id = ${user}
                 OR parent_project.team_id IN (SELECT team_id FROM team_members WHERE user_id = ${user})
                 OR EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = parent_project.id AND ra.user_id = ${user}))
           ))
           OR ${projectMemberScopeSql(user, 'pr')})
       END`
    : '';
  return `(WITH RECURSIVE wiki_project_denied AS (
        SELECT wp_proj.id, ARRAY[wp_proj.id] AS path
          FROM dev_wiki_pages wp_proj
         WHERE wp_proj.account_id = ${accParam}
           AND wp_proj.project_id IS NOT NULL
           AND (
             NOT ${projectVisibilitySql('wp_proj.project_id', user)}
             OR NOT EXISTS (
               SELECT 1 FROM records pr
               JOIN object_types pot ON pot.id = pr.object_type_id
                WHERE pr.id = wp_proj.project_id
                  AND pr.account_id = ${accParam}
                  AND pot.key = 'project'
                  AND pr.deleted_at IS NULL
                  ${rolePermissionCheck}
                  ${memberScopeCheck}
             )
           )
        UNION ALL
        SELECT wpc.id, wiki_project_denied.path || wpc.id
          FROM dev_wiki_pages wpc
          JOIN wiki_project_denied ON wpc.parent_id = wiki_project_denied.id
         WHERE wpc.account_id = ${accParam}
           AND NOT wpc.id = ANY(wiki_project_denied.path)
      ) SELECT id FROM wiki_project_denied)`;
}

/**
 * Условие «страница видна смотрящему» для WHERE: пересечение видимости
 * проекта (`project-access.ts`, GitLab #309) и прав самой страницы/ветки
 * (`admin_only` + список доступа 0277). Администратор видит все открытые
 * и корпоративные ветки, но НЕ страницы чужих приватных проектов.
 * column — выражение с id страницы.
 */
export function wikiVisibleSql(column: string, accParam: string, viewer: Pick<Viewer, 'role' | 'userId'>): string {
  const projectGuard = `${column} NOT IN ${deniedProjectWikiIdsSql(accParam, viewer)}`;
  if (isManagerRole(viewer.role)) return projectGuard;
  return `(${column} NOT IN ${closedWikiIdsSql(accParam)} AND ${column} NOT IN ${deniedWikiIdsSql(accParam, viewer)} AND ${projectGuard})`;
}

/** Файлы ищутся по SHA внутри аккаунта. Показываем только файл хотя бы одной видимой статьи. */
export function wikiFileAccess(viewer: Viewer, acc: number, key: string): { sql: string; params: unknown[] } {
  if (isManagerRole(viewer.role)) return { sql: wikiVisibleSql('page_id', '$1', viewer), params: [acc, key] };
  return {
    sql: `${wikiVisibleSql('page_id', '$1', viewer)} AND EXISTS (
      SELECT 1 FROM dev_wiki_pages wp WHERE wp.account_id = $1 AND wp.id = page_id
        AND (wp.space = 'wiki' OR ${helpdeskTeamAccessSql('$1', '$3')})
    )`,
    params: [acc, key, viewer.userId],
  };
}

export type ScopedWikiFacts = WikiPageFacts & {
  id?: number;
  space: WikiSpace;
  parentId?: number | null;
  projectId?: number | null;
  ancestorProjectIds?: number[];
  /** IDs всех закрытых списком узлов на пути от страницы до корня (включая её саму). */
  restrictedBranchIds?: number[];
};

export interface RestrictedProjectScope {
  projectId: number;
  ownerId: number | null;
  mode: 'private' | 'selected';
}

const PROJECT_CONTEXT_EDGES_SQL = `
  CROSS JOIN LATERAL (
    SELECT context_record.parent_id AS id
    UNION SELECT context_record.project_id
    UNION SELECT context_board.project_id FROM record_locations context_location
      JOIN boards context_board ON context_board.id = context_location.board_id
      WHERE context_location.record_id = context_record.id
  ) linked
  WHERE linked.id IS NOT NULL`;

/**
 * Все закрытые проекты (project_access.mode <> 'all'), действующие на указанные
 * projectIds напрямую или транзитивно через родительский проект/доску (#763).
 */
export async function restrictedProjectsForIds(
  db: Db,
  projectIds: readonly number[],
): Promise<RestrictedProjectScope[]> {
  const seeds = [...new Set(projectIds.filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (!seeds.length) return [];
  const { rows } = await db.query<{
    projectId: number | string;
    ownerId: number | string | null;
    mode: 'private' | 'selected';
  }>(
    `WITH RECURSIVE project_context(id) AS (
       SELECT unnest($1::bigint[])
       UNION
       SELECT linked.id FROM project_context context
       JOIN records context_record ON context_record.id = context.id
       ${PROJECT_CONTEXT_EDGES_SQL}
     )
     SELECT DISTINCT acl.project_id AS "projectId",
            acl.owner_id AS "ownerId",
            acl.mode
       FROM project_context context
       JOIN project_access acl ON acl.project_id = context.id
      WHERE acl.mode <> 'all'
      ORDER BY acl.project_id`,
    [seeds],
  );
  return rows.map((r) => ({
    projectId: Number(r.projectId),
    ownerId: r.ownerId == null ? null : Number(r.ownerId),
    mode: r.mode,
  }));
}

/**
 * Подмножество переданных projectIds, у которых в собственной или наследуемой
 * проектной цепочке есть хотя бы один закрытый проект (mode <> 'all').
 */
export async function restrictedProjectSeedIds(
  db: Db,
  projectIds: readonly number[],
): Promise<Set<number>> {
  const seeds = [...new Set(projectIds.filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (!seeds.length) return new Set();
  const { rows } = await db.query<{ id: number | string }>(
    `WITH RECURSIVE project_context(seed, id) AS (
       SELECT s, s FROM unnest($1::bigint[]) s
       UNION
       SELECT context.seed, linked.id FROM project_context context
       JOIN records context_record ON context_record.id = context.id
       ${PROJECT_CONTEXT_EDGES_SQL}
     )
     SELECT DISTINCT context.seed AS id
       FROM project_context context
       JOIN project_access acl ON acl.project_id = context.id
      WHERE acl.mode <> 'all'`,
    [seeds],
  );
  return new Set(rows.map((r) => Number(r.id)));
}

/** Какие закрытые проекты из sourceProjectIds теряются в destinationProjectIds. */
export async function lostRestrictedProjects(
  db: Db,
  sourceProjectIds: readonly number[],
  destinationProjectIds: readonly number[],
): Promise<RestrictedProjectScope[]> {
  const sourceScopes = await restrictedProjectsForIds(db, sourceProjectIds);
  if (!sourceScopes.length) return [];
  const destScopes = await restrictedProjectsForIds(db, destinationProjectIds);
  const retained = new Set(destScopes.map((s) => s.projectId));
  return sourceScopes.filter((s) => !retained.has(s.projectId));
}

function dedupePositiveIds(values: unknown): number[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const raw of values) {
    const n = Number(raw);
    if (Number.isSafeInteger(n) && n > 0 && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

/** Автор, владелец, проект и закрыта ли страница (сама или через предка); null — страницы нет. */
export async function wikiPageFacts(id: number, acc: number, db: Db = pool): Promise<ScopedWikiFacts | null> {
  const row = (await db.query(
    `WITH RECURSIVE up AS (
       SELECT id, parent_id, admin_only, project_id, access_mode, ARRAY[id] AS path
         FROM dev_wiki_pages WHERE id = $1 AND account_id = $2
       UNION ALL
       SELECT p.id, p.parent_id, p.admin_only, p.project_id, p.access_mode, up.path || p.id
         FROM dev_wiki_pages p JOIN up ON p.id = up.parent_id
        WHERE p.account_id = $2 AND NOT p.id = ANY(up.path)
     )
     SELECT p.created_by AS "createdBy", p.owner_id AS "ownerId", p.space,
            p.parent_id AS "parentId",
            p.project_id AS "projectId",
            (p.access_mode = 'restricted') AS "ownRestricted",
            EXISTS (SELECT 1 FROM up WHERE admin_only) AS restricted,
            ARRAY(
              SELECT u.project_id FROM up u
               WHERE u.project_id IS NOT NULL
               ORDER BY array_length(u.path, 1)
            ) AS "ancestorProjectIds",
            ARRAY(
              SELECT u.id FROM up u
               WHERE u.access_mode = 'restricted' AND u.id <> $1
               ORDER BY array_length(u.path, 1)
            ) AS "restrictedAncestorIds",
            ARRAY(
              SELECT u.id FROM up u
               WHERE u.access_mode = 'restricted'
               ORDER BY array_length(u.path, 1)
            ) AS "restrictedBranchIds"
       FROM dev_wiki_pages p WHERE p.id = $1 AND p.account_id = $2`,
    [id, acc]
  )).rows[0] as (ScopedWikiFacts & {
    ancestorProjectIds?: unknown[];
    restrictedAncestorIds?: unknown[];
    restrictedBranchIds?: unknown[];
  }) | undefined;
  if (!row) return null;
  const projectId = row.projectId == null ? null : Number(row.projectId);
  const parentId = row.parentId == null ? null : Number(row.parentId);
  const ancestorProjectIds = dedupePositiveIds(row.ancestorProjectIds);
  const resolvedProjectIds = ancestorProjectIds.length ? ancestorProjectIds : (projectId != null ? [projectId] : []);
  const restrictedAncestorIds = dedupePositiveIds(row.restrictedAncestorIds);
  const restrictedBranchIds = dedupePositiveIds(row.restrictedBranchIds);
  return {
    id,
    createdBy: row.createdBy == null ? null : Number(row.createdBy),
    ...(row.ownerId !== undefined ? { ownerId: row.ownerId == null ? null : Number(row.ownerId) } : {}),
    space: row.space,
    parentId,
    restricted: row.restricted === true,
    ownRestricted: row.ownRestricted === true,
    projectId,
    ancestorProjectIds: resolvedProjectIds,
    restrictedAncestorIds,
    restrictedBranchIds,
  };
}

export async function wikiFactsForViewer(id: number, acc: number, viewer: Viewer, db: Db = pool): Promise<ScopedWikiFacts | null> {
  const facts = await wikiPageFacts(id, acc, db);
  if (!facts) return null;
  // Строгое пересечение с project-access.ts (#309): скрытый проект закрывает
  // страницу по прямому GET, в поиске, обратных ссылках и операциях правки.
  const projectIds = facts.ancestorProjectIds?.length
    ? facts.ancestorProjectIds
    : (facts.projectId != null ? [facts.projectId] : []);
  for (const projectId of projectIds) {
    if (!(await canAccessProject(projectId, viewer, db))) return null;
  }
  if (facts.space === 'helpdesk') return (await canReadHelpdeskKnowledge(viewer, acc, db)) ? facts : null;
  // Список доступа (0277) считается от смотрящего. Администратору он не нужен:
  // он видит и правит всё — лишние обходы дерева ему не делаем.
  const manager = isManagerRole(viewer.role);
  const row = (await db.query(
    `SELECT ($1::bigint IN ${listedWikiIdsSql('$2')}) AS listed,
            ${manager ? 'false' : `($1::bigint IN ${deniedWikiIdsSql('$2', viewer)})`} AS denied,
            ${manager ? 'false' : `($1::bigint IN ${editGrantWikiIdsSql('$2', viewer)})`} AS "editGrant"`,
    [id, acc]
  )).rows[0] as { listed: boolean; denied: boolean; editGrant: boolean };
  return { ...facts, listed: row.listed === true, denied: row.denied === true, editGrant: row.editGrant === true };
}

/** Вики — только сотрудникам (клиентской учётке — 403 до запроса в базу). */
export function assertWikiStaff(viewer: Viewer): void {
  if (!viewer.isStaff) throw Object.assign(new Error(WIKI_STAFF_ONLY), { status: 403 });
}

/** Страница видна смотрящему; иначе 404. Возвращает факты для следующих проверок. */
export async function assertWikiReadable(id: number, viewer: Viewer, db: Db = pool): Promise<ScopedWikiFacts> {
  assertWikiStaff(viewer);
  const facts = await wikiFactsForViewer(id, await accountId(), viewer, db);
  throwUnless(wikiReadVerdict(viewer, facts));
  return facts!;
}

/** Смотрящий вправе править, переносить и удалять страницу (автор или администратор). */
export async function assertWikiEditable(id: number, viewer: Viewer, db: Db = pool): Promise<ScopedWikiFacts> {
  assertWikiStaff(viewer);
  const facts = await wikiFactsForViewer(id, await accountId(), viewer, db);
  throwUnless(wikiEditVerdict(viewer, facts));
  return facts!;
}

/** Удалить страницу: автор и администратор; «правка» по списку удаления не даёт. */
export async function assertWikiDeletable(id: number, viewer: Viewer, db: Db = pool): Promise<ScopedWikiFacts> {
  assertWikiStaff(viewer);
  const facts = await wikiFactsForViewer(id, await accountId(), viewer, db);
  throwUnless(wikiDeleteVerdict(viewer, facts));
  return facts!;
}

/** Ветка целиком (архив): администратор — любую, автор — только если она вся его. */
export async function assertWikiBranchEditable(id: number, viewer: Viewer, db: Db = pool): Promise<void> {
  assertWikiStaff(viewer);
  const acc = await accountId();
  const head = await wikiFactsForViewer(id, acc, viewer, db);
  if (!head) throwUnless(wikiEditVerdict(viewer, null));
  const rest = (await db.query(
    `WITH RECURSIVE sub AS (
       SELECT id, ARRAY[id] AS path FROM dev_wiki_pages WHERE parent_id = $1 AND account_id = $2
       UNION ALL
       SELECT p.id, sub.path || p.id FROM dev_wiki_pages p JOIN sub ON p.parent_id = sub.id
        WHERE p.account_id = $2 AND NOT p.id = ANY(sub.path)
     )
     SELECT p.created_by AS "createdBy", p.owner_id AS "ownerId",
            (p.id IN ${closedWikiIdsSql('$2')}) AS restricted,
            ${isManagerRole(viewer.role) ? 'false' : `(p.id IN ${deniedWikiIdsSql('$2', viewer)})`} AS denied,
            (p.id IN ${deniedProjectWikiIdsSql('$2', viewer)}) AS "projectDenied",
            ${isManagerRole(viewer.role) ? 'false' : `(p.id IN ${editGrantWikiIdsSql('$2', viewer)})`} AS "editGrant"
       FROM dev_wiki_pages p JOIN sub ON sub.id = p.id`,
    [id, acc]
  )).rows as Array<{ createdBy: number | null; ownerId: number | null; restricted: boolean; denied: boolean; projectDenied: boolean; editGrant: boolean }>;
  // Закрытый потомок (своя пометка, свой список или скрытый проект у подстраницы)
  // не виден — и ветку с ним целиком архивировать нельзя.
  if (rest.some((r) => r.projectDenied === true)) {
    throw Object.assign(new Error('В ветке есть страницы закрытого проекта — архивировать её целиком нельзя'), { status: 403 });
  }
  const hiddenInside = !isManagerRole(viewer.role) && rest.some((r) => r.restricted === true || r.denied === true);
  throwUnless(wikiBranchVerdict(viewer, [
    head!,
    ...rest.map((r) => ({
      createdBy: hiddenInside ? null : (r.createdBy == null ? null : Number(r.createdBy)),
      ownerId: hiddenInside ? null : (r.ownerId == null ? null : Number(r.ownerId)),
      restricted: false, editGrant: !hiddenInside && r.editGrant === true,
    })),
  ]));
}

/** Название и блоки страницы ровно в том виде, в каком их запишут. */
export interface WikiPageText {
  title: string;
  blocksJson: string;
}

/**
 * В названии или тексте страницы появилось новое место, похожее на пароль или
 * ключ, — сотруднику 400 (0254).
 *
 * Распознаёт база — той же wiki_page_secret_marks, что и триггер: второй
 * распознаватель здесь разошёлся бы с ним, и API пропускало бы то, что база
 * потом закроет. «Новое» — его не было в прежнем наборе: страницу, которую
 * администратор осознанно открыл, автор правит как обычно, а дописать к ней
 * ещё пароль или заменить прежний не может. pageId null — страница новая;
 * у существующей вызывающий держит замок строки (FOR UPDATE), иначе встречная
 * правка проскочит между проверкой и записью.
 */
export async function assertNoFreshWikiSecret(
  db: Db, viewer: Viewer, next: WikiPageText, pageId: number | null, acc: number
): Promise<void> {
  if (isManagerRole(viewer.role)) return;
  const row = (await db.query(
    `SELECT NOT (wiki_page_secret_marks($1, $2::jsonb) <@ COALESCE(
              (SELECT wiki_page_secret_marks(title, blocks) FROM dev_wiki_pages WHERE id = $3 AND account_id = $4),
              '{}'::text[])) AS fresh`,
    [next.title, next.blocksJson, pageId, acc]
  )).rows[0] as { fresh: boolean };
  throwUnless(wikiSecretVerdict(viewer, row.fresh === true));
}

/**
 * Файл ключей во вложении статьи (имя .env, .pem, id_rsa… — wiki_secret_file_name,
 * 0254): сотруднику 400, администратору — true, и вызывающий закрывает статью.
 */
export async function wikiSecretFileGate(viewer: Viewer, filename: string, db: Db = pool): Promise<boolean> {
  const secret = (await db.query('SELECT wiki_secret_file_name($1) AS secret', [filename]))
    .rows[0] as { secret: boolean };
  throwUnless(wikiSecretFileVerdict(viewer, secret.secret === true));
  return secret.secret === true;
}

/**
 * Перенос ветки за пределы закрытых предков или в новую закрытую папку (#779):
 * не-администратор не может утащить чужую или скрытую подстраницу внутри своей
 * папки, чтобы раскрыть её в другом месте или скрыть от других.
 */
async function assertWikiBranchMoveable(
  db: Db, acc: number, movingId: number, viewer: Viewer,
): Promise<void> {
  if (isManagerRole(viewer.role)) return;
  const row = (await db.query<{ blocked: boolean }>(
    `WITH RECURSIVE sub AS (
       SELECT id, ARRAY[id] AS path FROM dev_wiki_pages WHERE parent_id = $1 AND account_id = $2
       UNION ALL
       SELECT p.id, sub.path || p.id FROM dev_wiki_pages p JOIN sub ON p.parent_id = sub.id
        WHERE p.account_id = $2 AND NOT p.id = ANY(sub.path)
     )
     SELECT EXISTS (
       SELECT 1 FROM dev_wiki_pages p JOIN sub ON sub.id = p.id
        WHERE p.created_by IS DISTINCT FROM $3::bigint
           OR p.id IN ${closedWikiIdsSql('$2')}
           OR p.id IN ${deniedWikiIdsSql('$2', viewer)}
           OR p.id IN ${deniedProjectWikiIdsSql('$2', viewer)}
     ) AS blocked`,
    [movingId, acc, viewer.userId],
  )).rows[0];
  if (row?.blocked) {
    throw Object.assign(new Error(WIKI_MOVE_OUT_DENIED), { status: 403 });
  }
}

/** Перенос страницы, унаследовавшей закрытый проект от предка, не должен его терять. */
async function assertWikiProjectMoveScope(
  db: Db,
  moving: ScopedWikiFacts,
  targetAncestorProjectIds: readonly number[],
  actorId: number,
): Promise<void> {
  const sourceProjectIds = moving.ancestorProjectIds ?? (moving.projectId != null ? [moving.projectId] : []);
  if (!sourceProjectIds.length) return;
  const retainedProjectIds = [
    ...(moving.projectId != null ? [moving.projectId] : []),
    ...targetAncestorProjectIds,
  ];
  const lost = await lostRestrictedProjects(db, sourceProjectIds, retainedProjectIds);
  if (lost.some((s) => s.ownerId !== actorId)) {
    throw Object.assign(new Error(WIKI_PRIVATE_PROJECT_MOVE_DENIED), { status: 403 });
  }
}

function sameRestrictedBranch(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/**
 * Родитель новой или переносимой страницы: должен существовать и быть виден.
 * Невидимый родитель — тот же отказ, что несуществующий: «закрытая папка
 * есть» — тоже сведение.
 */
export async function assertWikiParentVisible(
  parentId: number | null | undefined, viewer: Viewer, db: Db = pool, moving?: ScopedWikiFacts,
): Promise<WikiSpace | null> {
  const acc = await accountId();
  if (parentId == null) {
    // Перенос в корень: из закрытой списком ветки — только автору страницы и администратору.
    if (moving) {
      const sameParent = moving.parentId !== undefined && moving.parentId === null;
      throwUnless(wikiMoveVerdict(viewer, moving, {
        listed: false,
        restrictedBranchIds: [],
        sameParent,
      }));
      if (!sameParent && moving.id != null && !sameRestrictedBranch(moving.restrictedAncestorIds ?? [], [])) {
        await assertWikiBranchMoveable(db, acc, moving.id, viewer);
      }
      await assertWikiProjectMoveScope(db, moving, [], viewer.userId);
    }
    return null;
  }
  const facts = await wikiFactsForViewer(parentId, acc, viewer, db);
  if (!wikiReadVerdict(viewer, facts).ok) {
    throw Object.assign(new Error('Родитель не найден — обновите список'), { status: 400 });
  }
  // В ветку, закрытую списком, страницы добавляет тот, кто вправе её править:
  // «просмотр» по списку не даёт писать в чужую закрытую папку (0277).
  throwUnless(wikiCreateUnderVerdict(viewer, facts!));
  if (moving) {
    const sameParent = moving.parentId !== undefined && moving.parentId === parentId;
    const targetBranchIds = facts!.restrictedBranchIds ?? [];
    throwUnless(wikiMoveVerdict(viewer, moving, {
      listed: facts!.listed === true,
      restrictedBranchIds: targetBranchIds,
      sameParent,
    }));
    if (!sameParent && moving.id != null && !sameRestrictedBranch(moving.restrictedAncestorIds ?? [], targetBranchIds)) {
      await assertWikiBranchMoveable(db, acc, moving.id, viewer);
    }
    await assertWikiProjectMoveScope(db, moving, facts!.ancestorProjectIds ?? [], viewer.userId);
  }
  return facts!.space;
}
