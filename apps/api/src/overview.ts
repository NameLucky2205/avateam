import { pool } from './db.js';
import { t, zonedDateStart, zonedDayStart, zonedParts } from '@avateam/shared';
import { accountId, getObjectTypeByKey } from './metamodel.js';
import { datesTimeZone } from './user-timezone.js';
import { recordReadScopeSql, type Viewer } from './records.js';
import { DEAL_OPEN_SQL, DEAL_OUTCOME_SQL, dealOpenSql } from './deal-stage.js';
import { resolveTaskViewScope, taskViewScopeAtSql, taskViewScopeSql, type ResolvedTaskViewScope, type TaskViewOptions } from './task-view-scope.js';
import { amountSql } from './amount-sql.js';
import { hiddenFieldKeys } from './permissions.js';
import { displayNameSql } from './user-name.js';
import { overviewScopeSql } from './overview-deal-scope.js';
import { overviewPage, conversionPercent, type OverviewRow, type OverviewPage, type OverviewList } from './overview-drilldown.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from './record-open.js';
import { amountAtLateralSql, amountAtSql, dueAtLateralSql } from './overview-asof.js';

// Агрегатор аналитического раздела «Обзор» (дашборд). Считает KPI за период и
// предыдущий период равной длины (для дельт), «мой день» текущего пользователя,
// ближайшие дедлайны, топ ответственных по выигрышу и топ активных сделок.
//
// Безопасность: всё параметризовано ($-плейсхолдеры), скоуп по RBAC через
// Viewer (owner/admin — весь аккаунт, member — его видимость). accountId из metamodel.
// Никаких миграций — работает на существующих таблицах records/statuses/users.

// ─── Контракт (СТРОГО под фронт) ─────────────────────────────────────────────

export type OverviewPeriod = 'today' | 'week' | 'month' | 'quarter';
export type OverviewScope = 'mine' | 'team' | 'all';
export type KpiFormat = 'number' | 'money' | 'percent';

export interface OverviewKpi {
  key: string;
  label: string;
  /** null — считать нечего (например, за период не закрылось ни одной сделки). */
  value: number | null;
  prevValue: number | null;
  format: KpiFormat;
  /** true → рост значения трактуется как негативный (напр. «Просрочено»). */
  invertDelta?: boolean;
  /** Пояснение под числом: на чём оно посчитано («сумма указана у 3 из 116 открытых»). */
  note?: string;
}

/** Краткая запись для виджета дедлайнов (камелкейс под фронт). */
export interface UpcomingDeadline {
  id: number;
  title: string;
  objectTypeKey: string;
  dueAt: string | null;
  statusName: string | null;
}

export interface TopOwner {
  userId: number | null;
  name: string;
  wonSum: number;
  count: number;
}

export interface TopDeal {
  id: number;
  title: string;
  amount: number | null;
  statusName: string | null;
}

export interface OverviewData {
  window: { dateFrom: string; dateTo: string; timeZone: string };
  kpis: OverviewKpi[];
  myDay: {
    todayTasks: OverviewRow[];
    overdueTasks: OverviewRow[];
    myDeals: OverviewRow[];
    totals: { todayTasks: number; overdueTasks: number; myDeals: number };
  };
  upcomingDeadlines: UpcomingDeadline[];
  topOwners: TopOwner[];
  topDeals: TopDeal[];
}

export interface OverviewOptions extends TaskViewOptions {
  period: OverviewPeriod;
  scope: OverviewScope;
  /** Команда для scope='team' (как teamId в listRecords/getFunnel). */
  teamId?: number;
  /** Текущий момент для расчёта снимка и окон (по умолчанию сейчас; для тестов). */
  now?: Date;
}

// ─── Окно периода и предыдущего периода равной длины ──────────────────────────

interface PeriodWindow {
  from: Date;
  to: Date; // начало следующих календарных суток
  prevFrom: Date;
  prevTo: Date; // = from
}

const DAY_MS = 24 * 60 * 60 * 1000;

function periodDays(period: OverviewPeriod): number {
  return period === 'today' ? 1 : period === 'week' ? 7 : period === 'month' ? 30 : 90;
}

