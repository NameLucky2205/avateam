// Очередь QA «Проверка» и быстрые действия принятия / возврата задач (GitLab #429).
//
// Собирает все открытые задачи разработки, ожидающие проверки/ревью (статус или
// роль колонки review/testing/qa/verification), с длительностью ожидания, статусом
// выкладки по окружениям, релизом, исполнителями и счётчиком возвратов.
// Все выборки строго ограничены правами смотрящего (recordReadScopeSql +
// readableBoardProjectSql + видимость продуктов/релизов).
import { normalizeTaskSeverity, type TaskReturnReason, type TaskSeverity } from '@avateam/shared';
import { pool } from '../db.js';
import { deliveriesOf, type DeliveryView } from '../git/deployments.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { can, visibleDataSql } from '../permissions.js';
import { TASK_PROJECT_SQL } from '../project-progress.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { assigneesOfMany } from '../records/assignees.js';
import { setStatusClosingChildren } from '../records-open-children.js';
import {
  assertMayChangeTask, getRecord, isRecordAuditor, recordReadScopeSql, setStatus, type Viewer,
} from '../records.js';
import { QA_AWAITING_PREDICATE_SQL, QA_STATUS_KEYS } from './backlog-sql.js';
import { canChangeCardSql, readableBoardProjectSql } from './boards.js';
import { httpError } from './intake-common.js';
import { compositionOf, readReleases, releaseHeads, releasesOfTasks } from './product-releases.js';
import { productsOfProjects, projectsOfProduct } from './products.js';
import { notHiddenSql, readScopeOf } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { validateReturnReason } from './return-reason.js';
import { visibleProjectsAmong, visibleProjectTitles } from './visible-projects.js';

export { QA_AWAITING_PREDICATE_SQL, QA_STATUS_KEYS };

/** После скольких часов ожидания на проверке задача считается просроченной. */
export const QA_OVERDUE_HOURS = 24;
export const QA_QUEUE_LIMIT = 300;
/** Защитный потолок выборки для расчёта сводки и выкладок, чтобы исключить неограниченный скан и OOM. */
export const QA_QUEUE_SUMMARY_CAP = 5000;
export const MAX_SCOPE_PROJECT_IDS = 200;

export type QaEnvironment = 'prod' | 'staging' | 'test' | 'none';
export type QaDeployStatus = 'success' | 'failed' | 'none';

export interface QaEnvironmentInfo {
  environment: QaEnvironment;
  environmentName: string | null;
  deployStatus: QaDeployStatus;
  deployedAt: string | null;
}

export interface QaQueueFilters {
  projectId?: number;
  productId?: number;
  projectIds?: number[];
  releaseId?: number;
  assigneeId?: number;
  limit?: number;
}

export interface QaQueueAssignee {
  id: number;
  name: string;
}

export interface QaQueueItem {
  id: number;
  key: string;
  title: string;
  statusKey: string | null;
  statusName: string | null;
  columnName: string | null;
  columnStage: string | null;
  waitingSince: string | null;
  waitingHours: number;
  overdue: boolean;
  environment: QaEnvironment;
  environmentName: string | null;
  deployStatus: QaDeployStatus;
  deployedAt: string | null;
  projectId: number | null;
  projectName: string | null;
  releaseId: number | null;
  releaseBoardId: number | null;
  releaseTitle: string | null;
  assignees: QaQueueAssignee[];
  severity: TaskSeverity | null;
  returnCount: number;
  openChildren: number;
  canChange: boolean;
}

export interface QaQueueSummary {
  total: number;
  overdue: number;
  byEnv: Record<QaEnvironment, number>;
}

export interface QaQueueProjectOption {
  id: number;
  name: string;
}

export interface QaQueueReleaseOption {
  id: number;
  boardId: number;
  name: string;
  version: string | null;
  productId: number;
  productName: string;
  unverifiedCount: number;
  total: number;
  closed: number;
  percent: number;
}

export interface QaQueueResult {
  items: QaQueueItem[];
  summary: QaQueueSummary;
  projects: QaQueueProjectOption[];
  releases: QaQueueReleaseOption[];
  /** Всего задач на проверке по выбранным фильтрам (до ограничения списка). */
  total: number;
  /** Предел возвращаемого списка задач. */
  limit: number;
  /** true, если очередь усечена и показаны не все найденные задачи. */
  truncated: boolean;
}

