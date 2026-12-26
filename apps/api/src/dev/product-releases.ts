// Релизы продукта: состав, доли готовности и релиз задачи (GitLab #386).
//
// Релиз — доска вех продукта со строкой dev_releases. В него входят (каждая задача
// один раз): задачи, добавленные связью dev_release_tasks, подзадачи вех доски и
// карточки доски, которые сами не вехи.
//
// Все числа посчитаны правами того, кто спрашивает, и верны только для него: класть
// их в общий кеш, снимок, выгрузку или уведомление другому человеку нельзя. Релиз
// видит тот, кто видит продукт; закрытого для него проекта нет ни строкой, ни в итоге.
import { normalizeTaskComponent, normalizeTaskSeverity } from '@avateam/shared';
import { pool, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { visibleDataSql } from '../permissions.js';
import { TASK_PROJECT_SQL } from '../project-progress.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { escapeLike } from '../sql-like.js';
import { displayNameSql } from '../user-name.js';
import { MILESTONE_CARD_SQL, QA_AWAITING_PREDICATE_SQL, RELEASE_OPEN_SQL } from './backlog-sql.js';
import { labelsOf } from './intake-authors.js';
import { productsOfProjects, projectsOfProduct } from './products.js';
import { readScopeForRecords } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { RELEASE_FEED_KIND, RELEASE_FEED_TEXT } from './release-feed-kind.js';
import { visibleProjectTitles } from './visible-projects.js';

export interface ReleaseHead {
  id: number;
  boardId: number;
  name: string;
  version: string | null;
  /** Срок релиза — дата окончания доски, ГГГГ-ММ-ДД. */
  endsOn: string | null;
  closedAt: string | null;
  productId: number;
  productName: string;
}

export interface ReleaseShare {
  /** null — задачи, проект которых человеку не виден или не указан. */
  projectId: number | null;
  projectName: string | null;
  total: number;
  closed: number;
  percent: number;
}

export interface ProductRelease extends ReleaseHead {
  total: number;
  closed: number;
  percent: number;
  /** Сколько открытых видимых задач релиза сейчас ждут проверки QA (GitLab #429). */
  unverifiedCount?: number;
  projects: ReleaseShare[];
}

/** Релиз в строке и карточке задачи. */
export interface TaskRelease extends ReleaseHead {
  /** Задача в релизе через веху или карточку его доски, а не отдельной связью. */
  viaBoard: boolean;
}

export type ReleaseFilter = { boardIds: readonly number[] } | { releaseIds: readonly number[] } | { productIds: readonly number[] } | 'all';

/** Релизы — внутреннее планирование команды: внешнему участнику их не показываем нигде. */
const seesReleases = (viewer: Viewer): boolean => viewer.isStaff !== false;

/** Доля закрытых: вниз до целого, как у вехи. Отменённая задача считается закрытой. */
export function releasePercent(closed: number, total: number): number {
  return total > 0 ? Math.floor((100 * closed) / total) : 0;
}

/** Видимые человеку релизы без чисел. Архивных нет; закрытые — есть. */
export async function releaseHeads(viewer: Viewer, filter: ReleaseFilter, opts: { openOnly?: boolean } = {}): Promise<ReleaseHead[]> {
  if (!seesReleases(viewer)) return [];
  const params: unknown[] = [await accountId()];
  let where = '';
  if (filter !== 'all') {
    const [column, ids] = 'boardIds' in filter ? ['rel.board_id', filter.boardIds]
      : 'releaseIds' in filter ? ['rel.id', filter.releaseIds] : ['b.project_id', filter.productIds];
    if (!ids.length) return [];
    where = `AND ${column} = ANY($${params.push([...ids])}::bigint[])`;
  }
  const { rows } = await pool.query<{
    id: string; boardId: string; name: string; version: string | null; endsOn: string | null; closedAt: Date | null; productId: string;
  }>(
    `SELECT rel.id, b.id AS "boardId", b.name, rel.version, to_char(b.ends_on, 'YYYY-MM-DD') AS "endsOn",
            b.closed_at AS "closedAt", b.project_id AS "productId"
       FROM dev_releases rel JOIN boards b ON b.id = rel.board_id
      WHERE rel.account_id = $1 AND b.archived_at IS NULL AND b.project_id IS NOT NULL
        ${opts.openOnly ? `AND ${RELEASE_OPEN_SQL}` : ''} ${where}
      ORDER BY (b.closed_at IS NULL) DESC, b.ends_on NULLS LAST, b.id`, params);
  const titles = await visibleProjectTitles(viewer, rows.map((r) => Number(r.productId)));
  return rows.flatMap((r) => {
    const productId = Number(r.productId);
    const productName = titles.get(productId);
    return productName === undefined ? [] : [{
      id: Number(r.id), boardId: Number(r.boardId), name: r.name, version: r.version, endsOn: r.endsOn,
      closedAt: r.closedAt ? new Date(r.closedAt).toISOString() : null, productId, productName,
    }];
  });
}

/**
 * Всё, что относится к релизам $2, без проверки прав: связи, карточки доски, подзадачи вех.
 * Задача может оказаться сразу у двух незакрытых релизов (её карточка стоит на другой
 * доске вех); в каком из них она считается, решает openMembershipOf.
 *
 * Здесь и ниже запись ищется по номеру внутри LATERAL … OFFSET 0: так база идёт от известных
 * номеров и не выбирает другой порядок, когда статистика таблиц врёт. С обычным JOIN ошибка
 * в оценке «подойдёт одна запись» давала секунды на 1200 задачах (GitLab #392).
 */
const COMPOSITION_SQL = `
  SELECT want.id AS release_id, part.record_id
    FROM unnest($2::bigint[]) AS want(id)
    CROSS JOIN LATERAL (
      SELECT t.record_id FROM dev_release_tasks t
       WHERE t.account_id = $1 AND t.release_id = want.id AND t.removed_at IS NULL
      UNION
      SELECT r.id
        FROM dev_releases rel JOIN boards b ON b.id = rel.board_id
        JOIN record_locations l ON l.board_id = b.id AND l.account_id = $1
        CROSS JOIN LATERAL (SELECT * FROM records WHERE id = l.record_id AND deleted_at IS NULL OFFSET 0) r
       WHERE rel.account_id = $1 AND rel.id = want.id AND NOT ${MILESTONE_CARD_SQL}
      UNION
      SELECT sub.id
        FROM dev_releases rel JOIN boards b ON b.id = rel.board_id
        JOIN record_locations l ON l.board_id = b.id AND l.account_id = $1
        CROSS JOIN LATERAL (SELECT * FROM records WHERE id = l.record_id AND deleted_at IS NULL OFFSET 0) r
        CROSS JOIN LATERAL (SELECT id FROM records WHERE parent_id = r.id AND account_id = $1 OFFSET 0) sub
       WHERE rel.account_id = $1 AND rel.id = want.id AND ${MILESTONE_CARD_SQL}
    ) part`;

/** Состав релизов, где задача стоит только в одном незакрытом. У закрытого состав не меняется. */
export async function compositionOf(
  heads: ReadonlyArray<Pick<ReleaseHead, 'id' | 'closedAt'>>, acc: number, db: Db = pool,
): Promise<Array<{ releaseId: number; recordId: number }>> {
  const { rows } = await db.query<{ release_id: string; record_id: string }>(COMPOSITION_SQL, [acc, heads.map((h) => h.id)]);
  const pairs = rows.map((r) => ({ releaseId: Number(r.release_id), recordId: Number(r.record_id) }));
  const open = new Set(heads.filter((h) => h.closedAt === null).map((h) => h.id));
  const chosen = openMembershipOf(await membershipsOf([...new Set(pairs.filter((p) => open.has(p.releaseId)).map((p) => p.recordId))], db));
  return pairs.filter((p) => !open.has(p.releaseId) || chosen.get(p.recordId)?.releaseId === p.releaseId);
}

/** Видимые релизы с долями по проектам. Число запросов не зависит ни от числа задач, ни от числа проектов. */
export async function readReleases(viewer: Viewer, filter: ReleaseFilter, opts: { openOnly?: boolean } = {}): Promise<ProductRelease[]> {
  return runWithActorPermissions(viewer.userId, async () => {
    const heads = await releaseHeads(viewer, filter, opts);
    if (!heads.length) return [];
    const acc = await accountId();
    const pairs = await compositionOf(heads, acc);
    const recordIds = pairs.map((p) => p.recordId);
    const params: unknown[] = [acc, pairs.map((p) => p.releaseId), recordIds];
    const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, recordIds));
    const { rows } = await pool.query<{ releaseId: string; projectId: string | null; total: number; closed: number; unverified: number }>(
      `SELECT pair.release_id AS "releaseId", ${TASK_PROJECT_SQL} AS "projectId",
              count(*)::int AS total,
              (count(*) FILTER (WHERE NOT ${RECORD_OPEN_SQL}))::int AS closed,
              (count(*) FILTER (WHERE ${RECORD_OPEN_SQL} AND ${QA_AWAITING_PREDICATE_SQL}))::int AS unverified
         FROM unnest($2::bigint[], $3::bigint[]) AS pair(release_id, record_id)
        CROSS JOIN LATERAL (SELECT * FROM records WHERE id = pair.record_id AND account_id = $1 AND deleted_at IS NULL OFFSET 0) r
         JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE ${NOT_DUPLICATE_SQL} ${scope}
        GROUP BY 1, 2`, params);
    const titles = await visibleProjectTitles(viewer, rows.map((r) => (r.projectId == null ? null : Number(r.projectId))));
    return heads.map((head) => {
      const shares = new Map<number | null, ReleaseShare>();
      let unverifiedCount = 0;
      for (const row of rows) {
        if (Number(row.releaseId) !== head.id) continue;
        unverifiedCount += Number(row.unverified);
        const id = row.projectId != null && titles.has(Number(row.projectId)) ? Number(row.projectId) : null;
        const share = shares.get(id) ?? { projectId: id, projectName: id === null ? null : titles.get(id)!, total: 0, closed: 0, percent: 0 };
        share.total += Number(row.total);
        share.closed += Number(row.closed);
        share.percent = releasePercent(share.closed, share.total);
        shares.set(id, share);
      }
      const projects = [...shares.values()].sort((a, b) =>
        Number(b.projectId === head.productId) - Number(a.projectId === head.productId)
        || Number(a.projectId === null) - Number(b.projectId === null)
        || (a.projectName ?? '').localeCompare(b.projectName ?? '', 'ru'));
      const total = projects.reduce((n, p) => n + p.total, 0);
      const closed = projects.reduce((n, p) => n + p.closed, 0);
      return { ...head, total, closed, percent: releasePercent(closed, total), unverifiedCount, projects };
    });
  });
}

