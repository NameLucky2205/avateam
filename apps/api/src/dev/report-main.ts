// Экран «Отчёты» (GitLab #396): скорость и возвраты по спринтам, прогноз релиза, время на
// каждом шаге пути и узкое место — вместе с номерами задач, по которым посчитано каждое число.
//
// Задачи читаются одним отбором с правами смотрящего, дальше всё считает report-main-rules.ts.
// Поэтому число на экране и список под ним разойтись не могут, а запросов всегда одинаковое
// число. Ответ верен только для того, кто спрашивал: в общий кеш его класть нельзя.
import { isTaskReturnReason, TASK_RETURN_REASONS, type TaskReturnReason } from '@avateam/shared';
import type pg from 'pg';
import { pool, tx } from '../db.js';
import { deliveriesOf } from '../git/deployments.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { visibleDataSql } from '../permissions.js';
import { TASK_PROJECT_SQL } from '../project-progress.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { mainPlaceSql } from './backlog-sql.js';
import { normalizeSprintSummary } from './board-sprints-types.js';
import { estimateSql } from './estimate-sql.js';
import {
  buildWeekScale, computeObservedHistoryWeeks, FORECAST_HISTORY_WEEKS, MIN_FORECAST_HISTORY_WEEKS, runMonteCarloForecast,
} from './forecast-math.js';
import { OPEN_INTAKE_PREDICATE_SQL } from './intake.js';
import { compositionOf, readReleases, type ProductRelease } from './product-releases.js';
import { productsOfProjects, projectsOfProduct } from './products.js';
import { assertProjectAccess, readScopeForRecords, readScopeOf, type ReadScope } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import {
  averageValue, bottleneckOf, cycleTime, dayStart, doneAtOf, paceOf, pathStep, periodValue, RETURNS_GOAL, speedUnit, stageOf,
  STEP_KEYS, weekWindows, type CycleTime, type FlowTask, type PathStep, type SpeedUnit, type StageEvent, type StepKey, type Window,
} from './report-main-rules.js';
import { CLOSED_BY_PEOPLE_SQL } from './release-forecast.js';
import { isMeetingSql, reportSliceSql, type ReportFilter, type ReportSlice } from './report-slice.js';
import { RETURN_TRANSITION_SQL } from './sprint-facts.js';
import { visibleProjectsAmong, visibleProjectTitles } from './visible-projects.js';

const DAY_MS = 86_400_000;
/** Время на шагах считаем не меньше чем за столько дней: по одному короткому спринту среднее случайно. */
const MIN_PATH_DAYS = 28;
/** Сколько задач за раз отдаёт список под числом. */
export const REPORT_TASKS_LIMIT = 2000;

export interface ReportPeriod {
  key: string;
  /** Название спринта; у недели — null, её называют датами. */
  name: string | null;
  startsOn: string | null;
  endsOn: string | null;
  state: 'closed' | 'active';
  /** Скорость в очках или задачах (speed.unit); внешнему участнику её не показываем — null. */
  value: number | null;
  doneIds: number[];
  returns: number;
  returnedIds: number[];
  deliveredIds: number[];
}

export interface ReportRelease {
  id: number;
  boardId: number;
  name: string;
  version: string | null;
  endsOn: string | null;
  productName: string;
  /** Открытые задачи релиза, видимые человеку и попавшие в срез. */
  remainingIds: number[];
  total: number;
  p50: string | null;
  p85: string | null;
  p95: string | null;
  /** С каким шансом успеем к сроку, %; null — срока нет или истории мало. */
  chancePct: number | null;
  weeklyThroughput: number;
  historyWeeks: number;
  minWeeks: number;
}