/** Начало календарных суток со сдвигом на deltaDays дней в поясе tz (корректно через DST). */
function shiftZonedDayStart(dayStart: Date, tz: string, deltaDays: number): Date {
  const p = zonedParts(dayStart, tz);
  const shifted = new Date(Date.UTC(p.year, p.month - 1, p.day + deltaDays));
  return zonedDateStart(tz, shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

/**
 * Окно [from, to) по периоду и предыдущее окно [prevFrom, prevTo) равной длины.
 * today=1д, week=7д, month=30д, quarter=90д.
 */
/*
 * Окно периода — календарное, в поясе смотрящего.
 *
 * Плитки считали скользящие сутки [сейчас−24ч, сейчас), а графики на том же
 * экране — календарный день: при периоде «Сегодня» пайплайн показывал 166 345 ₽,
 * а «Продажи по времени» рядом писали «нет данных». Считаем от начала суток,
 * чтобы одно и то же слово «сегодня» значило одно и то же.
 */
function periodWindow(period: OverviewPeriod, now: Date, tz: string): PeriodWindow {
  const days = periodDays(period);
  const dayStart = zonedDayStart(now, tz);
  // Конец окна — конец текущих суток: запись, созданная сегодня вечером,
  // относится к «сегодня», а не к завтрашнему окну.
  const to = shiftZonedDayStart(dayStart, tz, 1);
  const from = shiftZonedDayStart(dayStart, tz, -(days - 1));
  const prevTo = from;
  const prevFrom = shiftZonedDayStart(dayStart, tz, -(2 * days - 1));
  return { from, to, prevFrom, prevTo };
}

// ─── Скоуп (RBAC + period/scope) ──────────────────────────────────────────────

/**
 * Задачи считаются по исполнителю; старый scope обзора остаётся для сделок.
 * С atParam исполнитель — тот, кто был им в тот момент (по ленте, GitLab #47):
 * задача, переданная сегодня другому, в прошлой неделе остаётся моей.
 */
async function buildTaskScope(viewer: Viewer, opts: OverviewOptions, params: unknown[], atParam?: string): Promise<string> {
  const taskScope = await resolveTaskViewScope(viewer, opts);
  const executor = atParam
    ? taskViewScopeAtSql(taskScope, params, atParam, true)
    : taskViewScopeSql(taskScope, params, true);
  let scope = `${recordReadScopeSql(viewer, params)}
    ${executor}`;
  if (opts.teamId != null) scope += ` AND r.team_id = $${params.push(opts.teamId)}`;
  return scope;
}

// ─── Состояние «на момент» ─────────────────────────────────────────────────────

/**
 * Запись была открыта в момент $T: создана раньше и тогда была в рабочем
 * статусе. Статус «тогда» — тот, из которого запись ушла первой сменой
 * статуса после $T (payload.from в ленте), а без смен после $T — нынешний.
 *
 * Было (жучок №170): «прошлое» значение считалось как «открытые СЕЙЧАС записи,
 * созданные до начала окна» — задачи, закрытые за период, в прошлое не
 * попадали вовсе, и «к вчера» и «к прошлому кварталу» показывали один и тот
 * же процент. Истории статусов в таблице нет, поэтому берём ленту. Записи,
 * закрытые до появления ленты (импорт Planfix), смен не имеют — и верно
 * считаются закрытыми давно. Смена без исходного статуса в ленте — считаем,
 * что до неё запись была открыта.
 */
function openAtSql(tParam: string, kind: 'task' | 'deal' = 'task'): string {
  // У импортированных смен без исходной стадии сохраняем прежнее допущение.
  // Для известной стадии сделки проверяем и активность, и исход на момент среза.
  const previous = kind === 'deal' ? `(fs.id IS NULL OR ${dealOpenSql('fs')})` : 'COALESCE(fs.active, true)';
  const current = kind === 'deal' ? DEAL_OPEN_SQL : RECORD_OPEN_SQL;
  return `r.created_at < ${tParam}
        AND COALESCE((
              SELECT ${previous}
                FROM record_actions sa
                LEFT JOIN statuses fs ON fs.id = CASE WHEN sa.payload->>'from' ~ '^[0-9]+$' THEN (sa.payload->>'from')::bigint END
               WHERE sa.record_id = r.id AND sa.type = 'status_change' AND sa.created_at >= ${tParam}
               ORDER BY sa.created_at, sa.id
               LIMIT 1), ${current})`;
}

/** Что считать у задач на момент ref: все открытые, просроченные или со сроком в этот день. */
type TaskSlice = 'open' | 'overdue' | 'dueToday';

/**
 * Задачи на момент ref. dayStart — начало суток ref в поясе аккаунта.
 *
 * «Просрочено» — день срока уже прошёл (граница — начало суток, как в списке
 * задач). «Срок сегодня» — только незакрытые: выполненная задача делом на
 * сегодня не числится, и плитка «Срок сегодня 1» расходилась с «Мой день —
 * свободно» (жучок №115).
 */
async function taskSelection(
  taskTypeId: number, viewer: Viewer, opts: OverviewOptions, slice: TaskSlice, ref: Date, dayStart: Date,
  dayEnd: Date,
  /** true — точка в прошлом: исполнитель и срок берутся на момент ref из ленты (GitLab #47). */
  asOf = false
) {
  const acc = await accountId();
  const params: unknown[] = [acc, taskTypeId, ref.toISOString()];
  // Срок на момент ref нужен только «Просрочено» и «Срок сегодня».
  const dueCol = asOf && slice !== 'open' ? 'due_t.due_at' : 'r.due_at';
  const dueJoin = dueCol === 'r.due_at' ? '' : dueAtLateralSql('$3');
  let due = '';
  if (slice === 'overdue') due = ` AND ${dueCol} < $${params.push(dayStart.toISOString())}`;
  if (slice === 'dueToday') {
    const from = params.push(dayStart.toISOString());
    const to = params.push(dayEnd.toISOString());
    due = ` AND ${dueCol} >= $${from} AND ${dueCol} < $${to}`;
  }
  const scope = await buildTaskScope(viewer, opts, params, asOf ? '$3' : undefined);
  const fromSql = `FROM records r
       LEFT JOIN statuses s ON s.id = r.status_id
       ${dueJoin}
      WHERE r.account_id = $1 AND r.object_type_id = $2
        AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
        AND ${openAtSql('$3')}${due}
        ${scope}`;
  return { fromSql, params };
}

async function countTasksAt(
  taskTypeId: number, viewer: Viewer, opts: OverviewOptions, slice: TaskSlice, ref: Date, dayStart: Date,
  dayEnd: Date,
  /** true — точка в прошлом: исполнитель и срок берутся на момент ref из ленты (GitLab #47). */
  asOf = false
): Promise<number> {
  const { fromSql, params } = await taskSelection(taskTypeId, viewer, opts, slice, ref, dayStart, dayEnd, asOf);
  const row = (await pool.query(
    `SELECT COUNT(r.id)::int AS n
       ${fromSql}`,
    params
  )).rows[0] as { n: number } | undefined;
  return row?.n ?? 0;
}

// ─── KPI: сделки (пайплайн / конверсия) ───────────────────────────────────────

interface PipelineAt {
  /** Сумма открытых сделок на момент ref (0, если открытых сделок с суммой нет). */
  sum: number;
  open: number;
  withAmount: number;
}

/**
 * Пайплайн — деньги в открытых сделках на момент ref, а не сделок, созданных
 * за период. Было (жучок №115): «Пайплайн 0 ₽» при 116 открытых сделках —
 * считались только созданные за неделю, а сумма бралась строгим шаблоном и
 * пропускала «1 500 000». Разбор суммы — общий с воронкой (amount-sql.ts).
 */
async function pipelineSelection(
  dealTypeId: number, viewer: Viewer, opts: OverviewOptions, ref: Date,
  /** true — точка в прошлом: сумма и участники на момент ref из ленты (GitLab #47). */
  asOf = false
) {
  const acc = await accountId();
  const params: unknown[] = [acc, dealTypeId, ref.toISOString()];
  const scope = overviewScopeSql(viewer, opts, params, asOf ? '$3' : undefined);
  const fromSql = `FROM records r
       LEFT JOIN statuses s ON s.id = r.status_id
       ${asOf ? amountAtLateralSql('$3') : ''}
      WHERE r.account_id = $1 AND r.object_type_id = $2
        AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
        AND ${NOT_DUPLICATE_SQL}
        AND ${asOf ? openAtSql('$3', 'deal') : `r.created_at < $3 AND ${DEAL_OPEN_SQL}`}
        ${scope}`;
  return { fromSql, params };
}

async function pipelineAt(
  dealTypeId: number, viewer: Viewer, opts: OverviewOptions, ref: Date,
  /** true — точка в прошлом: сумма и участники на момент ref из ленты (GitLab #47). */
  asOf = false
): Promise<PipelineAt> {
  const { fromSql, params } = await pipelineSelection(dealTypeId, viewer, opts, ref, asOf);
  const amount = asOf ? amountAtSql() : amountSql('r');
  const row = (await pool.query(
    `SELECT COALESCE(SUM(${amount}), 0)::float AS sum,
            COUNT(r.id)::int AS "open",
            COUNT(${amount})::int AS "withAmount"
       ${fromSql}`,
    params
  )).rows[0] as { sum: number | null; open: number; withAmount: number } | undefined;
  const withAmount = row?.withAmount ?? 0;
  return { sum: Number(row?.sum ?? 0), open: row?.open ?? 0, withAmount };
}

/**
 * Конверсия по сделкам, СОЗДАННЫМ в окне [from,to): won/(won+lost)*100.
 * null — в окне не закрылась ни одна сделка: 0% там читается как провал,
 * хотя считать просто нечего.
 */
async function conversionSelection(
  dealTypeId: number, viewer: Viewer, opts: OverviewOptions, from: Date, to: Date
) {
  const acc = await accountId();
  const params: unknown[] = [acc, dealTypeId, from.toISOString(), to.toISOString()];
  const scope = overviewScopeSql(viewer, opts, params);
  const fromSql = `FROM records r
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.account_id = $1 AND r.object_type_id = $2
        AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
        AND r.created_at >= $3 AND r.created_at < $4
        AND ${NOT_DUPLICATE_SQL}
        AND ${DEAL_OUTCOME_SQL} IN ('won', 'lost')
        ${scope}`;
  return { fromSql, params };
}

async function conversionInWindow(
  dealTypeId: number, viewer: Viewer, opts: OverviewOptions, from: Date, to: Date
): Promise<number | null> {
  const { fromSql, params } = await conversionSelection(dealTypeId, viewer, opts, from, to);
  const row = (await pool.query(
    `SELECT COUNT(*) FILTER (WHERE ${DEAL_OUTCOME_SQL} = 'won')::int  AS won,
            COUNT(*) FILTER (WHERE ${DEAL_OUTCOME_SQL} = 'lost')::int AS lost
       ${fromSql}`,
    params
  )).rows[0] as { won: number; lost: number } | undefined;
  return conversionPercent(row?.won ?? 0, row?.lost ?? 0);
}

/** «у 3 из 116» — сколько открытых сделок вообще с суммой. */
function pipelineNote(cur: PipelineAt): string | undefined {
  if (!cur.open) return t('открытых сделок нет');
  if (cur.withAmount === cur.open) return t('{count} открытых', { count: cur.open });
  return t('сумма указана у {withAmount} из {open} открытых', { withAmount: cur.withAmount, open: cur.open });
}

// ─── «Мой день»: выбранные задачи и личные сделки ────────────────────────────

const MY_DAY_LIMIT = 6;

function taskKpiLabelsFor(mode: ResolvedTaskViewScope['mode']): { open: string; today: string; overdue: string } {
  switch (mode) {
    case 'mine':
      return { open: t('Открытые задачи (мои)'), today: t('Срок сегодня (мои)'), overdue: t('Просрочено — всего (мои)') };
    case 'created':
      return { open: t('Открытые задачи (я постановщик)'), today: t('Срок сегодня (я постановщик)'), overdue: t('Просрочено — всего (я постановщик)') };
    case 'watching':
      return { open: t('Открытые задачи (наблюдаю)'), today: t('Срок сегодня (наблюдаю)'), overdue: t('Просрочено — всего (наблюдаю)') };
    case 'user':
      return { open: t('Открытые задачи (сотрудника)'), today: t('Срок сегодня (сотрудника)'), overdue: t('Просрочено — всего (сотрудника)') };
    case 'all':
      return { open: t('Открытые задачи (все)'), today: t('Срок сегодня (все)'), overdue: t('Просрочено — всего (все)') };
  }
}

// ─── Главный агрегатор ────────────────────────────────────────────────────────

/**
 * Собрать данные дашборда. Возвращает OverviewData строго под контракт фронта.
 * dateFrom/dateTo окна и предыдущего окна считаются по period; scope/teamId
 * управляют видимостью сделок; taskScope выбирает исполнителя задач.
 */
export async function getOverview(viewer: Viewer, opts: OverviewOptions): Promise<OverviewData> {
  const acc = await accountId();
  const now = opts.now ?? new Date();
  // «Сегодня» — в поясе смотрящего: личный → организация → браузер (X-Time-Zone).
  const tzForWindow = await datesTimeZone(viewer.userId || null);
  const days = periodDays(opts.period);
  const win = periodWindow(opts.period, now, tzForWindow);

  // Типы объектов: задачи (task) и сделки (deal). Если типа нет — пустые срезы.
  const taskOt = await getObjectTypeByKey('task');
  const dealOt = await getObjectTypeByKey('deal');
  const taskTypeId = taskOt?.id ?? null;
  const dealTypeId = dealOt?.id ?? null;

  // Границы «сегодня» — в часовом поясе смотрящего, а не сервера: сервер живёт
  // в UTC, и у московской/якутской компании задача в 01:00 попадала во вчера.
  const todayStart = zonedDayStart(now, tzForWindow);
  const todayEnd = shiftZonedDayStart(todayStart, tzForWindow, 1);

  const kpis: OverviewKpi[] = [];

  /**
   * Срез в подписи плитки.
   *
   * По умолчанию дашборд считает «мои» задачи, а список в разделе показывает
   * все: 11 против 4755. Числа верные, но выглядят как ошибка, потому что
   * нигде не сказано, что это разные множества. Пишем это прямо в подписи.
   */
  const taskMode: ResolvedTaskViewScope['mode'] = opts.taskScope ?? 'mine';
  const taskKpiLabels = taskKpiLabelsFor(taskMode);

  /*
   * Точка сравнения «было» — конец дня сравнения (win.prevTo = prevDayStart + 1д):
   * для «Сегодня» — конец вчерашнего дня (= начало сегодня), для «Недели» —
   * конец дня 7 дней назад, для «Месяца» — 30 дней назад, для «Квартала» — 90.
   *
   * Было (GitLab #47): брали `now − lenMs` (при открытии Обзора в 07:30 утра —
   * вчера в 07:30), поэтому открытая сделка или задача, созданная вчера днём,
   * не попадала в «к вчера», и «Пайплайн» со «Сроком сегодня» показывали
   * «сравнивать не с чем». Граница календарного дня сравнения — prevDayStart,
   * поэтому «Просрочено» по-прежнему не сравнивается само с собой (жучок №170).
   */
  const prevDayStart = shiftZonedDayStart(todayStart, tzForWindow, -days);
  const prevRef = win.prevTo;

  if (taskTypeId != null) {
    const [openCur, openPrev, dueCur, duePrev, overdueCur, overduePrev] = await Promise.all([
      countTasksAt(taskTypeId, viewer, opts, 'open', now, todayStart, todayEnd),
      countTasksAt(taskTypeId, viewer, opts, 'open', prevRef, prevDayStart, prevRef, true),
      countTasksAt(taskTypeId, viewer, opts, 'dueToday', now, todayStart, todayEnd),
      countTasksAt(taskTypeId, viewer, opts, 'dueToday', prevRef, prevDayStart, prevRef, true),
      countTasksAt(taskTypeId, viewer, opts, 'overdue', now, todayStart, todayEnd),
      countTasksAt(taskTypeId, viewer, opts, 'overdue', prevRef, prevDayStart, prevRef, true),
    ]);
    /*
     * В подписи — база отсчёта, а не только срез: «Открытые задачи 1» и
     * «Просрочено 1 898» стояли рядом и читались как ошибка. Все три плитки —
     * снимок на момент, период задаёт лишь точку сравнения.
     */
    kpis.push({ key: 'openTasks', label: taskKpiLabels.open, value: openCur, prevValue: openPrev, format: 'number' });
    kpis.push({ key: 'todayDue', label: taskKpiLabels.today, value: dueCur, prevValue: duePrev, format: 'number' });
    kpis.push({
      key: 'overdue',
      label: taskKpiLabels.overdue,
      value: overdueCur,
      prevValue: overduePrev,
      format: 'number',
      invertDelta: true,
    });
  }

  /*
   * «Сумма сделки» скрыта от роли — денежных срезов нет вовсе: ни пайплайна,
   * ни топа ответственных по выигранному, ни топа сделок. Сумма по одной
   * открытой сделке и «крупнейшие сделки» — это её значение и порядок значений
   * (проверка путей утечки к жучкам №235–237).
   */
  const dealAmountHidden = dealTypeId != null
    && (await hiddenFieldKeys(dealTypeId, viewer.role)).has('amount');

  if (dealTypeId != null) {
    const [pipeCur, pipePrev, convCur, convPrev] = await Promise.all([
      dealAmountHidden ? null : pipelineAt(dealTypeId, viewer, opts, now),
      dealAmountHidden ? null : pipelineAt(dealTypeId, viewer, opts, prevRef, true),
      conversionInWindow(dealTypeId, viewer, opts, win.from, win.to),
      conversionInWindow(dealTypeId, viewer, opts, win.prevFrom, win.prevTo),
    ]);
    if (pipeCur && pipePrev) {
      kpis.push({ key: 'pipeline', label: t('Пайплайн'), value: pipeCur.sum, prevValue: pipePrev.sum, format: 'money', note: pipelineNote(pipeCur) });
    }
    // Подпись называет базу расчёта: иначе 0% читается как «всё провалено»,
    // хотя за период просто не закрылось ни одной сделки.
    kpis.push({
      key: 'conversion',
      label: t('Конверсия сделок периода'),
      value: convCur,
      prevValue: convPrev,
      format: 'percent',
    });
  }

  const [myDay, upcomingDeadlines, topOwners, topDeals] = await Promise.all([
    buildMyDay(viewer, opts, taskTypeId, dealTypeId, now, todayStart, todayEnd, dealAmountHidden),
    buildUpcomingDeadlines(acc, viewer, opts, now),
    dealTypeId != null && !dealAmountHidden ? buildTopOwners(dealTypeId, viewer, opts, win.from, win.to) : Promise.resolve([]),
    dealTypeId != null && !dealAmountHidden ? buildTopDeals(dealTypeId, viewer, opts, now) : Promise.resolve([]),
  ]);

  return {
    window: { dateFrom: win.from.toISOString(), dateTo: win.to.toISOString(), timeZone: tzForWindow },
    kpis, myDay, upcomingDeadlines, topOwners, topDeals,
  };
}

// ─── myDay ────────────────────────────────────────────────────────────────────

type DayList = 'todayTasks' | 'overdueTasks' | 'myDeals';

/** В «Моём дне» исполнитель всегда я. Фильтр команды общий для задач и сделок. */
async function dayPage(
  viewer: Viewer, opts: OverviewOptions, kind: DayList, typeId: number | null,
  now: Date, todayStart: Date, todayEnd: Date, amountHidden: boolean, page: number, limit: number,
): Promise<OverviewPage> {
  if (typeId == null) return { rows: [], total: 0 };
  const selection = kind === 'myDeals'
    ? await pipelineSelection(typeId, viewer, { ...opts, scope: 'mine' }, now)
    : await taskSelection(
      typeId, viewer, { ...opts, taskScope: 'mine', taskUserId: undefined },
      kind === 'todayTasks' ? 'dueToday' : 'overdue', now, todayStart, todayEnd,
    );
  // Для задач команду уже учитывает buildTaskScope. Общий срез сделок «Мои»
  // по-прежнему не ограничивает остальные плитки и отчёты.
  if (kind === 'myDeals' && opts.teamId != null) {
    selection.fromSql += ` AND r.team_id = $${selection.params.push(opts.teamId)}`;
  }
  return overviewPage(selection, kind, page, limit, kind === 'myDeals' && !amountHidden);
}

async function buildMyDay(
  viewer: Viewer, opts: OverviewOptions, taskTypeId: number | null, dealTypeId: number | null,
  now: Date, todayStart: Date, todayEnd: Date, dealAmountHidden: boolean,
): Promise<OverviewData['myDay']> {
  const preview = (kind: DayList) => dayPage(
    viewer, opts, kind, kind === 'myDeals' ? dealTypeId : taskTypeId,
    now, todayStart, todayEnd, dealAmountHidden, 1, MY_DAY_LIMIT,
  );
  const [todayTasks, overdueTasks, myDeals] = await Promise.all([
    preview('todayTasks'), preview('overdueTasks'), preview('myDeals'),
  ]);
  return {
    todayTasks: todayTasks.rows,
    overdueTasks: overdueTasks.rows,
    myDeals: myDeals.rows,
    totals: { todayTasks: todayTasks.total, overdueTasks: overdueTasks.total, myDeals: myDeals.total },
  };
}

/** Список за числом в «Обзоре». Условия плиток повторно не конструируем. */
export async function getOverviewRecords(
  viewer: Viewer, opts: OverviewOptions & {
    kind: OverviewList; stage?: string; ownerId?: number; ownerName?: string; page: number; limit: number;
  },
): Promise<OverviewPage> {
  const { kind, page, limit } = opts;
  const now = opts.now ?? new Date();
  if (kind === 'deadlines') {
    return overviewPage(await deadlineSelection(await accountId(), viewer, opts, now), kind, page, limit);
  }
  const task = kind === 'todayTasks' || kind === 'overdueTasks';
  const type = await getObjectTypeByKey(task ? 'task' : 'deal');
  if (!type) return { rows: [], total: 0 };
  const amountHidden = task || (await hiddenFieldKeys(type.id, viewer.role)).has('amount');
  if (kind === 'stage') {
    // Тот же набор статусов и тот же срез, что и у getFunnel. Без ключа — все стадии в работе.
    const params: unknown[] = [await accountId(), type.id, type.status_set_id];
    const scope = overviewScopeSql(viewer, opts, params);
    const stage = opts.stage == null ? '' : `AND s.key = $${params.push(opts.stage)}`;
    const fromSql = `FROM records r JOIN statuses s ON s.id = r.status_id
      WHERE r.account_id = $1 AND r.object_type_id = $2
        AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
        AND s.status_set_id = $3 AND ${DEAL_OPEN_SQL} ${stage}
        AND ${NOT_DUPLICATE_SQL}
        ${scope}`;
    return overviewPage({ fromSql, params }, kind, page, limit, !amountHidden);
  }
  if (kind === 'pipeline' || kind === 'topDeals' || kind === 'wonDeals') {
    if (amountHidden) throw Object.assign(new Error('Сумма сделки скрыта'), { status: 403 });
    if (kind === 'wonDeals') {
      const window = periodWindow(opts.period, now, await datesTimeZone(viewer.userId || null));
      const deals = await wonSelection(type.id, viewer, opts, window.from, window.to);
      if (opts.ownerId != null) {
        deals.fromSql += ` AND own_u.owner_id = $${deals.params.push(opts.ownerId)}`;
      } else if (opts.ownerName != null) {
        // Без пользователя в системе группой служит «Без ответственного».
        const unassigned = opts.ownerName === 'Без ответственного' || opts.ownerName === t('Без ответственного');
        deals.fromSql += unassigned
          ? ` AND own_u.owner_id IS NULL`
          : ` AND own_u.owner_id IS NULL AND COALESCE(CASE WHEN own_u.owner_id IS NOT NULL THEN ${displayNameSql('u')} END, 'Без ответственного') = $${deals.params.push(opts.ownerName)}`;
      }
      return overviewPage(deals, kind, page, limit, true);
    }
    return overviewPage(await pipelineSelection(type.id, viewer, opts, now), kind, page, limit, true);
  }
  const tz = await datesTimeZone(viewer.userId || null);
  if (kind === 'conversion') {
    const { from, to } = periodWindow(opts.period, now, tz);
    return overviewPage(await conversionSelection(type.id, viewer, opts, from, to), kind, page, limit);
  }
  const today = periodWindow('today', now, tz);
  return dayPage(viewer, opts, kind, type.id, now, today.from, today.to, amountHidden, page, limit);
}

// ─── upcomingDeadlines ────────────────────────────────────────────────────────

const UPCOMING_LIMIT = 10;
const UPCOMING_DAYS = 7;

/**
 * Записи всех типов с due_at ∈ [now, now+7д], активные (для сделок — без исхода и дублей),
 * по возрастанию due_at. Скоуп/видимость — buildScope (без объектного row_scope,
 * т.к. срез кросс-типовой; member ограничен memberScopeSql/scope).
 */
async function deadlineSelection(
  acc: number, viewer: Viewer, opts: OverviewOptions, now: Date
) {
  const horizon = new Date(now.getTime() + UPCOMING_DAYS * DAY_MS);
  const params: unknown[] = [acc, now.toISOString(), horizon.toISOString()];
  const otherRecordScope = overviewScopeSql(viewer, opts, params);
  const taskTeam = opts.teamId == null ? '' : ` AND (ot.key <> 'task' OR r.team_id = $${params.push(opts.teamId)})`;
  const scope = `${recordReadScopeSql(viewer, params)}
    ${taskViewScopeSql(await resolveTaskViewScope(viewer, opts), params)}
    ${taskTeam}
    AND (ot.key = 'task' OR (${otherRecordScope.trim().replace(/^AND\s+/, '') || 'TRUE'}))`;
  const fromSql = `FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       JOIN statuses s ON s.id = r.status_id
      WHERE r.account_id = $1
        AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
        AND r.due_at >= $2 AND r.due_at < $3
        AND ((ot.key <> 'deal' AND s.active = true)
          OR (ot.key = 'deal' AND ${DEAL_OPEN_SQL} AND ${NOT_DUPLICATE_SQL}))
        ${scope}`;
  return { fromSql, params };
}

async function buildUpcomingDeadlines(
  acc: number, viewer: Viewer, opts: OverviewOptions, now: Date
): Promise<UpcomingDeadline[]> {
  const { fromSql, params } = await deadlineSelection(acc, viewer, opts, now);
  const rows = (await pool.query(
    `SELECT r.id, r.title, ot.key AS "objectTypeKey",
            r.due_at AS "dueAt", s.name AS "statusName"
       ${fromSql}
      ORDER BY r.due_at ASC, r.id DESC
      LIMIT ${UPCOMING_LIMIT}`,
    params
  )).rows as Array<{ id: number; title: string; objectTypeKey: string; dueAt: Date | string | null; statusName: string | null }>;

  return rows.map((r): UpcomingDeadline => ({
    id: Number(r.id),
    title: r.title,
    objectTypeKey: r.objectTypeKey,
    dueAt: r.dueAt == null ? null : (r.dueAt instanceof Date ? r.dueAt.toISOString() : String(r.dueAt)),
    statusName: r.statusName ?? null,
  }));
}

// ─── topOwners ────────────────────────────────────────────────────────────────

const TOP_LIMIT = 5;

/**
 * Топ-5 ответственных по сумме выигранных сделок (исход 'won'), созданных
 * в окне. Ответственный — как в getFunnel: первый исполнитель или имя из Planfix.
 */
async function wonSelection(
  dealTypeId: number, viewer: Viewer, opts: OverviewOptions, from: Date, to: Date,
) {
  const { fromSql, params } = await conversionSelection(dealTypeId, viewer, opts, from, to);
  return {
    params,
    fromSql: `FROM (
                SELECT r.id, r.data, r.due_at ${fromSql} AND ${DEAL_OUTCOME_SQL} = 'won'
              ) r
              LEFT JOIN LATERAL (
                SELECT ra.user_id AS owner_id FROM record_assignees ra
                 WHERE ra.record_id = r.id AND ra.role = 'assignee' ORDER BY ra.assigned_seq ASC, ra.user_id ASC LIMIT 1) own_u ON true
              LEFT JOIN users u ON u.id = own_u.owner_id
              WHERE TRUE`,
  };
}

async function buildTopOwners(
  dealTypeId: number, viewer: Viewer, opts: OverviewOptions, from: Date, to: Date,
): Promise<TopOwner[]> {
  const { fromSql, params } = await wonSelection(dealTypeId, viewer, opts, from, to);
  const rows = (await pool.query(
    `SELECT own_u.owner_id AS "userId",
            COALESCE(CASE WHEN own_u.owner_id IS NOT NULL THEN ${displayNameSql('u')} END, 'Без ответственного') AS name,
            COALESCE(SUM(${amountSql('r')}), 0)::float AS "wonSum",
            COUNT(r.id)::int AS count
       ${fromSql}
      GROUP BY 1, 2
      ORDER BY "wonSum" DESC, count DESC, 1, 2
      LIMIT ${TOP_LIMIT}`,
    params
  )).rows as Array<{ userId: number | null; name: string; wonSum: number; count: number }>;

  return rows.map((r): TopOwner => ({
    userId: r.userId == null ? null : Number(r.userId),
    name: r.userId == null ? t('Без ответственного') : r.name,
    wonSum: Number(r.wonSum),
    count: Number(r.count),
  }));
}

// ─── topDeals ─────────────────────────────────────────────────────────────────

/** Открытые сделки без фильтра по дате создания, как в полном списке. */
async function buildTopDeals(
  dealTypeId: number, viewer: Viewer, opts: OverviewOptions, now: Date,
): Promise<TopDeal[]> {
  const selection = await pipelineSelection(dealTypeId, viewer, opts, now);
  const { rows } = await overviewPage(selection, 'topDeals', 1, TOP_LIMIT, true);
  return rows.map(({ id, title, statusName, data }) => ({ id, title, statusName, amount: data.amount ?? null }));
}