export interface Membership { recordId: number; releaseId: number; productId: number | null; open: boolean; viaBoard: boolean }

/**
 * Все релизы задач, без проверки прав. Порядок и есть правило выбора: сначала незакрытые,
 * среди них — отдельная связь, своя карточка на доске, подзадача вехи, сама веха;
 * при равенстве — релиз, который завели позже.
 *
 * Связи собираются один раз, до соединения с релизами (found AS MATERIALIZED). Когда база ошибалась
 * в числе задач, она искала связи всех задач заново для каждого релиза: 25 релизов × 1000 задач — 3,9 с.
 * Место задачи ищется по её номеру (OFFSET 0), а не перебором всех досок проекта.
 */
export async function membershipsOf(ids: readonly number[], db: Db = pool): Promise<Membership[]> {
  if (!ids.length) return [];
  const { rows } = await db.query<{ recordId: string; releaseId: string; productId: string | null; open: boolean; viaBoard: boolean }>(
    `WITH found AS MATERIALIZED (
         SELECT task.id AS record_id, link.release_id, link.strength
           FROM unnest($2::bigint[]) AS task(id)
          CROSS JOIN LATERAL (
            SELECT t.release_id, 0 AS strength FROM dev_release_tasks t
             WHERE t.account_id = $1 AND t.record_id = task.id AND t.removed_at IS NULL
            UNION ALL
            SELECT rel.id, CASE WHEN ${MILESTONE_CARD_SQL} THEN 3 ELSE 1 END
              FROM records r
             CROSS JOIN LATERAL (SELECT board_id FROM record_locations WHERE record_id = r.id OFFSET 0) l
              JOIN dev_releases rel ON rel.board_id = l.board_id
              JOIN boards b ON b.id = l.board_id
             WHERE r.account_id = $1 AND r.id = task.id
            UNION ALL
            -- Подзадача вехи: веха стоит на доске, а её родителя там нет.
            SELECT rel.id, 2
              FROM records r JOIN records up ON up.id = r.parent_id AND up.deleted_at IS NULL
             CROSS JOIN LATERAL (SELECT board_id FROM record_locations WHERE record_id = up.id OFFSET 0) l
              JOIN dev_releases rel ON rel.board_id = l.board_id
             WHERE r.account_id = $1 AND r.id = task.id
               AND NOT EXISTS (SELECT 1 FROM record_locations pl WHERE pl.board_id = l.board_id AND pl.record_id = up.parent_id)
            OFFSET 0
          ) link
       )
     SELECT found.record_id AS "recordId", rel.id AS "releaseId", b.project_id AS "productId",
            ${RELEASE_OPEN_SQL} AS open, min(found.strength) > 0 AS "viaBoard"
       FROM found
       JOIN dev_releases rel ON rel.id = found.release_id
       JOIN boards b ON b.id = rel.board_id AND b.archived_at IS NULL
      GROUP BY found.record_id, rel.id, b.project_id, b.closed_at, b.archived_at
      ORDER BY found.record_id, ${RELEASE_OPEN_SQL} DESC, min(found.strength), rel.id DESC`,
    [await accountId(), [...ids]]);
  return rows.map((r) => ({
    recordId: Number(r.recordId), releaseId: Number(r.releaseId), productId: r.productId == null ? null : Number(r.productId),
    open: r.open, viaBoard: r.viaBoard,
  }));
}

