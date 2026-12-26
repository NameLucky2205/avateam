// Сервис «Входящие разработки» (intake/triage): список, подсказки дублей,
// принять, отложить (до даты / до ответа автора), отклонить с причиной + закрытие
// GitLab issue, склейка дубля с переносом вложений, наблюдателей и ссылок (GitLab #354, #157).

import { intlLocale, normalizeTaskSeverity, t } from '@avateam/shared';
import { assertAssignableUsers } from '../assignee-validation.js';
import { pool } from '../db.js';
import { assertMayHandleTicket } from '../helpdesk/rights.js';
import { openWaitingTicketExistsSql, waitingTicketCountsForTasks } from '../helpdesk/dev-feedback.js';
import { gitLabWriteAccess, type NormalizedSeverity } from '../integrations/gitlab-issue.js';
import { accountId } from '../metamodel.js';
import { RECORD_OPEN_SQL } from '../record-open.js';
import {
  addAssignee,
  addComment,
  getRecord,
  recordReadScopeSql,
  updateRecordWithoutResult,
  type Viewer,
} from '../records.js';
import { assigneesOfMany, type RecordAssignee } from '../records/assignees.js';
import { displayNameSql } from '../user-name.js';
import { assertBoardAccess, assertColumnAccess, moveRecord } from './boards.js';
import { assertCanTriageRecord, httpError, MAX_INTAKE_REASON_LEN } from './intake-common.js';
import { authorKindOf, labelsOf, loadAgentStats, type IntakeAgentStat, type IntakeAuthorKind } from './intake-authors.js';
import { LIST_MIN_SIMILARITY_PCT, createDuplicateFinder, findDuplicateCandidates } from './intake-similarity.js';
import type { ReadScope } from './project-access.js';

export { mergeDuplicateIntakeRecord, type MergeDuplicateInput } from './intake-merge.js';
export { rejectableIntakeIds, rejectIntakeRecord, restoreIntakeRecord, type RejectIntakeInput } from './intake-reject.js';

export type IntakeState = 'open' | 'snoozed' | 'accepted' | 'rejected' | 'duplicate';
export type IntakeTab = 'open' | 'snoozed' | 'rejected';
export type { IntakeAgentStat, IntakeAuthorKind } from './intake-authors.js';

export interface IntakeDuplicateHint {
  id: number;
  title: string;
  statusKey: string | null;
  projectId: number | null;
  projectName: string | null;
  similarityPct: number;
}

export interface IntakeItem {
  id: number;
  title: string;
  statusKey: string | null;
  projectId: number | null;
  projectName: string | null;
  priority: number | null;
  severity: string | null;
  area: string | null;
  module: string | null;
  assignees: RecordAssignee[];
  gitIssueUrl: string | null;
  gitRepoPath: string | null;
  gitIssueIid: number | null;
  intakeState: IntakeState;
  snoozedUntil: string | null;
  waitAuthorReply: boolean;
  createdAt: string;
  duplicateHints: IntakeDuplicateHint[];
  authorId: number | null;
  authorName: string | null;
  authorKind: IntakeAuthorKind;
  /** Метки задачи GitLab (тип, модуль и прочие) — как пришли. */
  labels: string[];
  /** Начало описания задачи простым текстом. */
  excerpt: string | null;
  /** Только у отклонённых: причина, итог, кто и когда разобрал. */
  rejectReason: string | null;
  /** Причина из перечня; null — прежнее отклонение со свободным текстом. */
  rejectCode: string | null;
  resolution: string | null;
  triagedAt: string | null;
  triagedByName: string | null;
  /** Закрыл ли ERP задачу GitLab при отклонении; null — не записано. */
  gitlabClosed: boolean | null;
  /** Состояние задачи GitLab по последнему событию оттуда: opened или closed. */
  gitlabState: string | null;
  /** Сколько открытых обращений клиентов ждут эту задачу (GitLab #417). */
  waitingTicketCount: number;
}

export interface IntakeListResult {
  tab: IntakeTab;
  items: IntakeItem[];
  /** rejectedRecent — отклонено за последние 30 дней. */
  counts: { open: number; snoozed: number; rejected: number; rejectedRecent: number };
  /** Может ли сервер менять задачи GitLab; иначе reason говорит, почему нет. */
  gitlab: { available: boolean; reason: string | null };
  /** По id агента-автора; только для агентов, чьи задачи есть в ответе. */
  agentStats: Record<number, IntakeAgentStat>;
}