export interface ReportMain {
  /** По спринтам проекта, а если их нет или экран открыт над проектами — по неделям. */
  mode: 'sprints' | 'weeks';
  slice: ReportSlice;
  discipline: string | null;
  periods: ReportPeriod[];
  speed: {
    unit: SpeedUnit;
    /** Есть ли оценки у сделанного: у всех спринтов, у части, ни у одного. */
    estimated: 'all' | 'some' | 'none';
    average: number | null;
    averageOver: number;
    previousAverage: number | null;
    previousOver: number;
    /** Чем закончится идущий спринт по обычному темпу. */
    pace: number | null;
  } | null;
  returns: {
    goal: number;
    total: number;
    ids: number[];
    top: { id: number; key: string; count: number } | null;
    byReason?: Array<{ key: TaskReturnReason; label: string; count: number; ids: number[] }>;
  };
  path: { since: string; steps: PathStep[]; bottleneck: StepKey | null; cycle: CycleTime };
  /** Видны ли выкладки: нет — шаг «Тест → прод» считать не по чему. */
  deliveries: { tracked: boolean; times: number };
  /** Ключ и название самой давней задачи каждого шага: экран называет её в причине. */
  longest: Array<{ id: number; key: string; title: string }>;
  release: ReportRelease | null;
  releases: Array<{ id: number; name: string; version: string | null; productName: string }>;
}

export interface ReportTask {
  id: number;
  key: string;
  title: string;
  statusKey: string | null;
  statusName: string | null;
  statusActive: boolean | null;
  estimate: number | null;
  dueAt: string | null;
  projectName: string | null;
  boardName: string | null;
  columnName: string | null;
  assignees: Array<{ id: number; name: string; kind: string }>;
}

export interface ReportMainOptions { projectId: number | null; periods: number; releaseId?: number | null; filter: ReportFilter; now?: Date }

/** Без JIT: отчёт читает тысячи строк, а оценка планировщика у прав участника включает компиляцию (reports.ts). */
async function query<T extends pg.QueryResultRow>(text: string, params: unknown[]): Promise<T[]> {
  return tx(async (client) => {
    await client.query('SET LOCAL jit = off');
    return (await client.query<T>(text, params)).rows;
  });
}

const ms = (d: Date | null): number | null => (d ? new Date(d).getTime() : null);
const isoDay = (at: number): string => new Date(at).toISOString().slice(0, 10);

// --- Спринты ---

interface Span extends Window {
  key: string;
  name: string | null;
  startsOn: string | null;
  endsOn: string | null;
  state: 'closed' | 'active';
  /** Состав; null — неделя: в ней всё, что тогда произошло. */
  members: Set<number> | null;
  /** Что сделали по снимку закрытия; null — снимка нет, смотрим на задачи сейчас. */
  completed: Set<number> | null;
}