/** Единственный незакрытый релиз каждой задачи — первый по правилу membershipsOf. */
export function openMembershipOf(links: readonly Membership[]): Map<number, Membership> {
  const out = new Map<number, Membership>();
  for (const link of links) if (link.open && !out.has(link.recordId)) out.set(link.recordId, link);
  return out;
}

/** Релиз продукта каждой задачи. Релиза закрытого для человека продукта в ответе нет. */
export async function releasesOfTasks(viewer: Viewer, ids: readonly number[]): Promise<Map<number, TaskRelease>> {
  const out = new Map<number, TaskRelease>();
  if (!seesReleases(viewer) || !ids.length) return out;
  const links = await membershipsOf(ids);
  if (!links.length) return out;
  const heads = new Map((await releaseHeads(viewer, { releaseIds: [...new Set(links.map((l) => l.releaseId))] })).map((h) => [h.id, h]));
  const open = openMembershipOf(links);
  for (const link of links) {
    // Не тот незакрытый релиз, в котором задача считается, не показываем.
    if (link.open && open.get(link.recordId) !== link) continue;
    const head = heads.get(link.releaseId);
    if (head && !out.has(link.recordId)) out.set(link.recordId, { ...head, viaBoard: link.viaBoard });
  }
  return out;
}

/** Незакрытые релизы продукта, в который входит проект, — куда можно добавить его задачу. */
export async function releaseChoices(viewer: Viewer, projectId: number | null): Promise<ReleaseHead[]> {
  if (projectId == null || !seesReleases(viewer)) return [];
  const product = (await productsOfProjects([projectId])).get(projectId);
  return product === undefined ? [] : releaseHeads(viewer, { productIds: [product] }, { openOnly: true });
}

