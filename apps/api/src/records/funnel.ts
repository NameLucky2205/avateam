import { pool } from '../db.js';
import { accountId, getObjectTypeByKey, type ObjectType } from '../metamodel.js';
import { hiddenFieldKeys } from '../permissions.js';
import { amountSql, numericTextSql } from '../amount-sql.js';
import { DEAL_OUTCOME_SQL } from '../deal-stage.js';
import { NOT_DUPLICATE_SQL } from '../record-open.js';
import { displayNameSql } from '../user-name.js';
import { resolveTaskViewScope, taskViewScopeSql, type TaskViewOptions } from '../task-view-scope.js';
import { overviewScopeSql } from '../overview-deal-scope.js';
import type { OverviewScope } from '../overview.js';
import { recordReadScopeSql, withRecordActor, type Viewer } from './scope.js';
import { buildSearchWhere, SEARCH_FROM, type SearchOpts } from './query.js';

export interface FunnelStage {
  statusKey: string;
  statusName: string;
  color: string;
  count: number;
  sum: number;
  /** Из них с заполненной суммой: знаменатель среднего чека. */
  withAmount: number;
  /** Исход воронки, помеченный в конструкторе: 'won' | 'lost' | null. */
  outcome: StatusOutcome;
  /** Только сделки. Прогноз и счётчик отсутствуют при скрытой сумме или вероятности. */
  active?: boolean;
  forecast?: number | null;
  withoutProbability?: number;
}

/** Разрез воронки по источнику сделки (data.source). */
export interface FunnelSource {
  source: string;
  count: number;
  sum: number;
}

/** Разрез воронки по ответственному (первый исполнитель записи). */
export interface FunnelOwner {
  userId: number | null;
  name: string;
  /** Имя из Planfix без учётной записи: в «Мои» и уведомления такие сделки не попадают. */
  planfix?: boolean;
  count: number;
  sum: number;
}

export interface Funnel {
  byStatus: FunnelStage[];
  bySource: FunnelSource[];
  byOwner: FunnelOwner[];
  total: { count: number; sum: number };
  /** Сумма незакрытых стадий: то, что подписано «Пайплайн». */
  pipelineSum: number;
  /** Средний чек — по сделкам, у которых сумма есть. */
  avg: number;
  /** Сколько сделок имеют сумму: знаменатель среднего чека, его показывают в подписи. */
  withAmount: number;
  wonSum: number;
  lostSum: number;
  /**
   * Доля выигранных среди закрытых. null — не закрылось ни одной сделки:
   * ноль в этом месте читается как «всё провалено», хотя считать нечего.
   */
  conversion: number | null;
}

/** Исход статуса воронки: помечается в конструкторе статусов. */
export type StatusOutcome = 'won' | 'lost' | null;

/**
 * Исход статуса для SQL (алиас таблицы статусов — `s`).
 *
 * Читается ПОМЕТКА, а не ключ: ключ конструктор генерит транслитерацией
 * названия, поэтому у аккаунта со своей воронкой «Успешно» — это uspeshno, и
 * поиск по ключу 'won' не находил ничего, а конверсия навсегда показывала 0 %.
 * Прежние ключи остаются запасным вариантом: наборы, заведённые до пометки
 * (или через API без неё), продолжают считаться как раньше.
 */
export const STATUS_OUTCOME_SQL = DEAL_OUTCOME_SQL;

/** Значение из БД → StatusOutcome (чужое значение трактуем как «нет исхода»). */
export function readOutcome(raw: unknown): StatusOutcome {
  return raw === 'won' || raw === 'lost' ? raw : null;
}

type FunnelOptions = TaskViewOptions & {
  teamId?: number;
  overviewScope?: OverviewScope;
  /** Срез списка. Пагинация и порядок карточек не влияют на агрегаты. */
  search?: Pick<SearchOpts, 'filter'> & TaskViewOptions;
};