const ENV_RANK: Readonly<Record<QaEnvironment, number>> = {
  prod: 0,
  staging: 1,
  test: 2,
  none: 3,
};

const SEVERITY_RANK: Readonly<Record<string, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

/** Свести окружение/этап выкладки к канонической корзине QA-очереди. */
export function normalizeQaEnvironment(stage: string | null | undefined, environment: string | null | undefined): QaEnvironment {
  const s = (stage ?? '').trim().toLowerCase();
  const e = (environment ?? '').trim().toLowerCase();
  if (s === 'prod' || s === 'production' || /^(prod|production)(\b|[-_/]|$)/.test(e)) return 'prod';
  if (s === 'preprod' || s === 'staging' || /(staging|stage|preprod|pre-prod|uat)/.test(e)) return 'staging';
  if (s || e) return 'test';
  return 'none';
}

/** Определить главное окружение и статус последней выкладки задачи. */
export function classifyQaEnvironment(deliveries: readonly DeliveryView[]): QaEnvironmentInfo {
  if (!deliveries.length) {
    return { environment: 'none', environmentName: null, deployStatus: 'none', deployedAt: null };
  }
  const scored = deliveries.map((d) => ({
    d,
    env: normalizeQaEnvironment(d.stage, d.environment),
    ok: d.deployedAt != null && !d.failedLast,
    at: (d.failedLast ? d.failedAt : d.deployedAt) ?? d.deployedAt ?? d.failedAt ?? null,
  }));

  const live = scored.filter((x) => x.ok);
  if (live.length > 0) {
    live.sort((a, b) => ENV_RANK[a.env] - ENV_RANK[b.env] || (b.at ?? '').localeCompare(a.at ?? ''));
    const best = live[0]!;
    return {
      environment: best.env,
      environmentName: best.d.environment,
      deployStatus: 'success',
      deployedAt: best.d.deployedAt,
    };
  }

  scored.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '') || ENV_RANK[a.env] - ENV_RANK[b.env]);
  const latest = scored[0]!;
  return {
    environment: latest.env,
    environmentName: latest.d.environment,
    deployStatus: latest.d.failedLast || latest.d.failedAt ? 'failed' : 'none',
    deployedAt: latest.at,
  };
}

/** Сколько часов задача ждёт проверки с момента sinceIso. */
export function computeWaitingHours(sinceIso: string | null, nowMs: number = Date.now()): number {
  if (!sinceIso) return 0;
  const ts = Date.parse(sinceIso);
  if (!Number.isFinite(ts)) return 0;
  const diffHours = Math.max(0, (nowMs - ts) / 3_600_000);
  return Math.round(diffHours * 10) / 10;
}

/** Сводка по очереди QA: всего, просрочено и разбивка по окружениям. */
export function summarizeQaQueue(items: readonly Pick<QaQueueItem, 'overdue' | 'environment'>[]): QaQueueSummary {
  const byEnv: Record<QaEnvironment, number> = { prod: 0, staging: 0, test: 0, none: 0 };
  let overdue = 0;
  for (const item of items) {
    byEnv[item.environment] += 1;
    if (item.overdue) overdue += 1;
  }
  return { total: items.length, overdue, byEnv };
}

const iso = (value: Date | string | null | undefined): string | null =>
  (value ? new Date(value).toISOString() : null);

/** Задача относится к «Разработке»: _dev, размещение на доске или связь с релизом. */
const DEV_TASK_PREDICATE_SQL = `(
  r.data->'_dev' = 'true'::jsonb
  OR EXISTS (
    SELECT 1 FROM record_locations drl
      JOIN boards db ON db.id = drl.board_id AND db.account_id = drl.account_id
     WHERE drl.account_id = r.account_id AND drl.record_id = r.id AND db.archived_at IS NULL
  )
  OR EXISTS (
    SELECT 1 FROM dev_release_tasks drt
     WHERE drt.account_id = r.account_id AND drt.record_id = r.id AND drt.removed_at IS NULL
  )
)`;

interface MatchedQaRow {
  id: string;
  projectId: string | null;
  waitingSince: Date | null;
}

interface RawQaRow {
  id: string;
  title: string;
  projectId: string | null;
  statusKey: string | null;
  statusName: string | null;
  columnName: string | null;
  columnStage: string | null;
  statusSince: Date | null;
  updatedAt: Date | null;
  createdAt: Date | null;
  severity: string | null;
  returnCount: number;
  openChildren: number;
  canChange: boolean;
}