/** Проект задачи по общему правилу (TASK_PROJECT_SQL). */
export async function projectOfTask(recordId: number): Promise<number | null> {
  const { rows } = await pool.query<{ p: string | null }>(
    `SELECT ${TASK_PROJECT_SQL} AS p FROM records r WHERE r.account_id = $1 AND r.id = $2`, [await accountId(), recordId]);
  return rows[0]?.p == null ? null : Number(rows[0].p);
}

/** Строка ленты об изменении релиза. Закрытый для человека релиз не упоминается вовсе. */
export function releaseChangeText(from: string | null, to: string | null): string {
  if (from && to) return `релиз задачи: «${from}» → «${to}»`;
  if (to) return `задача добавлена в релиз «${to}»`;
  return from ? `задача убрана из релиза «${from}»` : RELEASE_FEED_TEXT;
}

/** Тексты строк ленты actionIds об изменении релиза — с названиями только тех релизов, что человек видит. */
export async function releaseChangeTexts(viewer: Viewer, actionIds: readonly number[]): Promise<Map<number, string>> {
  if (!actionIds.length || !seesReleases(viewer)) return new Map();
  const { rows } = await pool.query<{ id: string; from: string | null; to: string | null }>(
    `SELECT a.id, a.payload->>'from' AS "from", a.payload->>'to' AS "to" FROM record_actions a
      WHERE a.id = ANY($1::bigint[]) AND a.payload->>'kind' = $2`, [[...actionIds], RELEASE_FEED_KIND]);
  const releaseIds = [...new Set(rows.flatMap((r) => [r.from, r.to]).flatMap((v) => (v ? [Number(v)] : [])))];
  const names = new Map((await releaseHeads(viewer, { releaseIds })).map((h) => [h.id, h.name]));
  const nameOf = (id: string | null): string | null => (id ? names.get(Number(id)) ?? null : null);
  return new Map(rows.map((r) => [Number(r.id), releaseChangeText(nameOf(r.from), nameOf(r.to))]));
}