/** Идущие спринты проекта и последние закрытые: и внутри постоянных досок, и доски-спринты. */
async function readSprints(acc: number, projectId: number, limit: number, now: number): Promise<Span[]> {
  const rows = await query<{
    source: 'sprint' | 'board'; id: string; name: string; state: 'closed' | 'active'; startsOn: string | null; endsOn: string | null;
    from: Date; to: Date | null; summary: unknown;
  }>(
    `SELECT * FROM (
       SELECT 'sprint' AS source, sp.id, sp.name, sp.state, to_char(sp.starts_on, 'YYYY-MM-DD') AS "startsOn",
              to_char(sp.ends_on, 'YYYY-MM-DD') AS "endsOn", COALESCE(sp.started_at, sp.starts_on::timestamptz, sp.created_at) AS "from",
              sp.closed_at AS "to", sp.summary
         FROM dev_board_sprints sp JOIN boards b ON b.id = sp.board_id
        WHERE sp.account_id = $1 AND b.project_id = $2
          AND ((sp.state = 'closed' AND sp.closed_at IS NOT NULL) OR (sp.state = 'active' AND b.archived_at IS NULL AND b.closed_at IS NULL))
       UNION ALL
       SELECT 'board', b.id, b.name, CASE WHEN b.closed_at IS NULL THEN 'active' ELSE 'closed' END, to_char(b.starts_on, 'YYYY-MM-DD'),
              to_char(b.ends_on, 'YYYY-MM-DD'), COALESCE(b.starts_on::timestamptz, b.created_at), b.closed_at, '{}'::jsonb
         FROM boards b
        WHERE b.account_id = $1 AND b.project_id = $2 AND b.kind = 'sprint'
          AND (b.closed_at IS NOT NULL OR (b.archived_at IS NULL AND (b.starts_on IS NULL OR b.starts_on <= CURRENT_DATE)))
     ) sprint ORDER BY "to" DESC NULLS FIRST, "from" DESC, id DESC LIMIT $3`, [acc, projectId, limit]);
  if (!rows.length) return [];
  const idsOf = (source: string): string[] => rows.filter((r) => r.source === source).map((r) => r.id);
  const members = await query<{ key: string; recordId: string }>(
    `SELECT 'sprint-' || sr.sprint_id AS key, sr.record_id AS "recordId" FROM dev_sprint_records sr
      WHERE sr.account_id = $1 AND sr.sprint_id = ANY($2::bigint[])
     UNION ALL
     SELECT 'board-' || l.board_id, l.record_id FROM record_locations l
      WHERE l.account_id = $1 AND l.board_id = ANY($3::bigint[])`, [acc, idsOf('sprint'), idsOf('board')]);
  return rows.map((r) => {
    const key = `${r.source}-${r.id}`;
    const completed = r.state === 'closed' ? normalizeSprintSummary(r.summary).completedRecordIds : undefined;
    return {
      key, name: r.name, startsOn: r.startsOn, endsOn: r.endsOn, state: r.state,
      from: new Date(r.from).getTime(), to: ms(r.to) ?? now,
      members: new Set([...members.filter((m) => m.key === key).map((m) => Number(m.recordId)), ...(completed ?? [])]),
      completed: completed ? new Set(completed) : null,
    };
  });
}

/** Какие отрезки показать и какие взять для сравнения «было». Оба списка — от старых к новым. */
async function readPeriods(acc: number, projectId: number | null, count: number, now: number): Promise<{ mode: ReportMain['mode']; shown: Span[]; before: Span[] }> {
  const sprints = projectId == null ? [] : await readSprints(acc, projectId, count * 2, now);
  if (sprints.length) {
    const shown = sprints.slice(0, count);
    const closed = shown.filter((s) => s.state === 'closed').length;
    return { mode: 'sprints', shown: shown.reverse(), before: sprints.slice(count, count + closed).reverse() };
  }
  const weeks = weekWindows(count * 2 - 1, now).map((w, i, all): Span => ({
    key: `week-${w.monday}`, name: null, startsOn: w.monday, endsOn: isoDay(w.to - DAY_MS), state: i === all.length - 1 ? 'active' : 'closed',
    from: w.from, to: Math.min(w.to, now), members: null, completed: null,
  }));
  return { mode: 'weeks', shown: weeks.slice(-count), before: weeks.slice(0, -count) };
}

// --- Задачи ---

interface TaskRow {
  id: string; title: string; createdAt: Date; statusSince: Date | null; statusKey: string | null; statusActive: boolean | null;
  open: boolean; inDoneColumn: boolean; estimate: number | null; inTriage: boolean; triagedAt: Date | null;
}
type ReportFlowTask = FlowTask & { title: string; returnEvents: Array<{ at: number; reason: TaskReturnReason | null }> };

/**
 * Задачи отчёта: открытые, закрытые не раньше since, выложенные не раньше since и состав спринтов.
 * Встреч и дублей нет: это не поток разработки. Права проверяются здесь один раз.
 */