/** Загрузить очередь QA с фильтрами и полным соблюдением RBAC. */
export async function readQaQueue(viewer: Viewer, filters: QaQueueFilters = {}): Promise<QaQueueResult> {
  if (filters.projectIds !== undefined && filters.projectIds.length > MAX_SCOPE_PROJECT_IDS) {
    throw httpError(400, 'Некорректный список проектов');
  }
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const canEditTask = await can('task', viewer.role, 'edit');
    const limit = Math.max(1, Math.min(QA_QUEUE_LIMIT, Math.trunc(filters.limit ?? QA_QUEUE_LIMIT)));

    // Доступные открытые релизы (для фильтра и индикаторов готовности).
    const releaseFilter = filters.productId != null
      ? { productIds: [filters.productId] }
      : filters.projectId != null
        ? await (async () => {
            const visible = await visibleProjectsAmong(viewer, [filters.projectId!]);
            if (!visible.size) return null;
            const prod = (await productsOfProjects([filters.projectId!])).get(filters.projectId!);
            return prod != null ? { productIds: [prod] } : 'all' as const;
          })()
        : 'all' as const;
    const openReleases = releaseFilter === null
      ? []
      : await readReleases(viewer, releaseFilter, { openOnly: true });
    const releaseOptions: QaQueueReleaseOption[] = openReleases.map((r) => ({
      id: r.id,
      boardId: r.boardId,
      name: r.name,
      version: r.version,
      productId: r.productId,
      productName: r.productName,
      unverifiedCount: r.unverifiedCount ?? 0,
      total: r.total,
      closed: r.closed,
      percent: r.percent,
    }));

    const emptyResult = (projects: QaQueueProjectOption[] = []): QaQueueResult => ({
      items: [],
      summary: summarizeQaQueue([]),
      projects,
      releases: releaseOptions,
      total: 0,
      limit,
      truncated: false,
    });

    // Разбираем фильтр по релизу: невидимый релиз → пустая очередь без утечки существования.
    let releaseTaskIds: number[] | null = null;
    if (filters.releaseId != null) {
      const head = (await releaseHeads(viewer, { releaseIds: [filters.releaseId] }))[0];
      if (!head) {
        return emptyResult();
      }
      const pairs = await compositionOf([head], acc);
      releaseTaskIds = [...new Set(pairs.map((p) => p.recordId))];
      if (!releaseTaskIds.length) {
        return emptyResult();
      }
    }

    // Разбираем фильтр по продукту: только видимые смотрящему проекты продукта.
    let productProjectIds: number[] | null = null;
    if (filters.productId != null) {
      const rawProjects = await projectsOfProduct(filters.productId);
      const visible = await visibleProjectsAmong(viewer, rawProjects);
      productProjectIds = [...visible];
      if (!productProjectIds.length) {
        return emptyResult();
      }
    }

    // Разбираем фильтр по набору проектов (группы полосы продуктов: внешние / без продукта): строго с RBAC.
    let scopedProjectIds: number[] | null = null;
    if (filters.projectIds !== undefined) {
      const rawProjectIds = [...new Set(
        filters.projectIds
          .filter((id) => Number.isFinite(id))
          .map((id) => Math.trunc(id))
          .filter((id) => Number.isSafeInteger(id) && id > 0),
      )];
      if (!rawProjectIds.length) {
        return emptyResult();
      }
      const visible = await visibleProjectsAmong(viewer, rawProjectIds);
      scopedProjectIds = [...visible];
      if (!scopedProjectIds.length) {
        return emptyResult();
      }
    }

    const visibility = await readScopeOf(viewer);
    const matchParams: unknown[] = [acc];
    const matchReadScope = recordReadScopeSql(viewer, matchParams, visibility);

    const extraWhere: string[] = [];
    if (filters.projectId != null) {
      extraWhere.push(`AND ${TASK_PROJECT_SQL} = $${matchParams.push(filters.projectId)}::bigint`);
    }
    if (productProjectIds !== null) {
      extraWhere.push(`AND ${TASK_PROJECT_SQL} = ANY($${matchParams.push(productProjectIds)}::bigint[])`);
    }
    if (scopedProjectIds !== null) {
      extraWhere.push(`AND ${TASK_PROJECT_SQL} = ANY($${matchParams.push(scopedProjectIds)}::bigint[])`);
    }
    if (releaseTaskIds !== null) {
      extraWhere.push(`AND r.id = ANY($${matchParams.push(releaseTaskIds)}::bigint[])`);
    }
    if (filters.assigneeId != null) {
      extraWhere.push(
        `AND EXISTS (SELECT 1 FROM record_assignees fa WHERE fa.record_id = r.id AND fa.user_id = $${matchParams.push(filters.assigneeId)}::bigint AND fa.role = 'assignee')`,
      );
    }

    // Шаг 1: ограниченный потолком список подходящих задач (id, projectId, waitingSince) для сводки,
    // списка проектов и признака усечения (#740). LIMIT + 1 позволяет отличить превышение потолка без OOM.
    const { rows: matchedRows } = await pool.query<MatchedQaRow>(
      `SELECT r.id,
              ${TASK_PROJECT_SQL} AS "projectId",
              COALESCE(hist.entered_review_at, r.status_since, r.updated_at, r.created_at) AS "waitingSince"
         FROM records r
         JOIN object_types t ON t.id = r.object_type_id AND t.key = 'task'
         LEFT JOIN statuses s ON s.id = r.status_id
         LEFT JOIN LATERAL (
           SELECT max(a.created_at) FILTER (
                    WHERE LOWER(COALESCE(a.payload->>'toKey', '')) = ANY(ARRAY['review', 'testing', 'qa', 'verification'])
                  ) AS entered_review_at
             FROM record_actions a
            WHERE a.record_id = r.id AND a.type = 'status_change'
         ) hist ON TRUE
        WHERE r.account_id = $1
          AND r.deleted_at IS NULL
          AND ${RECORD_OPEN_SQL}
          AND ${NOT_DUPLICATE_SQL}
          AND ${DEV_TASK_PREDICATE_SQL}
          AND ${QA_AWAITING_PREDICATE_SQL}
          ${matchReadScope}
          ${extraWhere.join('\n          ')}
        ORDER BY COALESCE(hist.entered_review_at, r.status_since, r.updated_at, r.created_at) ASC, r.id ASC
        LIMIT ${QA_QUEUE_SUMMARY_CAP + 1}`,
      matchParams,
    );

    if (!matchedRows.length) {
      const projectTitles = filters.projectId != null
        ? await visibleProjectTitles(viewer, [filters.projectId])
        : new Map<number, string>();
      const projectOptions: QaQueueProjectOption[] = [...projectTitles.entries()]
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
      return emptyResult(projectOptions);
    }

    const summaryCapped = matchedRows.length > QA_QUEUE_SUMMARY_CAP;
    const boundedRows = summaryCapped ? matchedRows.slice(0, QA_QUEUE_SUMMARY_CAP) : matchedRows;
    const total = boundedRows.length;
    const pageRows = boundedRows.slice(0, limit);
    const allIds = boundedRows.map((r) => Number(r.id));
    const pageIds = pageRows.map((r) => Number(r.id));
    const waitingSinceById = new Map<number, Date | null>(
      pageRows.map((r) => [Number(r.id), r.waitingSince]),
    );
    const projectIdsToLookup = [...new Set([
      ...boundedRows
        .map((r) => (r.projectId == null ? null : Number(r.projectId)))
        .filter((id): id is number => id !== null),
      ...(filters.projectId != null ? [filters.projectId] : []),
    ])];

    // Шаг 2: подробности только для первых limit задач; выкладки и проекты — по всей выборке.
    const detailParams: unknown[] = [acc, pageIds];
    const detailReadScope = recordReadScopeSql(viewer, detailParams, visibility);
    const boardNotHidden = notHiddenSql('b.project_id', visibility.hiddenIds ?? [], detailParams);
    const boardReadable = readableBoardProjectSql(detailReadScope);
    const canChangeExpr = canChangeCardSql(viewer, detailParams);
    const severityExpr = visibleDataSql(viewer.role, 'r.object_type_id', 'severity', `NULLIF(btrim(COALESCE(r.data->>'severity', '')), '')`);

    const [detailRes, keys, projectTitles, deliveries, taskReleases, assigneesMap] = await Promise.all([
      pool.query<RawQaRow>(
        `SELECT r.id, r.title, ${TASK_PROJECT_SQL} AS "projectId",
                s.key AS "statusKey", s.name AS "statusName",
                col.name AS "columnName", col.stage AS "columnStage",
                r.status_since AS "statusSince",
                r.updated_at AS "updatedAt",
                r.created_at AS "createdAt",
                ${severityExpr} AS severity,
                COALESCE(hist.return_count, 0)::int AS "returnCount",
                COALESCE(kids.open_children, 0)::int AS "openChildren",
                ${canChangeExpr} AS "canChange"
           FROM records r
           JOIN object_types t ON t.id = r.object_type_id AND t.key = 'task'
           LEFT JOIN statuses s ON s.id = r.status_id
           LEFT JOIN LATERAL (
             SELECT bc.name, bc.stage
               FROM record_locations l
               JOIN boards b ON b.id = l.board_id AND b.account_id = $1 AND b.archived_at IS NULL AND b.closed_at IS NULL
               JOIN board_columns bc ON bc.id = l.column_id AND bc.account_id = $1
              WHERE l.account_id = $1 AND l.record_id = r.id
                AND ${boardNotHidden}
                ${boardReadable}
              ORDER BY (bc.stage = 'review') DESC, l.is_primary DESC, l.board_id ASC
              LIMIT 1
           ) col ON TRUE
           LEFT JOIN LATERAL (
             SELECT count(*) FILTER (
                      WHERE st_to.active IS NOT FALSE
                        AND (st_from.active IS FALSE OR (st_from.key = 'review' AND st_to.position < st_from.position))
                    )::int AS return_count
               FROM record_actions a
               LEFT JOIN statuses st_from ON st_from.status_set_id = t.status_set_id AND st_from.key = a.payload->>'fromKey'
               LEFT JOIN statuses st_to ON st_to.status_set_id = t.status_set_id AND st_to.key = a.payload->>'toKey'
              WHERE a.record_id = r.id AND a.type = 'status_change'
           ) hist ON TRUE
           LEFT JOIN LATERAL (
             SELECT count(*)::int AS open_children
               FROM records ch
               LEFT JOIN statuses cs ON cs.id = ch.status_id
              WHERE ch.account_id = $1 AND ch.parent_id = r.id AND ch.deleted_at IS NULL AND cs.active IS DISTINCT FROM false
           ) kids ON TRUE
          WHERE r.account_id = $1
            AND r.deleted_at IS NULL
            AND r.id = ANY($2::bigint[])
            ${detailReadScope}`,
        detailParams,
      ),
      projectKeysOfRecords(pageIds, acc),
      visibleProjectTitles(viewer, projectIdsToLookup),
      deliveriesOf(allIds),
      releasesOfTasks(viewer, pageIds),
      assigneesOfMany(pageIds),
    ]);
    const keyOf = taskKeyFormatter(keys);
    const nowMs = Date.now();

    const summary = summarizeQaQueue(boundedRows.map((row) => {
      const id = Number(row.id);
      const waitingSince = iso(row.waitingSince);
      const waitingHours = computeWaitingHours(waitingSince, nowMs);
      const env = classifyQaEnvironment(deliveries.get(id) ?? []);
      return {
        overdue: waitingHours >= QA_OVERDUE_HOURS,
        environment: env.environment,
      };
    }));

    const items: QaQueueItem[] = detailRes.rows.map((row) => {
      const id = Number(row.id);
      const pid = row.projectId == null ? null : Number(row.projectId);
      const projectName = pid != null && projectTitles.has(pid) ? projectTitles.get(pid)! : null;
      const waitingSince = iso(waitingSinceById.get(id) ?? row.statusSince ?? row.updatedAt ?? row.createdAt);
      const waitingHours = computeWaitingHours(waitingSince, nowMs);
      const env = classifyQaEnvironment(deliveries.get(id) ?? []);
      const rel = taskReleases.get(id) ?? null;
      const assignees = (assigneesMap.get(id) ?? [])
        .filter((a) => a.role === 'assignee')
        .map((a) => ({ id: a.id, name: a.name }));

      return {
        id,
        key: keyOf(id),
        title: row.title,
        statusKey: row.statusKey,
        statusName: row.statusName,
        columnName: row.columnName,
        columnStage: row.columnStage,
        waitingSince,
        waitingHours,
        overdue: waitingHours >= QA_OVERDUE_HOURS,
        environment: env.environment,
        environmentName: env.environmentName,
        deployStatus: env.deployStatus,
        deployedAt: env.deployedAt,
        projectId: projectName !== null ? pid : null,
        projectName,
        releaseId: rel?.id ?? null,
        releaseBoardId: rel?.boardId ?? null,
        releaseTitle: rel ? (rel.version ? `${rel.name} · ${rel.version}` : rel.name) : null,
        assignees,
        severity: normalizeTaskSeverity(row.severity),
        returnCount: Number(row.returnCount ?? 0),
        openChildren: Number(row.openChildren ?? 0),
        canChange: canEditTask && row.canChange === true,
      };
    });

    items.sort((a, b) =>
      Number(b.overdue) - Number(a.overdue)
      || b.waitingHours - a.waitingHours
      || (SEVERITY_RANK[a.severity ?? ''] ?? 9) - (SEVERITY_RANK[b.severity ?? ''] ?? 9)
      || a.id - b.id,
    );

    const projectOptions: QaQueueProjectOption[] = [...projectTitles.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ru'));

    return {
      items,
      summary,
      projects: projectOptions,
      releases: releaseOptions,
      total,
      limit,
      truncated: summaryCapped || total > items.length,
    };
  });
}