export interface ReleaseCandidate { id: number; seq: number | null; title: string; statusName: string | null; projectName: string; taskKey: string | null }

const CANDIDATES = 30;

/**
 * Что добавить в релиз: открытые задачи видимых человеку проектов продукта, которых
 * в этом релизе нет. Ищем по названию или номеру. О других релизах не говорим ничего.
 */
export async function releaseCandidates(viewer: Viewer, releaseId: number, q: string): Promise<ReleaseCandidate[]> {
  const release = (await releaseHeads(viewer, { releaseIds: [releaseId] }, { openOnly: true }))[0];
  const term = q.trim();
  if (!release || !term) return [];
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const titles = await visibleProjectTitles(viewer, await projectsOfProduct(release.productId));
    const seq = /^(?:#|[A-Za-z][A-Za-z0-9]{1,5}-)?(\d{1,15})$/.exec(term)?.[1] ?? null;
    const { rows: found } = await pool.query<{ id: string }>(
      `SELECT r.id FROM records r JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE r.account_id = $1 AND r.deleted_at IS NULL AND ${RECORD_OPEN_SQL} AND ${NOT_DUPLICATE_SQL}
          AND ${TASK_PROJECT_SQL} = ANY($2::bigint[])
          AND (($3::bigint IS NOT NULL AND (r.id = $3 OR r.seq = $3)) OR r.title ILIKE '%' || $4 || '%')
        ORDER BY r.id DESC LIMIT 500`, [acc, [...titles.keys()], seq, escapeLike(term)]);
    const ids = found.map((r) => Number(r.id));
    if (!ids.length) return [];
    const params: unknown[] = [acc, ids];
    const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, ids));
    const { rows } = await pool.query<{ id: string; seq: string | null; title: string; statusName: string | null; projectId: string; taskKey: string | null }>(
      `SELECT x.*, pc.task_key AS "taskKey" FROM (
         SELECT r.id, r.seq, r.title, s.name AS "statusName", ${TASK_PROJECT_SQL} AS "projectId"
           FROM records r LEFT JOIN statuses s ON s.id = r.status_id
          WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) ${scope}) x
         LEFT JOIN project_code pc ON pc.project_id = x."projectId" AND pc.account_id = $1
        ORDER BY x.id DESC`, params);
    const inside = new Set((await membershipsOf(rows.map((r) => Number(r.id)))).filter((m) => m.releaseId === releaseId).map((m) => m.recordId));
    return rows.filter((r) => !inside.has(Number(r.id))).slice(0, CANDIDATES).map((r) => ({
      id: Number(r.id), seq: r.seq == null ? null : Number(r.seq), title: r.title, statusName: r.statusName,
      projectName: titles.get(Number(r.projectId)) ?? '', taskKey: r.taskKey,
    }));
  });
}

/** Баг/регрессия, найденная в этом релизе (`data->>'brokenInReleaseId' = releaseId`, GitLab #416). */
export interface ReleaseFoundBug {
  id: number;
  key: string;
  title: string;
  projectName: string | null;
  statusKey: string | null;
  statusName: string | null;
  closed: boolean;
  assignee: { name: string; agent: boolean } | null;
  severity: string | null;
  component: string | null;
  labels: string[];
  brokenInReleaseId: number;
  createdAt: string;
}