async function readTasks(
  acc: number, viewer: Viewer, scope: ReadScope, projectId: number | null, filter: ReportFilter, since: number, members: readonly number[],
): Promise<ReportFlowTask[]> {
  const params: unknown[] = [acc, new Date(since), [...members]];
  const read = recordReadScopeSql(viewer, params, scope);
  // Над проектами — всё, что ведут на досках разработки или в проектах с досками.
  const where = projectId == null
    ? `(EXISTS (SELECT 1 FROM record_locations l WHERE l.record_id = r.id)
        OR (r.project_id IN (SELECT b.project_id FROM boards b WHERE b.account_id = $1 AND b.project_id IS NOT NULL)) IS TRUE)`
    : `(${TASK_PROJECT_SQL} = $${params.push(projectId)} OR r.id = ANY($3::bigint[]))`;
  const rows = await query<TaskRow>(
    `SELECT r.id, r.title, r.created_at AS "createdAt", r.status_since AS "statusSince", s.key AS "statusKey", s.active AS "statusActive",
            ${RECORD_OPEN_SQL} AS open,
            EXISTS (SELECT 1 FROM record_locations l JOIN board_columns c ON c.id = l.column_id JOIN boards b ON b.id = l.board_id
                     WHERE l.record_id = r.id AND c.stage = 'done' AND b.kind <> 'milestones') AS "inDoneColumn",
            ${visibleDataSql(viewer.role, 'r.object_type_id', 'estimate', estimateSql())} AS estimate,
            COALESCE(${OPEN_INTAKE_PREDICATE_SQL}, false) AS "inTriage",
            CASE WHEN dis.state = 'accepted' THEN dis.triaged_at END AS "triagedAt"
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
       LEFT JOIN statuses s ON s.id = r.status_id
       LEFT JOIN dev_intake_state dis ON dis.record_id = r.id AND dis.account_id = r.account_id
      WHERE r.account_id = $1 AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
        AND ${NOT_DUPLICATE_SQL} AND NOT ${isMeetingSql()}
        AND (${RECORD_OPEN_SQL} OR r.status_since >= $2 OR r.id = ANY($3::bigint[])
             OR EXISTS (SELECT 1 FROM git_record_deliveries d WHERE d.record_id = r.id AND d.account_id = $1 AND d.deployed_at >= $2))
        AND ${where} ${reportSliceSql(filter)} ${read}`, params);
  const ids = rows.map((r) => Number(r.id));
  const [events, sprintAt, deliveries] = await Promise.all([readEvents(ids), readSprintEntry(acc, ids), deliveriesOf(ids)]);
  return rows.map((r) => {
    const id = Number(r.id);
    const cancelled = r.statusKey === 'cancelled';
    const done = !cancelled && (r.inDoneColumn || r.statusActive === false);
    const createdAt = new Date(r.createdAt).getTime();
    const arrived = (stage: string): number | null => {
      const at = (deliveries.get(id) ?? []).flatMap((d) => (d.stage === stage && d.deployedAt ? [Date.parse(d.deployedAt)] : []));
      return at.length ? Math.max(...at) : null;
    };
    return {
      id, title: r.title, createdAt, done, cancelled, open: r.open && !done && !cancelled,
      stage: cancelled ? 'cancelled' : done ? 'done' : stageOf(r.statusKey) ?? 'backlog', stageSince: ms(r.statusSince) ?? createdAt,
      estimate: r.estimate == null ? null : Number(r.estimate), inTriage: r.inTriage, triagedAt: ms(r.triagedAt), sprintAt: sprintAt.get(id) ?? null,
      testAt: arrived('test'), prodAt: arrived('prod'), events: events.get(id)?.moves ?? [],
      returns: events.get(id)?.returns ?? [],
      returnEvents: events.get(id)?.returnEvents ?? [],
    };
  });
}

/**
 * Переходы задач: смены статуса и переносы по колонкам. Доска вех — план, а не работа, её не берём.
 * У старых событий вместо ключа статуса записан только его номер.
 */