async function resolveApproveStatusKey(recordId: number): Promise<string> {
  const { rows } = await pool.query<{ key: string }>(
    `SELECT s.key
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       JOIN statuses s ON s.status_set_id = ot.status_set_id
      WHERE r.id = $1 AND s.active = false AND s.key <> 'cancelled'
      ORDER BY (s.key = 'done') DESC, s.position ASC, s.id ASC
      LIMIT 1`,
    [recordId],
  );
  return rows[0]?.key ?? 'done';
}

async function resolveReturnStatusKey(recordId: number, requestedKey?: string): Promise<string> {
  if (requestedKey) return requestedKey;
  const { rows } = await pool.query<{ key: string }>(
    `SELECT s.key
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses cur ON cur.id = r.status_id
       JOIN statuses s ON s.status_set_id = ot.status_set_id
      WHERE r.id = $1
        AND s.active IS NOT FALSE
        AND LOWER(s.key) <> ALL(ARRAY['review', 'testing', 'qa', 'verification'])
        AND (cur.position IS NULL OR s.position < cur.position)
      ORDER BY (s.key = 'in_progress') DESC, s.position DESC, s.id ASC
      LIMIT 1`,
    [recordId],
  );
  return rows[0]?.key ?? 'in_progress';
}

/** Принять задачу в очереди QA: перевод в статус «Выполнена» (с проверкой открытых подзадач). */
export async function approveQaTask(
  recordId: number,
  viewer: Viewer,
  opts: { comment?: string; closeChildren?: boolean } = {},
): Promise<{ ok: true; recordId: number; statusKey: string }> {
  return runWithActorPermissions(viewer.userId, async () => {
    const rec = await getRecord(recordId, viewer);
    if (!rec || rec.objectTypeKey !== 'task') throw httpError(404, 'Задача не найдена');
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав: редактирование задач запрещено');
    }
    if (await isRecordAuditor(recordId, viewer.userId)) {
      throw httpError(403, 'Роль «наблюдатель» на этой записи — доступно только чтение');
    }
    await assertMayChangeTask(recordId, viewer.userId);
    const doneKey = await resolveApproveStatusKey(recordId);
    await setStatusClosingChildren(recordId, doneKey, viewer, {
      closeChildren: opts.closeChildren,
      comment: opts.comment,
    });
    return { ok: true, recordId, statusKey: doneKey };
  });
}

