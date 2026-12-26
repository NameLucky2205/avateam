// Аналитика работы ИИ-агентов в разработке: расход токенов и стоимости,
// принятое с первого раза, возвраты, отклонения и вклад в релизы (GitLab #451).
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { TASK_PROJECT_SQL } from '../project-progress.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { readableBoardProjectSql } from './boards.js';
import { httpError } from './intake-common.js';
import { compositionOf, releaseHeads, type ReleaseHead } from './product-releases.js';
import { visibleProductsOf } from './products.js';
import { assertProjectAccess, hiddenProjectRecordIds, readScopeForRecords, readScopeOf } from './project-access.js';
import { RETURN_TRANSITION_SQL } from './sprint-facts.js';
import { visibleProjectsAmong } from './visible-projects.js';
import { t as tr } from '@avateam/shared';

export const DEFAULT_USD_TO_RUB = 95;

export interface AgentMetricTaskIds {
  all: number[];
  done: number[];
  acceptedFirstTry: number[];
  returned: number[];
  rejected: number[];
}

export interface AgentAnalyticsRow {
  agentId: number;
  agentKey: string;
  name: string;
  model: string | null;
  doneCount: number;
  acceptedFirstTryCount: number;
  firstTryRatePct: number | null;
  returnedCount: number;
  totalReturns: number;
  rejectedCount: number;
  runsCount: number;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  totalTokens: number;
  costUsd: number;
  costRub: number;
  taskIds: AgentMetricTaskIds;
}

export interface ReleaseAgentContribution {
  releaseId: number;
  boardId: number;
  name: string;
  version: string | null;
  totalTasks: number;
  doneTasks: number;
  agentDoneTasks: number;
  agentTaskCount: number;
  agentSharePct: number;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  totalTokens: number;
  costUsd: number;
  costRub: number;
  agentTaskIds: number[];
  allAgentTaskIds: number[];
}

export interface AgentAnalyticsResult {
  filters: {
    projectId: number | null;
    releaseId: number | null;
    from: string | null;
    to: string | null;
  };
  usdToRub: number;
  totals: {
    doneCount: number;
    acceptedFirstTryCount: number;
    firstTryRatePct: number | null;
    returnedCount: number;
    totalReturns: number;
    rejectedCount: number;
    runsCount: number;
    tokensIn: number;
    tokensOut: number;
    tokensCached: number;
    totalTokens: number;
    costUsd: number;
    costRub: number;
    taskIds: AgentMetricTaskIds;
  };
  agents: AgentAnalyticsRow[];
  releaseSummary: ReleaseAgentContribution | null;
  releases: ReleaseAgentContribution[];
}

export interface AgentAnalyticsQuery {
  projectId?: number | null;
  releaseId?: number | null;
  from?: string | null;
  to?: string | null;
}

interface ModelRate {
  inPerM: number;
  outPerM: number;
  cachedPerM: number;
}

const DEFAULT_RATE: ModelRate = { inPerM: 3.0, outPerM: 15.0, cachedPerM: 0.3 };

function rateForModel(model: string | null | undefined): ModelRate {
  const m = (model ?? '').trim().toLowerCase();
  if (!m) return DEFAULT_RATE;
  if (m.includes('opus')) return { inPerM: 15.0, outPerM: 75.0, cachedPerM: 1.5 };
  if (m.includes('haiku') || m.includes('mini') || m.includes('flash')) {
    return { inPerM: 0.8, outPerM: 4.0, cachedPerM: 0.08 };
  }
  if (m.includes('sonnet')) return { inPerM: 3.0, outPerM: 15.0, cachedPerM: 0.3 };
  if (m.includes('gpt-4o') || m.includes('gpt-5')) return { inPerM: 2.5, outPerM: 10.0, cachedPerM: 1.25 };
  if (m.includes('gemini')) return { inPerM: 1.25, outPerM: 5.0, cachedPerM: 0.3 };
  if (m.includes('deepseek') || m.includes('qwen')) return { inPerM: 0.5, outPerM: 1.5, cachedPerM: 0.1 };
  return DEFAULT_RATE;
}

/** Оценить стоимость токенов в USD по тарифу модели. */
export function estimateTokenCostUsd(
  tokensIn: number,
  tokensOut: number,
  tokensCached: number,
  model?: string | null,
): number {
  const rate = rateForModel(model);
  const usd = (
    (Math.max(0, tokensIn) * rate.inPerM)
    + (Math.max(0, tokensOut) * rate.outPerM)
    + (Math.max(0, tokensCached) * rate.cachedPerM)
  ) / 1_000_000;
  return round4(usd);
}