async function readEvents(ids: readonly number[]): Promise<Map<number, {
  moves: StageEvent[];
  returns: number[];
  returnEvents: Array<{ at: number; reason: TaskReturnReason | null }>;
}>> {
  const out = new Map<number, { moves: StageEvent[]; returns: number[]; returnEvents: Array<{ at: number; reason: TaskReturnReason | null }> }>();
  if (!ids.length) return out;
  const rows = await query<{
    recordId: string; at: Date; statusKey: string | null; statusActive: boolean | null;
    columnStage: string | null; returned: boolean; returnReason: string | null;
  }>(
    `SELECT r.id AS "recordId", a.created_at AS at, t.key AS "statusKey", t.active AS "statusActive", c.stage AS "columnStage",
            COALESCE(${RETURN_TRANSITION_SQL} AND f.id IS NOT NULL AND t.id IS NOT NULL, false) AS returned,
            a.payload->>'returnReason' AS "returnReason"
       FROM unnest($1::bigint[]) AS want(id)
      CROSS JOIN LATERAL (SELECT id, object_type_id FROM records WHERE id = want.id OFFSET 0) r
       JOIN object_types ot ON ot.id = r.object_type_id
      CROSS JOIN LATERAL (
        SELECT created_at, type, payload FROM record_actions
         WHERE record_id = want.id AND (type = 'status_change' OR (type = 'system' AND payload->>'kind' = 'column_move')) OFFSET 0
      ) a
       LEFT JOIN statuses f ON a.type = 'status_change' AND f.status_set_id = ot.status_set_id AND f.key = a.payload->>'fromKey'
       LEFT JOIN statuses t ON a.type = 'status_change' AND t.status_set_id = ot.status_set_id
            AND (t.key = a.payload->>'toKey' OR (COALESCE(a.payload->>'toKey', '') = '' AND t.id::text = a.payload->>'to'))
       LEFT JOIN (SELECT bc.id::text AS id, bc.stage FROM board_columns bc JOIN boards b ON b.id = bc.board_id WHERE b.kind <> 'milestones') c
            ON a.type = 'system' AND c.id = a.payload->>'columnId'
      ORDER BY r.id, a.created_at`, [[...ids]]);
  for (const row of rows) {
    const id = Number(row.recordId);
    const at = new Date(row.at).getTime();
    const own = out.get(id) ?? { moves: [], returns: [], returnEvents: [] };
    out.set(id, own);
    const stage = stageOf(row.columnStage ?? row.statusKey) ?? (row.statusActive === false ? 'done' : null);
    if (stage) own.moves.push({ at, stage });
    if (row.returned) {
      own.returns.push(at);
      own.returnEvents.push({ at, reason: isTaskReturnReason(row.returnReason) ? row.returnReason : null });
    }
  }
  return out;
}

/** Когда задачу впервые взяли в спринт. */
async function readSprintEntry(acc: number, ids: readonly number[]): Promise<Map<number, number>> {
  const rows = await query<{ id: string; at: Date }>(
    'SELECT record_id AS id, min(added_at) AS at FROM dev_sprint_records WHERE account_id = $1 AND record_id = ANY($2::bigint[]) GROUP BY 1', [acc, [...ids]]);
  return new Map(rows.map((r) => [Number(r.id), new Date(r.at).getTime()]));
}

// --- Релиз ---

/** Закрытые людьми задачи продукта по неделям. Отбор общий с «Релизами» и «Проектами». */
async function readHistory(acc: number, viewer: Viewer, scope: ReadScope, projectIds: readonly number[], filter: ReportFilter): Promise<Date[]> {
  if (!projectIds.length) return [];
  const params: unknown[] = [acc, [...projectIds]];
  const read = recordReadScopeSql(viewer, params, scope);
  const rows = await query<{ at: Date | null }>(
    `SELECT r.status_since AS at
${CLOSED_BY_PEOPLE_SQL}
        ${reportSliceSql(filter)} ${read}`, params);
  return rows.flatMap((r) => (r.at ? [new Date(r.at)] : []));
}

