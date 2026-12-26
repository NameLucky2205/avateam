// Чистые математические функции и типы для прогноза Монте-Карло (R5) по
// закрытым задачам за 12 недель с паузой на время отпуска (GitLab #343, #344).

import type { BoardKind } from './boards.js';
import {
  isBusinessDayUtc,
  isVacationDay,
  parseIsoDateUtc,
  round2,
  toIsoDateUtc,
  type ActorKind,
  type EffectiveCapacity,
} from './capacity.js';

export const FORECAST_HISTORY_WEEKS = 12;
export const MIN_FORECAST_HISTORY_WEEKS = 6;
export const DEFAULT_MC_TRIALS = 2000;
export const DEFAULT_MC_SEED = 343344;
export const MAX_MC_WEEKS = 104;

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

export interface WorkloadOpenTask {
  id: number;
  key: string;
  seq: number | null;
  title: string;
  statusKey: string;
  statusName: string;
  inProgress: boolean;
  priority: number | null;
  estimate: number | null;
  dueAt: string | null;
  projectId: number | null;
}

export interface ForecastHistogramBucket {
  weekOffset: number;
  weekEndingDate: string;
  probabilityPct: number;
  cumulativePct: number;
}

export interface MonteCarloResult {
  hasEnoughHistory: boolean;
  historyWeeks: number;
  weeklyThroughput: number;
  p50Weeks: number | null;
  p85Weeks: number | null;
  p95Weeks: number | null;
  p50Date: string | null;
  p85Date: string | null;
  p95Date: string | null;
  chanceByTargetPct: number | null;
  histogram: ForecastHistogramBucket[];
}

export interface AssigneeWorkloadForecast {
  userId: number;
  login: string;
  name: string;
  actorKind: ActorKind;
  openCount: number;
  inProgressCount: number;
  weeklyThroughput: number;
  weeklySeries: number[];
  closedLast12Weeks: number;
  historyWeeks: number;
  hasEnoughHistory: boolean;
  capacity: EffectiveCapacity;
  workloadUnits: number;
  capacityUnits: number;
  loadPct: number;
  overloaded: boolean;
  p50Weeks: number | null;
  p85Weeks: number | null;
  p50Date: string | null;
  p85Date: string | null;
  openTasks: WorkloadOpenTask[];
  canEditCapacity: boolean;
}

export interface WorkloadForecastSummary {
  humanCount: number;
  agentCount: number;
  overloadedHumanCount: number;
  humanOpenTasks: number;
  agentOpenTasks: number;
  humanWeeklyThroughput: number;
  agentWeeklyThroughput: number;
}

export interface WorkloadForecastResponse {
  generatedAt: string;
  weekScale: string[];
  minHistoryWeeks: number;
  humans: AssigneeWorkloadForecast[];
  agents: AssigneeWorkloadForecast[];
  summary: WorkloadForecastSummary;
}

export interface ReleaseTargetInfo {
  boardId: number;
  name: string;
  kind: BoardKind;
  projectId: number | null;
  projectName: string | null;
  endsOn: string | null;
  openCount: number;
}

export interface ReleaseForecastResponse {
  boardId: number | null;
  releaseName: string | null;
  projectId: number | null;
  targetDate: string | null;
  /** По какому срезу посчитан прогноз; «all» — по всем задачам. */
  slice?: 'all' | 'code' | 'nocode' | 'unsorted';
  discipline?: string | null;
  remainingTasks: number;
  hasEnoughHistory: boolean;
  historyWeeks: number;
  teamWeeklyThroughput: number;
  teamWeeklySeries: number[];
  p50Weeks: number | null;
  p85Weeks: number | null;
  p50Date: string | null;
  p85Date: string | null;
  chanceByTargetPct: number | null;
  histogram: ForecastHistogramBucket[];
  availableReleases: ReleaseTargetInfo[];
}

export interface WhatIfAssigneeImpact {
  userId: number;
  login: string;
  name: string;
  onVacation: boolean;
  hasEnoughHistory: boolean;
  currentOpenCount: number;
  newOpenCount: number;
  currentLoadPct: number;
  newLoadPct: number;
  overloadedAfter: boolean;
  baseP50Date: string | null;
  newP50Date: string | null;
  deltaP50Days: number | null;
  baseP85Date: string | null;
  newP85Date: string | null;
  deltaP85Days: number | null;
}

export interface WhatIfResponse {
  additionalTasks: number;
  targetUserId: number | null;
  recommendedAssignee: WhatIfAssigneeImpact | null;
  impacts: WhatIfAssigneeImpact[];
}

/** Детерминированный генератор псевдослучайных чисел Mulberry32 [0, 1). */
export function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Понедельник ISO-недели (UTC) в формате YYYY-MM-DD. */
export function weekMondayIso(date: Date): string {
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const shift = (utc.getUTCDay() + 6) % 7;
  utc.setUTCDate(utc.getUTCDate() - shift);
  return toIsoDateUtc(utc);
}