export interface AcceptIntakeInput {
  boardId?: number;
  columnId?: number;
  priority?: 1 | 2 | 3;
  severity?: string;
  area?: string;
  module?: string;
  assigneeId?: number;
  reason?: string;
}

export interface SnoozeIntakeInput {
  snoozedUntil?: string | null;
  waitAuthorReply?: boolean;
  reason?: string;
}

const DEFAULT_INTAKE_LIMIT = 50;
const MAX_INTAKE_LIMIT = 200;
const DUPLICATE_POOL_LIMIT = 400;
const MAX_REASON_LEN = MAX_INTAKE_REASON_LEN;
const MAX_FIELD_LEN = 120;

const SEVERITY_NORMALIZE: Readonly<Record<string, { severity: NormalizedSeverity; priority: 1 | 2 | 3 }>> = {
  critical: { severity: 'critical', priority: 1 },
  p0: { severity: 'critical', priority: 1 },
  high: { severity: 'high', priority: 1 },
  p1: { severity: 'high', priority: 1 },
  medium: { severity: 'medium', priority: 2 },
  p2: { severity: 'medium', priority: 2 },
  low: { severity: 'low', priority: 3 },
  p3: { severity: 'low', priority: 3 },
};

function normalizeSeverityInput(raw: string | undefined): { severity: NormalizedSeverity; priority: 1 | 2 | 3 } | undefined {
  if (raw === undefined) return undefined;
  const key = raw.trim().toLowerCase();
  if (!key) return undefined;
  const mapped = SEVERITY_NORMALIZE[key];
  if (!mapped) {
    throw httpError(400, 'Поле severity должно быть одним из: critical, high, medium, low, P0–P3');
  }
  return mapped;
}

function parsePriorityCell(raw: string | null): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 && n <= 3 ? n : null;
}

/** Найти подходящую колонку доски (приоритетно backlog, иначе первая по порядку). */
async function resolveBoardColumn(
  boardId: number | undefined,
  columnId: number | undefined,
  viewer: Viewer,
): Promise<number | undefined> {
  if (columnId !== undefined) {
    const colBoardId = await assertColumnAccess(columnId, viewer);
    if (boardId !== undefined && Number(colBoardId) !== boardId) {
      throw httpError(400, 'Указанная колонка не принадлежит указанной доске');
    }
    return columnId;
  }
  if (boardId === undefined) return undefined;

  await assertBoardAccess(boardId, viewer);
  const col = (await pool.query<{ id: number }>(
    `SELECT id FROM board_columns
      WHERE board_id = $1
      ORDER BY (CASE WHEN stage = 'backlog' THEN 0 ELSE 1 END), position, id
      LIMIT 1`,
    [boardId],
  )).rows[0];
  if (!col) throw httpError(404, 'У выбранной доски нет колонок');
  return Number(col.id);
}

async function bottomRankFor(columnId: number): Promise<number> {
  const row = (await pool.query<{ maxRank: number }>(
    'SELECT COALESCE(MAX(sort_rank), 0) AS "maxRank" FROM record_locations WHERE column_id = $1',
    [columnId],
  )).rows[0];
  return Number(row?.maxRank ?? 0) + 1;
}

/** Автоматически вернуть во входящие задачи, у которых истёк срок откладывания. */
export async function wakeExpiredSnoozes(acc: number): Promise<number> {
  const { rowCount } = await pool.query(
    `UPDATE dev_intake_state
        SET state = 'open',
            snoozed_until = NULL,
            updated_at = now()
      WHERE account_id = $1
        AND state = 'snoozed'
        AND snoozed_until IS NOT NULL
        AND snoozed_until <= now()`,
    [acc],
  );
  return rowCount ?? 0;
}

/** Задача ждёт разбора. Алиасы: r — запись, dis — LEFT JOIN dev_intake_state. */
export const OPEN_INTAKE_PREDICATE_SQL = `(
  dis.state = 'open'
  OR (
    dis.record_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM record_locations rl WHERE rl.record_id = r.id)
    AND (
      EXISTS (
        SELECT 1 FROM git_issue_links gil_any
         WHERE gil_any.account_id = r.account_id AND gil_any.record_id = r.id
      )
      OR (
        COALESCE((r.data->>'_dev')::boolean, false) = true
        AND (
          NULLIF(btrim(COALESCE(r.data->>'priority', '')), '') IS NULL
          OR NULLIF(btrim(COALESCE(r.data->>'severity', '')), '') IS NULL
          OR NULLIF(btrim(COALESCE(r.data->>'area', r.data->>'module', '')), '') IS NULL
          OR NOT EXISTS (
            SELECT 1 FROM record_assignees ra
             WHERE ra.record_id = r.id AND ra.role = 'assignee'
          )
        )
      )
    )
  )
)`;