async function releaseOutlook(
  acc: number, viewer: Viewer, scope: ReadScope, release: ProductRelease, filter: ReportFilter, now: Date,
): Promise<ReportRelease> {
  const ids = (await compositionOf([release], acc)).map((p) => p.recordId);
  const params: unknown[] = [acc, ids];
  const read = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, ids));
  const tasks = await query<{ id: string; open: boolean }>(
    `SELECT r.id, ${RECORD_OPEN_SQL} AS open
       FROM records r JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL AND ${NOT_DUPLICATE_SQL}
        ${reportSliceSql(filter)} ${read} ORDER BY r.due_at NULLS LAST, r.id`, params);
  const remainingIds = tasks.filter((t) => t.open).map((t) => Number(t.id));
  const visible = await visibleProjectsAmong(viewer, await projectsOfProduct(release.productId));
  const closed = await readHistory(acc, viewer, scope, [...visible], filter);
  const weeks = buildWeekScale(FORECAST_HISTORY_WEEKS, now);
  const starts = weeks.map(dayStart);
  const historyWeeks = computeObservedHistoryWeeks(closed.reduce<Date | null>((min, d) => (!min || d < min ? d : min), null), now);
  const result = runMonteCarloForecast({
    remainingTasks: remainingIds.length, historyWeeks, now, targetDate: release.endsOn,
    weeklyBuckets: starts.map((from) => closed.filter((d) => d.getTime() >= from && d.getTime() < from + 7 * DAY_MS).length),
  });
  return {
    id: release.id, boardId: release.boardId, name: release.name, version: release.version, endsOn: release.endsOn, productName: release.productName,
    remainingIds, total: tasks.length, p50: result.p50Date, p85: result.p85Date, p95: result.p95Date, chancePct: result.chanceByTargetPct,
    weeklyThroughput: result.weeklyThroughput, historyWeeks, minWeeks: MIN_FORECAST_HISTORY_WEEKS,
  };
}

/** Открытые релизы, о которых спросит экран: у проекта — его продукта, над проектами — все видимые. */
async function openReleases(viewer: Viewer, projectId: number | null): Promise<ProductRelease[]> {
  if (projectId == null) return readReleases(viewer, 'all', { openOnly: true });
  const product = (await productsOfProjects([projectId])).get(projectId);
  return product === undefined ? [] : readReleases(viewer, { productIds: [product] }, { openOnly: true });
}

// --- Ответ ---

export async function readReportMain(opts: ReportMainOptions, viewer: Viewer): Promise<ReportMain> {
  if (opts.projectId != null) await assertProjectAccess(opts.projectId, viewer);
  return runWithActorPermissions(viewer.userId, () => build(opts, viewer));
}