/** Вернуть задачу с проверки QA в работу с обязательной причиной (#404). */
export async function returnQaTask(
  recordId: number,
  viewer: Viewer,
  opts: { returnReason: TaskReturnReason; returnNote?: string; targetStatusKey?: string; comment?: string },
): Promise<{ ok: true; recordId: number; statusKey: string }> {
  return runWithActorPermissions(viewer.userId, async () => {
    const rec = await getRecord(recordId, viewer);
    if (!rec || rec.objectTypeKey !== 'task') throw httpError(404, 'Задача не найдена');
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав: редактирование задач запрещено');
    }
    if (await isRecordAuditor(recordId, viewer.userId)) {
      throw httpError(403, 'Роль «наблюдатель» на этой записи — доступно только чтение');
    }
    await assertMayChangeTask(recordId, viewer.userId);
    const resolvedReason = validateReturnReason(opts.returnReason, opts.returnNote);
    const targetKey = await resolveReturnStatusKey(recordId, opts.targetStatusKey);
    await setStatus(recordId, targetKey, viewer.userId, {
      role: viewer.role,
      byColumnStage: true,
      returnReason: resolvedReason.reason,
      returnNote: resolvedReason.note ?? undefined,
      comment: opts.comment,
    });
    return { ok: true, recordId, statusKey: targetKey };
  });
}