/** Прочитать счётчик переносов между релизами из JSONB (неотрицательное целое). */
export function parseReleaseTransferCount(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : 0;
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

/**
 * Баги, в которых записано `data->>'brokenInReleaseId' = releaseId` (группа «Найдено в релизе», #416).
 * Строго фильтруется по RBAC смотрящего: задачи из закрытых проектов не утекают.
 */
export async function readFoundInReleaseBugs(viewer: Viewer, releaseId: number): Promise<ReleaseFoundBug[]> {
  if (!seesReleases(viewer)) return [];
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const { rows: found } = await pool.query<{ id: string }>(
      `SELECT r.id
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
        WHERE r.account_id = $1
          AND r.deleted_at IS NULL
          AND ${NOT_DUPLICATE_SQL}
          AND r.data->>'brokenInReleaseId' = $2::text
        ORDER BY r.id DESC
        LIMIT 200`,
      [acc, String(releaseId)],
    );
    const ids = found.map((r) => Number(r.id));
    if (!ids.length) return [];

    const params: unknown[] = [acc, ids];
    const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, ids));
    const text = (key: string): string => `NULLIF(btrim(COALESCE(r.data->>'${key}', '')), '')`;
    const field = (key: string): string => visibleDataSql(viewer.role, 'r.object_type_id', key, text(key));
    const { rows } = await pool.query<{
      id: string;
      title: string;
      projectId: string | null;
      statusKey: string | null;
      statusName: string | null;
      closed: boolean;
      assigneeName: string | null;
      assigneeKind: string | null;
      severity: string | null;
      component: string | null;
      labels: unknown;
      createdAt: Date | string;
    }>(
      `SELECT r.id, r.title, ${TASK_PROJECT_SQL} AS "projectId",
              s.key AS "statusKey", s.name AS "statusName", NOT ${RECORD_OPEN_SQL} AS closed,
              who.name AS "assigneeName", who.kind AS "assigneeKind",
              ${field('severity')} AS severity,
              COALESCE(${field('component')}, ${field('area')}, ${field('module')}) AS component,
              r.data->'_gitlabIssue'->'labels' AS labels,
              r.created_at AS "createdAt"
         FROM unnest($2::bigint[]) AS want(id)
        CROSS JOIN LATERAL (SELECT * FROM records WHERE id = want.id AND account_id = $1 AND deleted_at IS NULL OFFSET 0) r
         JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
         LEFT JOIN statuses s ON s.id = r.status_id
         LEFT JOIN LATERAL (
           SELECT ${displayNameSql('u')} AS name, u.kind
             FROM record_assignees a JOIN users u ON u.id = a.user_id
            WHERE a.record_id = r.id AND a.role = 'assignee'
            ORDER BY a.user_id LIMIT 1
         ) who ON TRUE
        WHERE TRUE ${scope}
        ORDER BY (NOT ${RECORD_OPEN_SQL}) ASC, r.id DESC`,
      params,
    );
    if (!rows.length) return [];
    const visibleIds = rows.map((r) => Number(r.id));
    const [keys, titles] = await Promise.all([
      projectKeysOfRecords(visibleIds, acc),
      visibleProjectTitles(viewer, rows.map((r) => (r.projectId == null ? null : Number(r.projectId)))),
    ]);
    const keyOf = taskKeyFormatter(keys);
    return rows.map((r) => {
      const id = Number(r.id);
      return {
        id,
        key: keyOf(id),
        title: r.title,
        projectName: r.projectId == null ? null : titles.get(Number(r.projectId)) ?? null,
        statusKey: r.statusKey ?? null,
        statusName: r.statusName ?? null,
        closed: r.closed === true,
        assignee: r.assigneeName ? { name: r.assigneeName, agent: r.assigneeKind === 'agent' } : null,
        severity: normalizeTaskSeverity(r.severity),
        component: normalizeTaskComponent(r.component),
        labels: labelsOf(r.labels),
        brokenInReleaseId: releaseId,
        createdAt: new Date(r.createdAt).toISOString(),
      };
    });
  });
}