/** Шкала понедельников последних `weeks` ISO-недель (от старой к текущей). */
export function buildWeekScale(weeks: number = FORECAST_HISTORY_WEEKS, now: Date = new Date()): string[] {
  const curMonday = parseIsoDateUtc(weekMondayIso(now));
  const scale: string[] = [];
  for (let i = weeks - 1; i >= 0; i -= 1) {
    scale.push(toIsoDateUtc(new Date(curMonday.getTime() - i * WEEK_MS)));
  }
  return scale;
}

/** Сколько наблюдаемых ISO-недель прошло с первой закрытой задачи до текущей недели включительно. */
export function computeObservedHistoryWeeks(
  firstClosedAt: Date | string | null | undefined,
  now: Date = new Date(),
): number {
  if (!firstClosedAt) return 0;
  const firstDate = typeof firstClosedAt === 'string' ? new Date(firstClosedAt) : firstClosedAt;
  if (Number.isNaN(firstDate.getTime())) return 0;
  const firstMonday = parseIsoDateUtc(weekMondayIso(firstDate)).getTime();
  const currentMonday = parseIsoDateUtc(weekMondayIso(now)).getTime();
  if (firstMonday > currentMonday) return 1;
  return Math.floor((currentMonday - firstMonday) / WEEK_MS) + 1;
}

/**
 * Спроецировать количество рабочих дней (Пн–Пт) в календарную дату YYYY-MM-DD,
 * ставя прогноз на паузу на все рабочие дни активного отпуска [vacationFrom, vacationTo].
 */
export function projectWorkDaysToDate(
  startDate: Date,
  workDays: number,
  vacationFrom?: string | null,
  vacationTo?: string | null,
): string {
  const startUtc = parseIsoDateUtc(toIsoDateUtc(startDate));
  let remaining = Math.max(0, Math.ceil(workDays));
  if (remaining === 0) return toIsoDateUtc(startUtc);

  let cursor = startUtc.getTime();
  const maxSteps = 3660;
  for (let step = 0; step < maxSteps && remaining > 0; step += 1) {
    cursor += DAY_MS;
    const d = new Date(cursor);
    if (!isBusinessDayUtc(d)) continue;
    const iso = toIsoDateUtc(d);
    if (isVacationDay(iso, vacationFrom, vacationTo)) continue;
    remaining -= 1;
  }
  return toIsoDateUtc(new Date(cursor));
}

/** Сколько доступных рабочих дней (без выходных и отпуска) есть после startDate до targetDate включительно. */
export function countAvailableWorkDaysUntil(
  startDate: Date,
  targetDateIso: string,
  vacationFrom?: string | null,
  vacationTo?: string | null,
): number {
  const startIso = toIsoDateUtc(startDate);
  if (targetDateIso <= startIso) return 0;
  const startMs = parseIsoDateUtc(startIso).getTime();
  const endMs = parseIsoDateUtc(targetDateIso).getTime();
  const totalDays = Math.min(3660, Math.floor((endMs - startMs) / DAY_MS));
  let available = 0;
  for (let i = 1; i <= totalDays; i += 1) {
    const d = new Date(startMs + i * DAY_MS);
    if (!isBusinessDayUtc(d)) continue;
    if (isVacationDay(toIsoDateUtc(d), vacationFrom, vacationTo)) continue;
    available += 1;
  }
  return available;
}

export function diffCalendarDays(fromIso: string, toIso: string): number {
  const a = parseIsoDateUtc(fromIso).getTime();
  const b = parseIsoDateUtc(toIso).getTime();
  return Math.round((b - a) / DAY_MS);
}

/**
 * Чистая симуляция Монте-Карло по 12 недельным корзинам фактически закрытых задач.
 */