interface CandidatePoolRow {
  id: number | string;
  title: string;
  statusKey: string | null;
  projectId: number | string | null;
  projectName: string | null;
}

async function loadOpenTaskPool(
  acc: number,
  viewer: Viewer,
  projectId?: number,
): Promise<Array<{ id: number; title: string; statusKey: string | null; projectId: number | null; projectName: string | null }>> {
  const params: unknown[] = [acc, DUPLICATE_POOL_LIMIT];
  const scope = recordReadScopeSql(viewer, params);
  const projectOrder = projectId ? `CASE WHEN r.project_id = $${params.push(projectId)} THEN 0 ELSE 1 END,` : '';
  const { rows } = await pool.query<CandidatePoolRow>(
    `SELECT r.id, r.title,
            s.key AS "statusKey",
            r.project_id AS "projectId",
            proj.title AS "projectName"
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
       LEFT JOIN records proj ON proj.id = r.project_id
      WHERE r.account_id = $1
        AND ot.key = 'task'
        AND r.deleted_at IS NULL
        AND r.delete_requested_at IS NULL
        AND ${RECORD_OPEN_SQL}
        ${scope}
      ORDER BY ${projectOrder} r.created_at DESC, r.id DESC
      LIMIT $2`,
    params,
  );
  return rows.map((r) => ({
    id: Number(r.id),
    title: r.title,
    statusKey: r.statusKey ?? null,
    projectId: r.projectId == null ? null : Number(r.projectId),
    projectName: r.projectName ?? null,
  }));
}

interface IntakeQueryRow {
  id: number | string;
  title: string;
  statusKey: string | null;
  projectId: number | string | null;
  projectName: string | null;
  priority: string | null;
  severity: string | null;
  area: string | null;
  module: string | null;
  gitIssueUrl: string | null;
  gitRepoPath: string | null;
  gitIssueIid: number | string | null;
  intakeState: IntakeState | null;
  snoozedUntil: string | null;
  waitAuthorReply: boolean | null;
  createdAt: string;
  authorId: number | string | null;
  authorName: string | null;
  authorUserKind: string | null;
  authorLogin: string | null;
  labels: unknown;
  excerpt: string | null;
  rejectReason: string | null;
  rejectCode: string | null;
  resolution: string | null;
  triagedAt: string | null;
  triagedByName: string | null;
  gitlabClosed: boolean | null;
  gitlabState: string | null;
}

const EXCERPT_LEN = 600;

/**
 * Сколько входящих проекта ждут разбора — то же условие, что у счётчика «Активные» в списке.
 * visibility — списки readScopeOf, уже посчитанные для очереди: второй раз закрытые проекты не обходим.
 */