async function build({ projectId, periods: count, releaseId, filter, now: at = new Date() }: ReportMainOptions, viewer: Viewer): Promise<ReportMain> {
  const now = at.getTime();
  const acc = await accountId();
  const [{ mode, shown, before }, scope, releases] = await Promise.all([
    readPeriods(acc, projectId, count, now), readScopeOf(viewer), openReleases(viewer, projectId),
  ]);
  const from = Math.min(now - MIN_PATH_DAYS * DAY_MS, ...shown.map((s) => s.from));
  // «Сейчас» входит в отрезок: задачу могли сдать в эту секунду.
  const window: Window = { from, to: now + 1 };
  const previous: Window = { from: from - (now - from), to: from };
  const since = Math.min(previous.from, ...before.map((s) => s.from));
  const members = [...new Set([...shown, ...before].flatMap((s) => [...(s.members ?? [])]))];
  const tasks = await readTasks(acc, viewer, scope, projectId, filter, since, members);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const estimate = (id: number): number | null => byId.get(id)?.estimate ?? null;

  const doneIn = (s: Span): number[] => tasks.filter((t) => {
    if (!s.members) { const done = doneAtOf(t); return done != null && done >= s.from && done < s.to; }
    return s.completed ? s.completed.has(t.id) : s.members.has(t.id) && t.done;
  }).map((t) => t.id);
  const facts = (list: readonly Span[]): Array<{ key: string; state: Span['state']; doneIds: number[]; span: Span }> =>
    list.map((span) => ({ key: span.key, state: span.state, doneIds: doneIn(span), span }));
  const shownFacts = facts(shown);
  const beforeFacts = facts(before);
  const { unit, estimated } = speedUnit([...shownFacts, ...beforeFacts], estimate);
  const value = (f: { doneIds: number[] }): number => periodValue(f.doneIds, unit, estimate);
  // Внешнему участнику скорость команды не показывает ни один экран.
  const staff = viewer.isStaff !== false;

  // Итог складывается из тех же возвратов, что столбики: разойтись они не могут.
  const returnsOf = new Map<number, number>();
  const reasonStats = new Map<TaskReturnReason, { count: number; ids: Set<number> }>();
  const periods = shownFacts.map(({ span, doneIds, ...f }): ReportPeriod => {
    const spanTasks = tasks.filter((t) => !span.members || span.members.has(t.id));
    for (const t of spanTasks) {
      for (const ev of t.returnEvents) {
        if (ev.at >= span.from && ev.at < span.to + 1 && ev.reason) {
          const entry = reasonStats.get(ev.reason) ?? { count: 0, ids: new Set<number>() };
          entry.count += 1;
          entry.ids.add(t.id);
          reasonStats.set(ev.reason, entry);
        }
      }
    }
    const took = spanTasks
      .map((t) => ({ id: t.id, n: t.returns.filter((r) => r >= span.from && r < span.to + 1).length })).filter((t) => t.n > 0)
      .sort((a, b) => b.n - a.n || a.id - b.id);
    for (const t of took) returnsOf.set(t.id, (returnsOf.get(t.id) ?? 0) + t.n);
    return {
      key: f.key, state: f.state, name: span.name, startsOn: span.startsOn, endsOn: span.endsOn,
      value: staff ? value({ doneIds }) : null, doneIds: staff ? doneIds : [],
      returns: took.reduce((n, t) => n + t.n, 0), returnedIds: took.map((t) => t.id),
      deliveredIds: tasks.filter((t) => t.prodAt != null && t.prodAt >= span.from && t.prodAt < span.to + 1).map((t) => t.id),
    };
  });

  const closed = shownFacts.filter((f) => f.state === 'closed');
  const current = shownFacts.filter((f) => f.state === 'active');
  const lengthOf = (s: Span): number => (s.startsOn && s.endsOn ? (dayStart(s.endsOn) - dayStart(s.startsOn)) / DAY_MS + 1 : Math.max(1, (s.to - s.from) / DAY_MS));
  const openIn = (s: Span): number => periodValue(tasks.filter((t) => t.open && s.members?.has(t.id)).map((t) => t.id), unit, estimate);
  const one = mode === 'sprints' && current.length === 1 ? current[0]! : null;

  const returned = [...returnsOf].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const steps = STEP_KEYS.map((key) => pathStep(tasks, key, window, now));
  const tracked = tasks.some((t) => t.prodAt != null);
  // Прода не видно вовсе — «стоит на тесте» значило бы лишь то, что выкладка на прод не подключена.
  const release = steps.find((s) => s.key === 'release')!;
  if (!tracked) Object.assign(release, { standing: 0, standingTasks: [] });

  const named = [...new Set([...steps.flatMap((s) => s.standingTasks.slice(0, 1).map((t) => t.id)), ...returned.slice(0, 1).map(([id]) => id)])];
  const picked = releases.find((r) => r.id === releaseId) ?? releases.find((r) => r.total > r.closed) ?? releases[0];
  const [keys, outlook] = await Promise.all([
    projectKeysOfRecords(named), picked ? releaseOutlook(acc, viewer, scope, picked, filter, at) : null,
  ]);
  const keyOf = taskKeyFormatter(keys);
  return {
    mode, slice: filter.slice, discipline: filter.discipline, periods,
    speed: !staff ? null : {
      unit, estimated, average: averageValue(closed.map(value)), averageOver: closed.length,
      previousAverage: averageValue(beforeFacts.map(value)), previousOver: beforeFacts.length,
      pace: one ? paceOf({ done: value(one), open: openIn(one.span), endsOn: one.span.endsOn }, closed.map((f) => ({ value: value(f), days: lengthOf(f.span) })), now) : null,
    },
    returns: {
      goal: RETURNS_GOAL, total: returned.reduce((n, [, c]) => n + c, 0), ids: returned.map(([id]) => id),
      top: returned[0] ? { id: returned[0][0], key: keyOf(returned[0][0]), count: returned[0][1] } : null,
      byReason: TASK_RETURN_REASONS
        .flatMap((r) => {
          const st = reasonStats.get(r.key);
          return st ? [{ key: r.key, label: r.label, count: st.count, ids: [...st.ids].sort((a, b) => a - b) }] : [];
        })
        .sort((a, b) => b.count - a.count),
    },
    path: { since: isoDay(from), steps, bottleneck: bottleneckOf(steps), cycle: cycleTime(tasks, window, previous) },
    deliveries: { tracked, times: new Set(tasks.flatMap((t) => (t.prodAt != null && t.prodAt >= from ? [t.prodAt] : []))).size },
    longest: named.map((id) => ({ id, key: keyOf(id), title: byId.get(id)?.title ?? '' })),
    release: outlook,
    releases: releases.map((r) => ({ id: r.id, name: r.name, version: r.version, productName: r.productName })),
  };
}