export function runMonteCarloForecast(opts: {
  remainingTasks: number;
  weeklyBuckets: readonly number[];
  historyWeeks: number;
  now?: Date;
  trials?: number;
  seed?: number;
  vacationFrom?: string | null;
  vacationTo?: string | null;
  targetDate?: string | null;
}): MonteCarloResult {
  const now = opts.now ?? new Date();
  const buckets = opts.weeklyBuckets.length > 0 ? opts.weeklyBuckets : [0];
  const sumClosed = buckets.reduce((acc, v) => acc + Math.max(0, v), 0);
  const weeklyThroughput = round2(sumClosed / buckets.length);
  const hasEnoughHistory = opts.historyWeeks >= MIN_FORECAST_HISTORY_WEEKS;

  if (!hasEnoughHistory) {
    return {
      hasEnoughHistory: false,
      historyWeeks: opts.historyWeeks,
      weeklyThroughput,
      p50Weeks: null,
      p85Weeks: null,
      p95Weeks: null,
      p50Date: null,
      p85Date: null,
      p95Date: null,
      chanceByTargetPct: null,
      histogram: [],
    };
  }

  const todayIso = toIsoDateUtc(now);
  if (opts.remainingTasks <= 0) {
    const chanceByTargetPct = opts.targetDate ? (todayIso <= opts.targetDate ? 100 : 0) : null;
    return {
      hasEnoughHistory: true,
      historyWeeks: opts.historyWeeks,
      weeklyThroughput,
      p50Weeks: 0,
      p85Weeks: 0,
      p95Weeks: 0,
      p50Date: todayIso,
      p85Date: todayIso,
      p95Date: todayIso,
      chanceByTargetPct,
      histogram: [{ weekOffset: 0, weekEndingDate: todayIso, probabilityPct: 100, cumulativePct: 100 }],
    };
  }

  if (sumClosed <= 0) {
    return {
      hasEnoughHistory: true,
      historyWeeks: opts.historyWeeks,
      weeklyThroughput: 0,
      p50Weeks: null,
      p85Weeks: null,
      p95Weeks: null,
      p50Date: null,
      p85Date: null,
      p95Date: null,
      chanceByTargetPct: opts.targetDate ? 0 : null,
      histogram: [],
    };
  }

  const trials = Math.max(100, Math.min(10_000, Math.trunc(opts.trials ?? DEFAULT_MC_TRIALS)));
  const rng = createMulberry32(opts.seed ?? DEFAULT_MC_SEED);
  const samples: number[] = new Array<number>(trials);
  const weekCounts = new Map<number, number>();

  for (let t = 0; t < trials; t += 1) {
    let rem = opts.remainingTasks;
    let w = 0;
    let finishedWeeks = MAX_MC_WEEKS + 1;
    while (rem > 0 && w < MAX_MC_WEEKS) {
      const sample = Math.max(0, buckets[Math.floor(rng() * buckets.length)] ?? 0);
      if (sample >= rem && sample > 0) {
        finishedWeeks = w + rem / sample;
        rem = 0;
        break;
      }
      rem -= sample;
      w += 1;
    }
    samples[t] = finishedWeeks;
    const bucketWeek = finishedWeeks <= MAX_MC_WEEKS ? Math.max(1, Math.ceil(finishedWeeks)) : MAX_MC_WEEKS + 1;
    weekCounts.set(bucketWeek, (weekCounts.get(bucketWeek) ?? 0) + 1);
  }

  samples.sort((a, b) => a - b);
  const at = (share: number): { weeks: number | null; date: string | null } => {
    const raw = samples[Math.min(trials - 1, Math.max(0, Math.ceil(share * trials) - 1))]!;
    if (raw > MAX_MC_WEEKS) return { weeks: null, date: null };
    return {
      weeks: round2(raw),
      date: projectWorkDaysToDate(now, Math.max(1, Math.ceil(raw * 5)), opts.vacationFrom, opts.vacationTo),
    };
  };
  const { weeks: p50Weeks, date: p50Date } = at(0.5);
  const { weeks: p85Weeks, date: p85Date } = at(0.85);
  const { weeks: p95Weeks, date: p95Date } = at(0.95);

  let chanceByTargetPct: number | null = null;
  if (opts.targetDate) {
    if (opts.targetDate < todayIso) {
      chanceByTargetPct = 0;
    } else {
      const availableWorkDays = countAvailableWorkDaysUntil(now, opts.targetDate, opts.vacationFrom, opts.vacationTo);
      let onTime = 0;
      for (const s of samples) {
        if (s <= MAX_MC_WEEKS && Math.max(1, Math.ceil(s * 5)) <= availableWorkDays) onTime += 1;
      }
      chanceByTargetPct = Math.round((onTime / trials) * 100);
    }
  }

  const sortedWeeks = [...weekCounts.keys()].filter((w) => w <= MAX_MC_WEEKS).sort((a, b) => a - b);
  const histogram: ForecastHistogramBucket[] = [];
  let cumulative = 0;
  for (const weekOffset of sortedWeeks.slice(0, 24)) {
    const count = weekCounts.get(weekOffset) ?? 0;
    cumulative += count;
    histogram.push({
      weekOffset,
      weekEndingDate: projectWorkDaysToDate(now, weekOffset * 5, opts.vacationFrom, opts.vacationTo),
      probabilityPct: round2((count / trials) * 100),
      cumulativePct: round2((cumulative / trials) * 100),
    });
  }

  return {
    hasEnoughHistory: true,
    historyWeeks: opts.historyWeeks,
    weeklyThroughput,
    p50Weeks,
    p85Weeks,
    p95Weeks,
    p50Date,
    p85Date,
    p95Date,
    chanceByTargetPct,
    histogram,
  };
}