export function usdToRubRate(): number {
  const raw = Number(process.env.AGENT_USD_RUB_RATE);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_USD_TO_RUB;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function parseBoundary(raw: string | null | undefined, endOfDay: boolean): string | null {
  if (!raw?.trim()) return null;
  const trimmed = raw.trim();
  const isoCandidate = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? `${trimmed}${endOfDay ? 'T23:59:59.999Z' : 'T00:00:00.000Z'}`
    : trimmed;
  const dt = new Date(isoCandidate);
  if (Number.isNaN(dt.getTime())) {
    throw httpError(400, tr('Некорректная дата фильтра: {v0}', { v0: trimmed }));
  }
  return dt.toISOString();
}

function assertStaff(viewer: Viewer): void {
  if (viewer.isStaff === false) {
    throw httpError(403, 'Аналитика работы агентов доступна только сотрудникам');
  }
}

function parseNonNegNumber(v: unknown): number {
  if (v == null || v === '') return 0;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

interface ScopedTaskRow {
  id: string;
  closed: boolean;
  cancelled: boolean;
  returnCount: number;
  intakeState: string | null;
  authorId: string | null;
  authorIsAgent: boolean;
  assigneeAgentIds: unknown;
  dataTokensIn: number;
  dataTokensOut: number;
  dataCostUsd: number;
  dataCostRub: number;
}

interface UsageRow {
  recordId: string;
  agentId: string;
  agentKey: string;
  agentName: string;
  model: string | null;
  tokensIn: string;
  tokensOut: string;
  tokensCached: string;
}

interface AgentUserRow {
  id: string;
  login: string;
  name: string;
  agentModel: string | null;
}

interface AgentRunAggRow {
  id: string;
  projectId: string | null;
  agentUserId: string | null;
  agentKey: string | null;
  agentName: string | null;
  agentModel: string | null;
  tokensUsed: number;
  itemIds: unknown;
}

interface MutableAgentBucket {
  agentId: number;
  agentKey: string;
  name: string;
  model: string | null;
  allIds: Set<number>;
  doneIds: Set<number>;
  firstTryIds: Set<number>;
  returnedIds: Set<number>;
  rejectedIds: Set<number>;
  totalReturns: number;
  runsCount: number;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  costUsd: number;
  costRubExplicit: number;
}

function toIdArray(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const out: number[] = [];
  for (const x of raw) {
    const n = Number(x);
    if (Number.isSafeInteger(n) && n > 0) out.push(n);
  }
  return out;
}

function sortedIds(set: ReadonlySet<number>): number[] {
  return [...set].sort((a, b) => a - b);
}

/**
 * Собрать аналитику работы агентов: по агентам (с drill-down taskIds)
 * и по релизам (доля задач, выполненных агентами, токены и стоимость) (#451).
 */
export async function readAgentAnalytics(
  viewer: Viewer,
  query: AgentAnalyticsQuery = {},
): Promise<AgentAnalyticsResult> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const rate = usdToRubRate();

    const fromIso = parseBoundary(query.from, false);
    const toIso = parseBoundary(query.to, true);
    if (fromIso && toIso && Date.parse(fromIso) > Date.parse(toIso)) {
      throw httpError(400, 'Дата «с» не может быть позже даты «по»');
    }

    const projectId = query.projectId ?? null;
    const releaseId = query.releaseId ?? null;

    if (projectId != null) {
      await assertProjectAccess(projectId, viewer);
    }

    let selectedReleaseHead: ReleaseHead | null = null;
    let releaseScopeRecordIds: number[] | null = null;

    if (releaseId != null) {
      const heads = await releaseHeads(viewer, { releaseIds: [releaseId] });
      selectedReleaseHead = heads[0] ?? null;
      if (!selectedReleaseHead) throw httpError(404, 'Релиз не найден');
      const comp = await compositionOf([selectedReleaseHead], acc);
      releaseScopeRecordIds = [...new Set(comp.map((c) => c.recordId))];
    }

    const [agentUsersRes, readScope, hiddenIds] = await Promise.all([
      pool.query<AgentUserRow>(
        `SELECT u.id, u.login, ${displayNameSql('u')} AS name, u.agent_model AS "agentModel"
           FROM users u
          WHERE u.account_id = $1 AND u.kind = 'agent'
          ORDER BY u.id ASC`,
        [acc],
      ),
      readScopeOf(viewer),
      hiddenProjectRecordIds(viewer.userId),
    ]);

    const knownAgents = new Map<number, { agentKey: string; name: string; model: string | null }>();
    for (const u of agentUsersRes.rows) {
      knownAgents.set(Number(u.id), {
        agentKey: u.login,
        name: u.name?.trim() || u.login,
        model: u.agentModel ?? null,
      });
    }

    const buckets = new Map<number, MutableAgentBucket>();
    const ensureBucket = (
      agentId: number,
      meta?: { agentKey?: string | null; name?: string | null; model?: string | null },
    ): MutableAgentBucket => {
      const existing = buckets.get(agentId);
      if (existing) {
        if (!existing.model && meta?.model) existing.model = meta.model;
        return existing;
      }
      const known = knownAgents.get(agentId);
      const bucket: MutableAgentBucket = {
        agentId,
        agentKey: meta?.agentKey?.trim() || known?.agentKey || `agent-${agentId}`,
        name: meta?.name?.trim() || known?.name || `Агент #${agentId}`,
        model: meta?.model ?? known?.model ?? null,
        allIds: new Set<number>(),
        doneIds: new Set<number>(),
        firstTryIds: new Set<number>(),
        returnedIds: new Set<number>(),
        rejectedIds: new Set<number>(),
        totalReturns: 0,
        runsCount: 0,
        tokensIn: 0,
        tokensOut: 0,
        tokensCached: 0,
        costUsd: 0,
        costRubExplicit: 0,
      };
      buckets.set(agentId, bucket);
      return bucket;
    };

    // 1. Загружаем прогоны агентов в пределах видимых проектов и окна дат.
    const runParams: unknown[] = [acc];
    const runFilters: string[] = [];
    if (projectId != null) {
      runFilters.push(`AND ar.project_id = $${runParams.push(projectId)}`);
    }
    if (hiddenIds.length) {
      runFilters.push(`AND (ar.project_id IS NULL OR NOT (ar.project_id = ANY($${runParams.push(hiddenIds)}::bigint[])))`);
    }
    if (fromIso) {
      runFilters.push(`AND ar.started_at >= $${runParams.push(fromIso)}::timestamptz`);
    }
    if (toIso) {
      runFilters.push(`AND ar.started_at <= $${runParams.push(toIso)}::timestamptz`);
    }

    const runsRes = await pool.query<AgentRunAggRow>(
      `SELECT ar.id,
              ar.project_id AS "projectId",
              ar.agent_user_id AS "agentUserId",
              au.login AS "agentKey",
              ${displayNameSql('au')} AS "agentName",
              au.agent_model AS "agentModel",
              ar.tokens_used AS "tokensUsed",
              COALESCE(
                (SELECT json_agg(ri.record_id)
                   FROM dev_agent_run_items ri
                  WHERE ri.account_id = ar.account_id AND ri.run_id = ar.id),
                '[]'::json
              ) AS "itemIds"
         FROM dev_agent_runs ar
         LEFT JOIN users au ON au.id = ar.agent_user_id AND au.account_id = ar.account_id
        WHERE ar.account_id = $1 ${runFilters.join(' ')}`,
      runParams,
    );

    const runProjectIds = runsRes.rows.flatMap((r) => (r.projectId ? [Number(r.projectId)] : []));
    const visRunProjects = runProjectIds.length ? await visibleProjectsAmong(viewer, runProjectIds) : new Set<number>();
    const releaseIdSet = releaseScopeRecordIds ? new Set(releaseScopeRecordIds) : null;

    const visibleRuns = runsRes.rows.filter((r) => {
      if (r.projectId && !visRunProjects.has(Number(r.projectId))) return false;
      if (releaseIdSet) {
        const items = toIdArray(r.itemIds);
        return items.some((id) => releaseIdSet.has(id));
      }
      return true;
    });

    const runAgentByRecord = new Map<number, Set<number>>();
    for (const run of visibleRuns) {
      if (!run.agentUserId) continue;
      const aid = Number(run.agentUserId);
      const itemIds = toIdArray(run.itemIds);
      for (const rid of itemIds) {
        if (releaseIdSet && !releaseIdSet.has(rid)) continue;
        const set = runAgentByRecord.get(rid) ?? new Set<number>();
        set.add(aid);
        runAgentByRecord.set(rid, set);
      }
    }

    // 2. Если задан релиз без задач — быстро отдаём пустой результат по этому релизу.
    const emptyTasks = releaseScopeRecordIds !== null && releaseScopeRecordIds.length === 0;

    let taskRows: ScopedTaskRow[] = [];
    let usageRows: UsageRow[] = [];

    if (!emptyTasks) {
      const taskParams: unknown[] = [acc];
      const taskScope = recordReadScopeSql(viewer, taskParams, readScope);
      const boardReadable = readableBoardProjectSql(taskScope);
      const whereParts: string[] = [
        `r.account_id = $1`,
        `r.deleted_at IS NULL`,
        NOT_DUPLICATE_SQL,
      ];

      if (projectId != null) {
        const pIdx = taskParams.push(projectId);
        whereParts.push(`(${TASK_PROJECT_SQL} = $${pIdx})`);
      }
      if (releaseScopeRecordIds !== null) {
        const rIdx = taskParams.push(releaseScopeRecordIds);
        whereParts.push(`r.id = ANY($${rIdx}::bigint[])`);
      }
      if (fromIso) {
        const fIdx = taskParams.push(fromIso);
        whereParts.push(`COALESCE(moves.closed_at, dis.triaged_at, r.updated_at, r.created_at) >= $${fIdx}::timestamptz`);
      }
      if (toIso) {
        const tIdx = taskParams.push(toIso);
        whereParts.push(`COALESCE(moves.closed_at, dis.triaged_at, r.updated_at, r.created_at) <= $${tIdx}::timestamptz`);
      }

      // Ограничиваем выборку задачами, где участвовал агент (исполнитель, автор, расход токенов или прогон).
      const runRecordIds = [...runAgentByRecord.keys()];
      const runMatchSql = runRecordIds.length
        ? `OR r.id = ANY($${taskParams.push(runRecordIds)}::bigint[])`
        : '';

      const tasksRes = await pool.query<ScopedTaskRow>(
        `SELECT r.id,
                (NOT ${RECORD_OPEN_SQL}) AS closed,
                (s.key = 'cancelled') AS cancelled,
                GREATEST(
                  COALESCE(moves.returns, 0)::int,
                  CASE WHEN (r.data->>'returnCount') ~ '^[0-9]+$' THEN (r.data->>'returnCount')::int ELSE 0 END
                )::int AS "returnCount",
                dis.state AS "intakeState",
                r.author_id AS "authorId",
                COALESCE(au.kind = 'agent', false) AS "authorIsAgent",
                COALESCE(
                  (SELECT json_agg(DISTINCT ra.user_id)
                     FROM record_assignees ra
                     JOIN users u ON u.id = ra.user_id AND u.account_id = r.account_id AND u.kind = 'agent'
                    WHERE ra.record_id = r.id AND ra.role = 'assignee'),
                  '[]'::json
                ) AS "assigneeAgentIds",
                CASE WHEN (r.data->>'tokensIn') ~ '^[0-9]+$' THEN (r.data->>'tokensIn')::bigint ELSE 0 END AS "dataTokensIn",
                CASE WHEN (r.data->>'tokensOut') ~ '^[0-9]+$' THEN (r.data->>'tokensOut')::bigint ELSE 0 END AS "dataTokensOut",
                CASE WHEN COALESCE(r.data->>'costUsd', r.data->>'cost_usd') ~ '^[0-9]+(\\.[0-9]+)?$'
                     THEN COALESCE(r.data->>'costUsd', r.data->>'cost_usd')::double precision ELSE 0 END AS "dataCostUsd",
                CASE WHEN COALESCE(r.data->>'costRub', r.data->>'cost_rub') ~ '^[0-9]+(\\.[0-9]+)?$'
                     THEN COALESCE(r.data->>'costRub', r.data->>'cost_rub')::double precision ELSE 0 END AS "dataCostRub"
           FROM records r
           JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
           LEFT JOIN statuses s ON s.id = r.status_id
           LEFT JOIN users au ON au.id = r.author_id AND au.account_id = r.account_id
           LEFT JOIN dev_intake_state dis ON dis.record_id = r.id AND dis.account_id = r.account_id
           LEFT JOIN LATERAL (
             SELECT max(a.created_at) FILTER (WHERE t.active IS FALSE) AS closed_at,
                    count(*) FILTER (WHERE ${RETURN_TRANSITION_SQL})::int AS returns
               FROM record_actions a
               JOIN statuses f ON f.status_set_id = ot.status_set_id AND f.key = a.payload->>'fromKey'
               JOIN statuses t ON t.status_set_id = ot.status_set_id AND t.key = a.payload->>'toKey'
              WHERE a.record_id = r.id AND a.type = 'status_change'
           ) moves ON TRUE
          WHERE ${whereParts.join(' AND ')}
            AND (
              au.kind = 'agent'
              OR EXISTS (
                SELECT 1 FROM record_assignees ra
                  JOIN users u ON u.id = ra.user_id AND u.account_id = r.account_id AND u.kind = 'agent'
                 WHERE ra.record_id = r.id AND ra.role = 'assignee'
              )
              OR EXISTS (
                SELECT 1 FROM record_agent_usage ua
                 WHERE ua.account_id = r.account_id AND ua.record_id = r.id
              )
              ${runMatchSql}
            )
            AND (
              NOT EXISTS (SELECT 1 FROM record_locations l WHERE l.record_id = r.id AND l.account_id = r.account_id)
              OR EXISTS (
                SELECT 1 FROM record_locations l
                  JOIN boards b ON b.id = l.board_id AND b.account_id = r.account_id
                 WHERE l.record_id = r.id AND l.account_id = r.account_id ${boardReadable}
              )
            )
            ${taskScope}
          ORDER BY r.id ASC`,
        taskParams,
      );
      taskRows = tasksRes.rows;

      const scopedRecordIds = taskRows.map((t) => Number(t.id));
      if (scopedRecordIds.length) {
        const uParams: unknown[] = [acc, scopedRecordIds];
        const uDateFilters: string[] = [];
        if (fromIso) uDateFilters.push(`AND ua.created_at >= $${uParams.push(fromIso)}::timestamptz`);
        if (toIso) uDateFilters.push(`AND ua.created_at <= $${uParams.push(toIso)}::timestamptz`);

        const uRes = await pool.query<UsageRow>(
          `SELECT ua.record_id AS "recordId",
                  ua.agent_id AS "agentId",
                  a.login AS "agentKey",
                  ${displayNameSql('a')} AS "agentName",
                  COALESCE(NULLIF(btrim(ua.model), ''), a.agent_model) AS model,
                  SUM(ua.tokens_in)::bigint AS "tokensIn",
                  SUM(ua.tokens_out)::bigint AS "tokensOut",
                  SUM(ua.tokens_cached)::bigint AS "tokensCached"
             FROM record_agent_usage ua
             JOIN users a ON a.id = ua.agent_id AND a.account_id = ua.account_id
            WHERE ua.account_id = $1
              AND ua.record_id = ANY($2::bigint[])
              ${uDateFilters.join(' ')}
            GROUP BY ua.record_id, ua.agent_id, a.login, a.name, a.surname, COALESCE(NULLIF(btrim(ua.model), ''), a.agent_model)`,
          uParams,
        );
        usageRows = uRes.rows;
      }
    }

    // 3. Индексируем расход токенов по задачам и агентам.
    const usageByRecord = new Map<number, UsageRow[]>();
    for (const u of usageRows) {
      const rid = Number(u.recordId);
      const list = usageByRecord.get(rid) ?? [];
      list.push(u);
      usageByRecord.set(rid, list);

      const aid = Number(u.agentId);
      const bucket = ensureBucket(aid, { agentKey: u.agentKey, name: u.agentName, model: u.model });
      const tIn = Number(u.tokensIn ?? 0);
      const tOut = Number(u.tokensOut ?? 0);
      const tCached = Number(u.tokensCached ?? 0);
      bucket.tokensIn += tIn;
      bucket.tokensOut += tOut;
      bucket.tokensCached += tCached;
      bucket.costUsd += estimateTokenCostUsd(tIn, tOut, tCached, u.model);
    }

    // 4. Агрегируем метрики задач по каждому агенту (и по общим итогам).
    const taskById = new Map<number, ScopedTaskRow>();
    const totalAllIds = new Set<number>();
    const totalDoneIds = new Set<number>();
    const totalFirstTryIds = new Set<number>();
    const totalReturnedIds = new Set<number>();
    const totalRejectedIds = new Set<number>();
    let totalReturns = 0;

    for (const row of taskRows) {
      const rid = Number(row.id);
      taskById.set(rid, row);

      const assigneeIds = toIdArray(row.assigneeAgentIds);
      const usageList = usageByRecord.get(rid) ?? [];
      const usageAgentIds = usageList.map((u) => Number(u.agentId));
      const runAgentIds = [...(runAgentByRecord.get(rid) ?? [])];
      const authorAgentId = row.authorIsAgent && row.authorId ? Number(row.authorId) : null;

      // Исполнители/авторы расхода/прогонов; автор-агент учитывается всегда для отклонённых и как резерв.
      const attributed = new Set<number>([...assigneeIds, ...usageAgentIds, ...runAgentIds]);
      if (authorAgentId != null && (attributed.size === 0 || row.intakeState === 'rejected')) {
        attributed.add(authorAgentId);
      }
      if (attributed.size === 0) continue;

      const isDone = Boolean(row.closed) && !row.cancelled;
      const returns = Number(row.returnCount ?? 0);
      const isReturned = returns > 0;
      const isRejected = row.intakeState === 'rejected';
      const isFirstTry = isDone && returns === 0;

      totalAllIds.add(rid);
      if (isDone) totalDoneIds.add(rid);
      if (isFirstTry) totalFirstTryIds.add(rid);
      if (isReturned) {
        totalReturnedIds.add(rid);
        totalReturns += returns;
      }
      if (isRejected) totalRejectedIds.add(rid);

      // Если на самой записи в data указаны токены/стоимость (и нет record_agent_usage), учтём их на основном агенте.
      const primaryAgentId = assigneeIds[0] ?? usageAgentIds[0] ?? runAgentIds[0] ?? authorAgentId;
      if (primaryAgentId != null) {
        const b = ensureBucket(primaryAgentId);
        if (usageList.length === 0 && (row.dataTokensIn > 0 || row.dataTokensOut > 0)) {
          const dIn = parseNonNegNumber(row.dataTokensIn);
          const dOut = parseNonNegNumber(row.dataTokensOut);
          b.tokensIn += dIn;
          b.tokensOut += dOut;
          if (row.dataCostUsd <= 0 && row.dataCostRub <= 0) {
            b.costUsd += estimateTokenCostUsd(dIn, dOut, 0, b.model);
          }
        }
        if (row.dataCostUsd > 0) b.costUsd += parseNonNegNumber(row.dataCostUsd);
        if (row.dataCostRub > 0) b.costRubExplicit += parseNonNegNumber(row.dataCostRub);
      }

      for (const aid of attributed) {
        const b = ensureBucket(aid);
        b.allIds.add(rid);
        if (isDone) b.doneIds.add(rid);
        if (isFirstTry) b.firstTryIds.add(rid);
        if (isReturned) {
          b.returnedIds.add(rid);
          b.totalReturns += returns;
        }
        if (isRejected) b.rejectedIds.add(rid);
      }
    }

    // 5. Учитываем прогоны dev_agent_runs (число запусков + токены прогонов без детального record_agent_usage).
    for (const run of visibleRuns) {
      if (!run.agentUserId) continue;
      const aid = Number(run.agentUserId);
      const b = ensureBucket(aid, {
        agentKey: run.agentKey,
        name: run.agentName,
        model: run.agentModel,
      });
      b.runsCount += 1;
      const runTokens = Number(run.tokensUsed ?? 0);
      if (runTokens > 0) {
        const items = toIdArray(run.itemIds);
        const hasDetailedUsage = items.some((id) => (usageByRecord.get(id)?.length ?? 0) > 0);
        if (!hasDetailedUsage) {
          b.tokensIn += runTokens;
          b.costUsd += estimateTokenCostUsd(runTokens, 0, 0, b.model);
        }
      }
    }

    // 6. Собираем итоговые строки агентов.
    const agents: AgentAnalyticsRow[] = [...buckets.values()]
      .map((b) => {
        const doneCount = b.doneIds.size;
        const acceptedFirstTryCount = b.firstTryIds.size;
        const costUsd = round4(b.costUsd + (b.costRubExplicit > 0 ? b.costRubExplicit / rate : 0));
        const costRub = round2(b.costUsd * rate + b.costRubExplicit);
        return {
          agentId: b.agentId,
          agentKey: b.agentKey,
          name: b.name,
          model: b.model,
          doneCount,
          acceptedFirstTryCount,
          firstTryRatePct: doneCount > 0 ? Math.round((acceptedFirstTryCount / doneCount) * 100) : null,
          returnedCount: b.returnedIds.size,
          totalReturns: b.totalReturns,
          rejectedCount: b.rejectedIds.size,
          runsCount: b.runsCount,
          tokensIn: b.tokensIn,
          tokensOut: b.tokensOut,
          tokensCached: b.tokensCached,
          totalTokens: b.tokensIn + b.tokensOut + b.tokensCached,
          costUsd,
          costRub,
          taskIds: {
            all: sortedIds(b.allIds),
            done: sortedIds(b.doneIds),
            acceptedFirstTry: sortedIds(b.firstTryIds),
            returned: sortedIds(b.returnedIds),
            rejected: sortedIds(b.rejectedIds),
          },
        };
      })
      .filter((a) => a.doneCount > 0 || a.returnedCount > 0 || a.rejectedCount > 0 || a.runsCount > 0 || a.totalTokens > 0 || a.taskIds.all.length > 0)
      .sort((a, b) => b.doneCount - a.doneCount || b.totalTokens - a.totalTokens || a.name.localeCompare(b.name, 'ru'));

    const totalTokensIn = agents.reduce((s, a) => s + a.tokensIn, 0);
    const totalTokensOut = agents.reduce((s, a) => s + a.tokensOut, 0);
    const totalTokensCached = agents.reduce((s, a) => s + a.tokensCached, 0);
    const totalCostUsd = round4(agents.reduce((s, a) => s + a.costUsd, 0));
    const totalCostRub = round2(agents.reduce((s, a) => s + a.costRub, 0));
    const totalRunsCount = agents.reduce((s, a) => s + a.runsCount, 0);
    const totalDoneCount = totalDoneIds.size;
    const totalFirstTryCount = totalFirstTryIds.size;

    // 7. Сводка вклада агентов по релизам.
    let targetHeads: ReleaseHead[];
    if (selectedReleaseHead) {
      targetHeads = [selectedReleaseHead];
    } else if (projectId != null) {
      const prodMap = await visibleProductsOf(viewer, [projectId]);
      const prod = prodMap.get(projectId);
      const productIds = prod && prod.id !== projectId ? [projectId, prod.id] : [projectId];
      targetHeads = (await releaseHeads(viewer, { productIds })).slice(0, 12);
    } else {
      targetHeads = (await releaseHeads(viewer, 'all')).slice(0, 12);
    }

    const releases: ReleaseAgentContribution[] = [];
    if (targetHeads.length) {
      const comp = await compositionOf(targetHeads, acc);
      const recordIdsByRelease = new Map<number, Set<number>>();
      const allRelRecIds = new Set<number>();
      for (const c of comp) {
        const set = recordIdsByRelease.get(c.releaseId) ?? new Set<number>();
        set.add(c.recordId);
        recordIdsByRelease.set(c.releaseId, set);
        allRelRecIds.add(c.recordId);
      }

      const relRecList = [...allRelRecIds];
      const visibleRelTaskState = new Map<number, { closed: boolean; cancelled: boolean; agentTouched: boolean }>();
      const relUsageMap = new Map<number, { tIn: number; tOut: number; tCached: number; costUsd: number }>();

      if (relRecList.length) {
        const rParams: unknown[] = [acc, relRecList];
        const rScope = recordReadScopeSql(viewer, rParams, await readScopeForRecords(viewer, relRecList));

        const [relTasksRes, relUsageRes] = await Promise.all([
          pool.query<{ id: string; closed: boolean; cancelled: boolean; agentTouched: boolean }>(
            `SELECT r.id,
                    (NOT ${RECORD_OPEN_SQL}) AS closed,
                    (s.key = 'cancelled') AS cancelled,
                    (
                      EXISTS (
                        SELECT 1 FROM record_assignees ra
                          JOIN users u ON u.id = ra.user_id AND u.account_id = r.account_id AND u.kind = 'agent'
                         WHERE ra.record_id = r.id AND ra.role = 'assignee'
                      )
                      OR EXISTS (
                        SELECT 1 FROM record_agent_usage ua
                         WHERE ua.account_id = r.account_id AND ua.record_id = r.id
                      )
                    ) AS "agentTouched"
               FROM records r
               JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
               LEFT JOIN statuses s ON s.id = r.status_id
              WHERE r.account_id = $1
                AND r.id = ANY($2::bigint[])
                AND r.deleted_at IS NULL
                AND ${NOT_DUPLICATE_SQL}
                ${rScope}`,
            rParams,
          ),
          pool.query<{ recordId: string; model: string | null; tokensIn: string; tokensOut: string; tokensCached: string }>(
            `SELECT ua.record_id AS "recordId",
                    COALESCE(NULLIF(btrim(ua.model), ''), a.agent_model) AS model,
                    SUM(ua.tokens_in)::bigint AS "tokensIn",
                    SUM(ua.tokens_out)::bigint AS "tokensOut",
                    SUM(ua.tokens_cached)::bigint AS "tokensCached"
               FROM record_agent_usage ua
               JOIN users a ON a.id = ua.agent_id AND a.account_id = ua.account_id
              WHERE ua.account_id = $1 AND ua.record_id = ANY($2::bigint[])
              GROUP BY ua.record_id, COALESCE(NULLIF(btrim(ua.model), ''), a.agent_model)`,
            [acc, relRecList],
          ),
        ]);

        for (const rt of relTasksRes.rows) {
          visibleRelTaskState.set(Number(rt.id), {
            closed: Boolean(rt.closed),
            cancelled: Boolean(rt.cancelled),
            agentTouched: Boolean(rt.agentTouched),
          });
        }
        for (const ru of relUsageRes.rows) {
          const rid = Number(ru.recordId);
          if (!visibleRelTaskState.has(rid)) continue;
          const tIn = Number(ru.tokensIn ?? 0);
          const tOut = Number(ru.tokensOut ?? 0);
          const tCached = Number(ru.tokensCached ?? 0);
          const cur = relUsageMap.get(rid) ?? { tIn: 0, tOut: 0, tCached: 0, costUsd: 0 };
          cur.tIn += tIn;
          cur.tOut += tOut;
          cur.tCached += tCached;
          cur.costUsd += estimateTokenCostUsd(tIn, tOut, tCached, ru.model);
          relUsageMap.set(rid, cur);
        }
      }

      for (const h of targetHeads) {
        const ids = recordIdsByRelease.get(h.id) ?? new Set<number>();
        let totalTasks = 0;
        let doneTasks = 0;
        const agentDoneIds: number[] = [];
        const allAgentIds: number[] = [];
        let rIn = 0;
        let rOut = 0;
        let rCached = 0;
        let rUsd = 0;

        for (const rid of ids) {
          const st = visibleRelTaskState.get(rid);
          if (!st || st.cancelled) continue;
          totalTasks += 1;
          if (st.closed) doneTasks += 1;
          if (st.agentTouched) {
            allAgentIds.push(rid);
            if (st.closed) agentDoneIds.push(rid);
          }
          const u = relUsageMap.get(rid);
          if (u) {
            rIn += u.tIn;
            rOut += u.tOut;
            rCached += u.tCached;
            rUsd += u.costUsd;
          }
        }

        const totalTokens = rIn + rOut + rCached;
        const denom = doneTasks > 0 ? doneTasks : totalTasks;
        const numer = doneTasks > 0 ? agentDoneIds.length : allAgentIds.length;
        const contribution: ReleaseAgentContribution = {
          releaseId: h.id,
          boardId: h.boardId,
          name: h.name,
          version: h.version,
          totalTasks,
          doneTasks,
          agentDoneTasks: agentDoneIds.length,
          agentTaskCount: allAgentIds.length,
          agentSharePct: denom > 0 ? Math.round((numer / denom) * 100) : 0,
          tokensIn: rIn,
          tokensOut: rOut,
          tokensCached: rCached,
          totalTokens,
          costUsd: round4(rUsd),
          costRub: round2(rUsd * rate),
          agentTaskIds: agentDoneIds.sort((a, b) => a - b),
          allAgentTaskIds: allAgentIds.sort((a, b) => a - b),
        };
        if (selectedReleaseHead || contribution.agentTaskCount > 0 || contribution.totalTokens > 0) {
          releases.push(contribution);
        }
      }
    }

    const releaseSummary = selectedReleaseHead
      ? releases.find((r) => r.releaseId === selectedReleaseHead.id) ?? null
      : null;

    return {
      filters: {
        projectId,
        releaseId,
        from: fromIso,
        to: toIso,
      },
      usdToRub: rate,
      totals: {
        doneCount: totalDoneCount,
        acceptedFirstTryCount: totalFirstTryCount,
        firstTryRatePct: totalDoneCount > 0 ? Math.round((totalFirstTryCount / totalDoneCount) * 100) : null,
        returnedCount: totalReturnedIds.size,
        totalReturns,
        rejectedCount: totalRejectedIds.size,
        runsCount: totalRunsCount,
        tokensIn: totalTokensIn,
        tokensOut: totalTokensOut,
        tokensCached: totalTokensCached,
        totalTokens: totalTokensIn + totalTokensOut + totalTokensCached,
        costUsd: totalCostUsd,
        costRub: totalCostRub,
        taskIds: {
          all: sortedIds(totalAllIds),
          done: sortedIds(totalDoneIds),
          acceptedFirstTry: sortedIds(totalFirstTryIds),
          returned: sortedIds(totalReturnedIds),
          rejected: sortedIds(totalRejectedIds),
        },
      },
      agents,
      releaseSummary,
      releases,
    };
  });
}