export async function countOpenIntake(acc: number, projectId: number, viewer: Viewer, visibility: ReadScope): Promise<number> {
  const params: unknown[] = [acc, projectId];
  const scope = recordReadScopeSql(viewer, params, visibility);
  const { rows } = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
       LEFT JOIN statuses s ON s.id = r.status_id
       LEFT JOIN dev_intake_state dis ON dis.record_id = r.id AND dis.account_id = r.account_id
      WHERE r.account_id = $1 AND r.project_id = $2 AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
        AND ${RECORD_OPEN_SQL} AND ${OPEN_INTAKE_PREDICATE_SQL} ${scope}`, params);
  return rows[0]?.n ?? 0;
}

/** Список входящих разработки (`tab=open|snoozed|rejected`) с подсказками возможных дублей. */
export async function listDevIntake(
  opts: { tab?: IntakeTab; projectId?: number; projectIds?: readonly number[]; limit?: number; hasWaitingTickets?: boolean },
  viewer: Viewer,
): Promise<IntakeListResult> {
  const tab: IntakeTab = opts.tab === 'snoozed' || opts.tab === 'rejected' ? opts.tab : 'open';
  const limit = Math.max(1, Math.min(MAX_INTAKE_LIMIT, Math.trunc(opts.limit ?? DEFAULT_INTAKE_LIMIT)));
  const projectId = opts.projectId && opts.projectId > 0 ? Math.trunc(opts.projectId) : undefined;
  // Продукт — набор проектов: счётчики и список сужаются одинаково, иначе чипы расходятся.
  const projectIds = opts.projectIds?.map((id) => Math.trunc(id)).filter((id) => id > 0);
  const projectSql = (params: unknown[]): string => [
    projectId !== undefined ? `AND r.project_id = $${params.push(projectId)}` : '',
    projectIds ? `AND r.project_id = ANY($${params.push(projectIds)}::bigint[])` : '',
  ].join(' ');
  const acc = await accountId();

  // Сначала пробуждаем просроченные отложения, чтобы они сразу попали в «Активные».
  await wakeExpiredSnoozes(acc);

  const countParams: unknown[] = [acc];
  const countScope = recordReadScopeSql(viewer, countParams);
  const countProjectFilter = projectSql(countParams);

  const countsRow = (await pool.query<{ openCount: number | string; snoozedCount: number | string }>(
    `SELECT
       COUNT(*) FILTER (WHERE ${OPEN_INTAKE_PREDICATE_SQL})::int AS "openCount",
       COUNT(*) FILTER (WHERE dis.state = 'snoozed')::int AS "snoozedCount"
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
       LEFT JOIN dev_intake_state dis ON dis.record_id = r.id AND dis.account_id = r.account_id
      WHERE r.account_id = $1
        AND ot.key = 'task'
        AND r.deleted_at IS NULL
        AND r.delete_requested_at IS NULL
        AND ${RECORD_OPEN_SQL}
        ${countProjectFilter}
        ${countScope}`,
    countParams,
  )).rows[0];

  // Отклонённые закрыты, поэтому считаются отдельно — от таблицы разбора, а не от открытых задач.
  const rejectedParams: unknown[] = [acc];
  const rejectedScope = recordReadScopeSql(viewer, rejectedParams);
  const rejectedProjectFilter = projectSql(rejectedParams);
  const rejectedRow = (await pool.query<{ rejectedCount: number | string; recentCount: number | string }>(
    `SELECT COUNT(*)::int AS "rejectedCount",
            COUNT(*) FILTER (WHERE dis.triaged_at > now() - interval '30 days')::int AS "recentCount"
       FROM dev_intake_state dis
       JOIN records r ON r.id = dis.record_id AND r.account_id = dis.account_id
      WHERE dis.account_id = $1
        AND dis.state = 'rejected'
        AND r.deleted_at IS NULL
        AND r.delete_requested_at IS NULL
        ${rejectedProjectFilter}
        ${rejectedScope}`,
    rejectedParams,
  )).rows[0];

  const params: unknown[] = [acc, limit];
  const scope = recordReadScopeSql(viewer, params);
  const projectFilter = projectSql(params);
  const waitingTicketsFilter = opts.hasWaitingTickets ? `AND ${openWaitingTicketExistsSql('r', '$1')}` : '';
  const tabPredicate = tab === 'rejected'
    ? `dis.state = 'rejected'`
    : `${RECORD_OPEN_SQL} AND ${tab === 'snoozed' ? `dis.state = 'snoozed'` : OPEN_INTAKE_PREDICATE_SQL}`;
  const tabOrder = tab === 'rejected'
    ? 'dis.triaged_at DESC NULLS LAST, '
    : tab === 'snoozed' ? 'dis.snoozed_until ASC NULLS LAST, ' : '';

  const { rows } = await pool.query<IntakeQueryRow>(
    `SELECT r.id,
            r.title,
            s.key AS "statusKey",
            r.project_id AS "projectId",
            proj.title AS "projectName",
            NULLIF(btrim(COALESCE(r.data->>'priority', '')), '') AS priority,
            NULLIF(btrim(COALESCE(r.data->>'severity', '')), '') AS severity,
            NULLIF(btrim(COALESCE(r.data->>'area', '')), '') AS area,
            NULLIF(btrim(COALESCE(r.data->>'module', '')), '') AS module,
            gil.web_url AS "gitIssueUrl",
            gil.repo_path AS "gitRepoPath",
            gil.issue_iid AS "gitIssueIid",
            COALESCE(dis.state, 'open') AS "intakeState",
            dis.snoozed_until AS "snoozedUntil",
            COALESCE(dis.wait_author_reply, false) AS "waitAuthorReply",
            r.created_at AS "createdAt",
            r.author_id AS "authorId",
            ${displayNameSql('au')} AS "authorName",
            au.kind AS "authorUserKind",
            au.login AS "authorLogin",
            r.data->'_gitlabIssue'->'labels' AS labels,
            NULLIF(btrim(left(COALESCE(rp.plain, ''), ${EXCERPT_LEN})), '') AS excerpt,
            dis.reject_reason AS "rejectReason",
            dis.reject_code AS "rejectCode",
            dis.resolution AS resolution,
            dis.triaged_at AS "triagedAt",
            ${displayNameSql('tu')} AS "triagedByName",
            dis.gitlab_closed AS "gitlabClosed",
            r.data->'_gitlabIssue'->>'state' AS "gitlabState"
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
       LEFT JOIN records proj ON proj.id = r.project_id
       LEFT JOIN users au ON au.id = r.author_id AND au.account_id = r.account_id
       LEFT JOIN record_pages rp ON rp.record_id = r.id AND rp.account_id = r.account_id
       LEFT JOIN dev_intake_state dis ON dis.record_id = r.id AND dis.account_id = r.account_id
       LEFT JOIN users tu ON tu.id = dis.triaged_by AND tu.account_id = r.account_id
       LEFT JOIN LATERAL (
         SELECT l.web_url, l.repo_path, l.issue_iid
           FROM git_issue_links l
          WHERE l.account_id = r.account_id AND l.record_id = r.id
          ORDER BY l.id DESC
          LIMIT 1
       ) gil ON true
      WHERE r.account_id = $1
        AND ot.key = 'task'
        AND r.deleted_at IS NULL
        AND r.delete_requested_at IS NULL
        AND ${tabPredicate}
        ${projectFilter}
        ${waitingTicketsFilter}
        ${scope}
      ORDER BY ${tabOrder}r.created_at DESC, r.id DESC
      LIMIT $2`,
    params,
  );

  const ids = rows.map((r) => Number(r.id));
  const agentIds = [...new Set(rows
    .filter((r) => r.authorId != null && authorKindOf(r) === 'agent')
    .map((r) => Number(r.authorId)))];
  const [assigneesMap, candidatePool, agentStats, waitingTicketCounts] = await Promise.all([
    assigneesOfMany(ids),
    // У отклонённых дубли не ищем: задача закрыта, склеивать её не с чем.
    rows.length > 0 && tab !== 'rejected' ? loadOpenTaskPool(acc, viewer, projectId) : Promise.resolve([]),
    loadAgentStats(acc, agentIds, viewer),
    waitingTicketCountsForTasks(acc, ids),
  ]);

  const findDuplicates = createDuplicateFinder(candidatePool);
  const items: IntakeItem[] = rows.map((row) => {
    const id = Number(row.id);
    const hints = findDuplicates({ id, title: row.title }, {
      minPct: LIST_MIN_SIMILARITY_PCT,
      limit: 3,
    }).map(({ item, similarityPct }) => ({
      id: item.id,
      title: item.title,
      statusKey: item.statusKey,
      projectId: item.projectId,
      projectName: item.projectName,
      similarityPct,
    }));

    return {
      id,
      title: row.title,
      statusKey: row.statusKey ?? null,
      projectId: row.projectId == null ? null : Number(row.projectId),
      projectName: row.projectName ?? null,
      priority: parsePriorityCell(row.priority),
      severity: row.severity ? SEVERITY_NORMALIZE[row.severity.toLowerCase()]?.severity ?? row.severity : null,
      area: row.area ?? null,
      module: row.module ?? null,
      assignees: assigneesMap.get(id) ?? [],
      gitIssueUrl: row.gitIssueUrl ?? null,
      gitRepoPath: row.gitRepoPath ?? null,
      gitIssueIid: row.gitIssueIid == null ? null : Number(row.gitIssueIid),
      intakeState: (row.intakeState ?? 'open') as IntakeState,
      snoozedUntil: row.snoozedUntil ? new Date(row.snoozedUntil).toISOString() : null,
      waitAuthorReply: Boolean(row.waitAuthorReply),
      createdAt: new Date(row.createdAt).toISOString(),
      duplicateHints: hints,
      authorId: row.authorId == null ? null : Number(row.authorId),
      authorName: row.authorName ?? null,
      authorKind: authorKindOf(row),
      labels: labelsOf(row.labels),
      excerpt: row.excerpt ?? null,
      rejectReason: row.rejectReason ?? null,
      rejectCode: row.rejectCode ?? null,
      resolution: row.resolution ?? null,
      triagedAt: row.triagedAt ? new Date(row.triagedAt).toISOString() : null,
      triagedByName: row.triagedByName ?? null,
      gitlabClosed: row.gitlabClosed ?? null,
      gitlabState: row.gitlabState ?? null,
      waitingTicketCount: waitingTicketCounts.get(id) ?? 0,
    };
  });

  return {
    tab,
    items,
    counts: {
      open: Number(countsRow?.openCount ?? 0),
      snoozed: Number(countsRow?.snoozedCount ?? 0),
      rejected: Number(rejectedRow?.rejectedCount ?? 0),
      rejectedRecent: Number(rejectedRow?.recentCount ?? 0),
    },
    gitlab: gitLabWriteAccess(),
    agentStats,
  };
}

/** Подобрать топ-5 возможных дублей для конкретной задачи (с соблюдением recordReadScopeSql). */
export async function listIntakeDuplicates(
  recordId: number,
  viewer: Viewer,
): Promise<IntakeDuplicateHint[]> {
  const record = await getRecord(recordId, viewer);
  if (!record) throw httpError(404, 'Запись не найдена');
  const acc = await accountId();
  const poolRows = await loadOpenTaskPool(acc, viewer, record.projectId ?? undefined);
  return findDuplicateCandidates({ id: recordId, title: record.title }, poolRows, {
    minPct: 35,
    limit: 5,
  }).map(({ item, similarityPct }) => ({
    id: item.id,
    title: item.title,
    statusKey: item.statusKey,
    projectId: item.projectId,
    projectName: item.projectName,
    similarityPct,
  }));
}

/** Принять задачу из входящих: атрибуты, исполнитель, размещение на доске, комментарий. */
export async function acceptIntakeRecord(
  recordId: number,
  input: AcceptIntakeInput,
  viewer: Viewer,
): Promise<{
  ok: true;
  recordId: number;
  state: 'accepted';
  columnId: number | null;
  priority: number | null;
  severity: string | null;
  area: string | null;
  module: string | null;
  assigneeId: number | null;
}> {
  const record = await assertCanTriageRecord(recordId, viewer);
  const placeOnBoard = input.columnId !== undefined || input.boardId !== undefined;
  // Проверяем до правки полей и назначения нового исполнителя в том же запросе.
  if (placeOnBoard && record.objectTypeKey === 'ticket') await assertMayHandleTicket(recordId, viewer);
  const acc = await accountId();

  const parsedSeverity = normalizeSeverityInput(input.severity);
  const area = input.area?.trim().slice(0, MAX_FIELD_LEN) || undefined;
  const moduleName = input.module?.trim().slice(0, MAX_FIELD_LEN) || undefined;
  const reason = input.reason?.trim().slice(0, MAX_REASON_LEN) || undefined;

  const dataPatch: Record<string, unknown> = {};
  const details: string[] = [];

  const effectivePriority = input.priority ?? parsedSeverity?.priority;
  if (effectivePriority !== undefined) {
    dataPatch.priority = effectivePriority;
    details.push(`приоритет: ${effectivePriority}`);
  }
  if (parsedSeverity) {
    dataPatch.severity = normalizeTaskSeverity(parsedSeverity.severity);
    details.push(`критичность: ${parsedSeverity.severity}`);
  }
  if (area) {
    dataPatch.area = area;
    if (!moduleName) dataPatch.module = area;
    details.push(`область: ${area}`);
  }
  if (moduleName) {
    dataPatch.module = moduleName;
    details.push(`модуль: ${moduleName}`);
  }

  // При отказе в назначении не оставляем частичные изменения полей задачи.
  if (input.assigneeId !== undefined) await assertAssignableUsers(acc, [input.assigneeId]);

  if (Object.keys(dataPatch).length > 0) {
    await updateRecordWithoutResult(recordId, { data: dataPatch }, viewer.userId);
  }

  if (input.assigneeId !== undefined) {
    await addAssignee(recordId, input.assigneeId, 'assignee', viewer.userId);
    details.push(`исполнитель: #${input.assigneeId}`);
  }

  let placedColumnId: number | null = null;
  if (placeOnBoard) {
    const targetColId = await resolveBoardColumn(input.boardId, input.columnId, viewer);
    if (targetColId !== undefined) {
      const rank = await bottomRankFor(targetColId);
      await moveRecord(recordId, targetColId, viewer.userId, rank, undefined, viewer);
      placedColumnId = targetColId;
      details.push(`колонка доски: #${targetColId}`);
    }
  }

  await pool.query(
    `INSERT INTO dev_intake_state (
       record_id, account_id, state, snoozed_until, wait_author_reply,
       triaged_by, triaged_at, updated_at
     )
     VALUES ($1, $2, 'accepted', NULL, FALSE, $3, now(), now())
     ON CONFLICT (record_id) DO UPDATE
       SET state = 'accepted',
           snoozed_until = NULL,
           wait_author_reply = FALSE,
           triaged_by = EXCLUDED.triaged_by,
           triaged_at = now(),
           updated_at = now()`,
    [recordId, acc, viewer.userId],
  );

  const suffix = details.length ? ` (${details.join(', ')})` : '';
  const commentText = reason
    ? `Принято из входящих${suffix}: ${reason}`
    : `Принято из входящих${suffix}`;
  await addComment(recordId, commentText, viewer.userId, { viewer });

  return {
    ok: true,
    recordId,
    state: 'accepted',
    columnId: placedColumnId,
    priority: effectivePriority ?? null,
    severity: parsedSeverity?.severity ?? null,
    area: area ?? null,
    module: moduleName ?? area ?? null,
    assigneeId: input.assigneeId ?? null,
  };
}