/** Воронка списка, «Обзора» и MCP различается выборкой, но не расчётом. */
export async function getFunnel(
  objectTypeKey: string, viewer: Viewer, opts?: FunnelOptions,
): Promise<Funnel | null> {
  const isDeal = objectTypeKey === 'deal';
  const search = opts?.search;
  if (search) {
    return withRecordActor(viewer.userId, async () => {
      const params: unknown[] = [];
      const built = await buildSearchWhere(viewer, { ...search, objectTypeKey }, params);
      if (!built?.objectType) return summarizeFunnel([], [], []);
      // В фильтре могут участвовать и псевдонимы статуса, типа и команды.
      return aggregateFunnel(viewer, built.objectType, isDeal, `${SEARCH_FROM} WHERE ${built.sql}`, params);
    });
  }

  const acc = await accountId();
  const ot = await getObjectTypeByKey(objectTypeKey);
  if (!ot) return null;
  const params: unknown[] = [acc, ot.id];
  const overviewScope = isDeal ? opts?.overviewScope : undefined;
  let scope = overviewScope
    ? overviewScopeSql(viewer, { scope: overviewScope, teamId: opts?.teamId }, params)
    : recordReadScopeSql(viewer, params);
  if (objectTypeKey === 'task') {
    scope += ` ${taskViewScopeSql(await resolveTaskViewScope(viewer, opts), params, true)}`;
  }
  if (!overviewScope && opts?.teamId != null) {
    params.push(opts.teamId);
    scope += ` AND r.team_id=$${params.length}`;
  }
  // В отчёте GET и MCP показываем прежнюю десятку ответственных.
  const from = `FROM records r WHERE r.account_id = $1 AND r.object_type_id = $2 AND r.deleted_at IS NULL ${scope}`;
  return aggregateFunnel(viewer, ot, isDeal, from, params, true);
}

async function aggregateFunnel(
  viewer: Viewer, ot: ObjectType, isDeal: boolean, from: string, params: unknown[], topOwners = false,
): Promise<Funnel> {
  // У всех трёх разрезов одна выборка. Удаляемые записи и дубли сделок
  // не должны возвращаться через суммы по источнику или исполнителю.
  const matching = `${from} AND r.delete_requested_at IS NULL${isDeal ? ` AND ${NOT_DUPLICATE_SQL}` : ''}`;
  const hidden = await hiddenFieldKeys(ot.id, viewer.role);
  const amount = hidden.has('amount') ? 'NULL::numeric' : amountSql();
  const probabilityKey = isDeal
    ? ot.fields.find((field) => field.key === 'probability' || /^вероятность/i.test(field.name))?.key ?? 'probability'
    : null;
  const showForecast = probabilityKey != null && !hidden.has('amount') && !hidden.has(probabilityKey);
  const stageParams = [...params];
  const probability = showForecast
    ? `, ${numericTextSql(`r.data->>($${stageParams.push(probabilityKey)}::text)`)} AS probability`
    : '';
  // Как в kanban-buckets: ноль — известный прогноз, отсутствие — NULL.
  // Даже число сделок без вероятности может раскрыть скрытые поля.
  const forecast = showForecast ? `,
            SUM(v.amount * v.probability / 100) FILTER (WHERE v.probability BETWEEN 0 AND 100) AS forecast,
            COUNT(*) FILTER (WHERE v.amount > 0 AND (v.probability IS NULL OR v.probability NOT BETWEEN 0 AND 100))::int AS "withoutProbability"` : '';

  const rows = (await pool.query(
    `WITH visible AS (
       SELECT r.id, r.status_id, ${amount} AS amount${probability} ${matching}
     )
     SELECT s.key AS "statusKey", s.name AS "statusName", s.color,
            ${STATUS_OUTCOME_SQL} AS outcome,${isDeal ? ' s.active IS TRUE AS active,' : ''}
            COUNT(v.id)::int AS count, COALESCE(SUM(v.amount), 0) AS sum,
            COUNT(v.amount)::int AS "withAmount"${forecast}
       FROM statuses s
       LEFT JOIN visible v ON v.status_id = s.id
      WHERE s.status_set_id = $${stageParams.push(ot.status_set_id)}
      GROUP BY s.id, s.key, s.name, s.color, s.outcome, s.active, s.position
      ORDER BY s.position, s.id`,
    stageParams
  )).rows;

  const byStatus = rows.map((r): FunnelStage => ({
    statusKey: r.statusKey,
    statusName: r.statusName,
    color: r.color,
    count: Number(r.count),
    sum: Number(r.sum),
    withAmount: Number(r.withAmount ?? 0),
    outcome: readOutcome(r.outcome),
    ...(isDeal ? { active: r.active === true } : {}),
    ...(showForecast && r.active === true && readOutcome(r.outcome) === null ? {
      forecast: r.forecast == null ? null : Number(r.forecast),
      withoutProbability: Number(r.withoutProbability),
    } : {}),
  }));

  const sourceRows = hidden.has('source') ? [] : (await pool.query(
    `SELECT COALESCE(NULLIF(r.data->>'source', ''), 'Не указан') AS source,
            COUNT(r.id)::int AS count, COALESCE(SUM(${amount}), 0) AS sum
       ${matching}
      GROUP BY 1
      ORDER BY sum DESC`,
    params
  )).rows;
  const bySource = sourceRows.map((r): FunnelSource => ({
    source: r.source,
    count: Number(r.count),
    sum: Number(r.sum),
  }));

  // Первый исполнитель записи.
  const ownerRows = (await pool.query(
    `WITH visible AS (
       SELECT r.id, r.data, ${amount} AS amount ${matching}
     )
     SELECT own_u.owner_id AS "userId",
            COALESCE(CASE WHEN own_u.owner_id IS NOT NULL THEN ${displayNameSql('u')} END, 'Без ответственного') AS name,
            COUNT(v.id)::int AS count,
            COALESCE(SUM(v.amount), 0) AS sum
       FROM visible v
       LEFT JOIN LATERAL (
         SELECT ra.user_id AS owner_id FROM record_assignees ra
          WHERE ra.record_id = v.id AND ra.role = 'assignee' ORDER BY ra.assigned_seq ASC, ra.user_id ASC LIMIT 1) own_u ON true
       LEFT JOIN users u ON u.id = own_u.owner_id
      GROUP BY 1, 2
      ORDER BY sum DESC, count DESC${topOwners ? ' LIMIT 10' : ''}`,
    params
  )).rows;
  const byOwner = ownerRows.map((r): FunnelOwner => ({
    userId: r.userId == null ? null : Number(r.userId),
    name: r.name,
    count: Number(r.count),
    sum: Number(r.sum),
  }));
  return summarizeFunnel(byStatus, bySource, byOwner);
}