/** Задачи под числом отчёта. Номера прислал браузер, поэтому права проверяются заново; порядок — как просили. */
export async function readReportTasks(ids: readonly number[], viewer: Viewer): Promise<ReportTask[]> {
  const wanted = [...new Set(ids)];
  if (!wanted.length) return [];
  return runWithActorPermissions(viewer.userId, async () => {
    const params: unknown[] = [await accountId(), wanted];
    const read = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, wanted));
    const { rows } = await pool.query<Omit<ReportTask, 'id' | 'key' | 'projectName' | 'dueAt'> & { id: string; projectId: string | null; dueAt: Date | null }>(
      `SELECT r.id, r.title, s.key AS "statusKey", s.name AS "statusName", s.active AS "statusActive", r.due_at AS "dueAt",
              ${visibleDataSql(viewer.role, 'r.object_type_id', 'estimate', estimateSql())} AS estimate,
              ${TASK_PROJECT_SQL} AS "projectId", b.name AS "boardName", c.name AS "columnName",
              COALESCE((SELECT json_agg(json_build_object('id', u.id, 'name', ${displayNameSql('u')}, 'kind', u.kind) ORDER BY u.id)
                 FROM record_assignees ra JOIN users u ON u.id = ra.user_id WHERE ra.record_id = r.id AND ra.role = 'assignee'), '[]'::json) AS assignees
         FROM records r JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
         LEFT JOIN statuses s ON s.id = r.status_id
         LEFT JOIN LATERAL (${mainPlaceSql('r.id')}) place ON true
         LEFT JOIN boards b ON b.id = place.board_id
         LEFT JOIN board_columns c ON c.id = place.column_id
        WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${read}`, params);
    const [keys, titles] = await Promise.all([
      projectKeysOfRecords(rows.map((r) => Number(r.id))),
      visibleProjectTitles(viewer, rows.map((r) => (r.projectId == null ? null : Number(r.projectId)))),
    ]);
    const keyOf = taskKeyFormatter(keys);
    const place = new Map(wanted.map((id, i) => [id, i]));
    return rows.map(({ projectId, ...r }): ReportTask => ({
      ...r, id: Number(r.id), key: keyOf(Number(r.id)), estimate: r.estimate == null ? null : Number(r.estimate),
      dueAt: r.dueAt ? new Date(r.dueAt).toISOString() : null, projectName: projectId == null ? null : titles.get(Number(projectId)) ?? null,
      assignees: r.assignees.map((a) => ({ ...a, id: Number(a.id) })),
    })).sort((a, b) => place.get(a.id)! - place.get(b.id)!);
  });
}