function parseSnoozedUntil(raw: string | null | undefined): Date | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T09:00:00.000Z` : trimmed;
  const dt = new Date(normalized);
  if (Number.isNaN(dt.getTime())) {
    throw httpError(400, 'Некорректная дата откладывания (нужен формат ISO, например 2026-12-20)');
  }
  return dt;
}

/** Отложить задачу до указанной даты и/или до ответа автора. */
export async function snoozeIntakeRecord(
  recordId: number,
  input: SnoozeIntakeInput,
  viewer: Viewer,
): Promise<{
  ok: true;
  recordId: number;
  state: 'snoozed';
  snoozedUntil: string | null;
  waitAuthorReply: boolean;
}> {
  const snoozedDate = parseSnoozedUntil(input.snoozedUntil);
  const waitAuthorReply = input.waitAuthorReply === true;
  if (!snoozedDate && !waitAuthorReply) {
    throw httpError(400, 'Укажите дату откладывания (snoozedUntil) или включите «До ответа автора» (waitAuthorReply)');
  }

  await assertCanTriageRecord(recordId, viewer);
  const acc = await accountId();
  const reason = input.reason?.trim().slice(0, MAX_REASON_LEN) || undefined;

  await pool.query(
    `INSERT INTO dev_intake_state (
       record_id, account_id, state, snoozed_until, wait_author_reply,
       triaged_by, triaged_at, updated_at
     )
     VALUES ($1, $2, 'snoozed', $3, $4, $5, now(), now())
     ON CONFLICT (record_id) DO UPDATE
       SET state = 'snoozed',
           snoozed_until = EXCLUDED.snoozed_until,
           wait_author_reply = EXCLUDED.wait_author_reply,
           triaged_by = EXCLUDED.triaged_by,
           triaged_at = now(),
           updated_at = now()`,
    [recordId, acc, snoozedDate ? snoozedDate.toISOString() : null, waitAuthorReply, viewer.userId],
  );

  const dateLabel = snoozedDate
    ? snoozedDate.toLocaleDateString(intlLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' })
    : null;
  let baseText: string;
  if (dateLabel && waitAuthorReply) {
    baseText = t('Отложено до {date} и до ответа автора', { date: dateLabel });
  } else if (dateLabel) {
    baseText = t('Отложено до {date}', { date: dateLabel });
  } else {
    baseText = t('Отложено до ответа автора');
  }
  await addComment(recordId, reason ? `${baseText}: ${reason}` : baseText, viewer.userId, { viewer });

  return {
    ok: true,
    recordId,
    state: 'snoozed',
    snoozedUntil: snoozedDate ? snoozedDate.toISOString() : null,
    waitAuthorReply,
  };
}