function summarizeFunnel(byStatus: FunnelStage[], bySource: FunnelSource[], byOwner: FunnelOwner[]): Funnel {
  const totalCount = byStatus.reduce((acc2, s) => acc2 + s.count, 0);
  const totalSum = byStatus.reduce((acc2, s) => acc2 + s.sum, 0);
  const withAmountCount = byStatus.reduce((acc2, s) => acc2 + s.withAmount, 0);
  /*
   * Пайплайн — деньги, которые ещё в работе.
   *
   * Доска подписывала «активные стадии», а показывала итог по всем, включая
   * закрытые: выигранные и проигранные сделки попадали в «ожидаемую» выручку.
   * Считаем один раз здесь, чтобы отчёт и доска не расходились в определении.
   */
  const pipelineSum = byStatus
    .filter((s) => s.active !== false && s.outcome === null)
    .reduce((acc2, s) => acc2 + s.sum, 0);
  // В наборе статусов несколько стадий могут иметь один и тот же исход.
  const outcomes = { won: { count: 0, sum: 0 }, lost: { count: 0, sum: 0 } };
  for (const stage of byStatus) {
    if (!stage.outcome) continue;
    const bucket = outcomes[stage.outcome];
    bucket.count += stage.count;
    bucket.sum += stage.sum;
  }
  const closed = outcomes.won.count + outcomes.lost.count;

  return {
    byStatus,
    bySource,
    byOwner,
    total: { count: totalCount, sum: totalSum },
    pipelineSum,
    withAmount: withAmountCount,
    avg: withAmountCount > 0 ? totalSum / withAmountCount : 0,
    wonSum: outcomes.won.sum,
    lostSum: outcomes.lost.sum,
    conversion: closed > 0 ? outcomes.won.count / closed : null,
  };
}
