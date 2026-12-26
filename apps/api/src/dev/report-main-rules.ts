// Правила экрана «Отчёты» без базы (GitLab #396): из чего складываются скорость,
// возвраты, время на каждом шаге пути и узкое место.
//
// Время шага — сколько задача провела на нём всего, считая повторные заходы. В среднее
// идут задачи, которые в этом отрезке времени шаг прошли; кто стоит сейчас — отдельно.

const DAY_MS = 86_400_000;
/** Прошла шаг быстрее — значит, её провели сразу через несколько шагов: о времени шага она не говорит. */
const PASSED_THROUGH_MS = 60_000;

export type FlowStage = 'backlog' | 'active' | 'review' | 'done' | 'cancelled';
export type StepKey = 'triage' | 'backlog' | 'work' | 'review' | 'release';
export const STEP_KEYS: readonly StepKey[] = ['triage', 'backlog', 'work', 'review', 'release'];

/** Сколько дней на шаге — в пределах нормы. null — сравнивать не с чем: в бэклоге задача ждёт очереди. */
export const STEP_NORM_DAYS: Record<StepKey, number | null> = { triage: 1, backlog: null, work: 5, review: 1, release: 2 };
/** По скольким задачам шаг уже можно назвать узким местом: одна застрявшая — ещё не правило. */
export const MIN_BOTTLENECK_SAMPLES = 3;
/** Сколько возвратов за спринт — ещё не повод разбираться. */
export const RETURNS_GOAL = 2;

export interface StageEvent { at: number; stage: FlowStage }
export interface StageSegment { stage: FlowStage; from: number; to: number | null }

/** Задача со всем, что нужно отчёту. Времена — миллисекунды. */
export interface FlowTask {
  id: number;
  createdAt: number;
  /** Открыта: статус не конечный и карточка не в «Готово». */
  open: boolean;
  done: boolean;
  cancelled: boolean;
  /** Стадия по статусу и с какого времени он стоит — для задач без истории переходов. */
  stage: FlowStage;
  stageSince: number;
  estimate: number | null;
  /** Ждёт решения в «Разборе». */
  inTriage: boolean;
  triagedAt: number | null;
  sprintAt: number | null;
  testAt: number | null;
  prodAt: number | null;
  events: readonly StageEvent[];
  returns: readonly number[];
}

/** Стадия колонки или статуса. «Ожидание» — та же работа: задачу взяли и ещё не сдали. */
export function stageOf(raw: string | null | undefined): FlowStage | null {
  switch (raw) {
    case 'backlog': case 'new': return 'backlog';
    case 'active': case 'waiting': case 'in_progress': return 'active';
    case 'review': case 'done': case 'cancelled': return raw;
    default: return null;
  }
}

/** Где задача была: от создания до последнего перехода. Повтор той же стадии отрезок не рвёт. */
export function segmentsOf(task: Pick<FlowTask, 'createdAt' | 'events'>): StageSegment[] {
  const out: StageSegment[] = [{ stage: 'backlog', from: task.createdAt, to: null }];
  for (const e of [...task.events].sort((a, b) => a.at - b.at)) {
    const last = out[out.length - 1]!;
    if (last.stage === e.stage) continue;
    last.to = Math.max(last.from, e.at);
    out.push({ stage: e.stage, from: last.to, to: null });
  }
  return out;
}

const firstStart = (segments: readonly StageSegment[]): number | null =>
  segments.find((s) => s.stage === 'active')?.from ?? null;

/** Когда задачу сделали: последний приход в «Готово», а без истории — время статуса. */
export function doneAtOf(task: FlowTask): number | null {
  if (!task.done) return null;
  const last = segmentsOf(task).filter((s) => s.stage === 'done').at(-1);
  return last?.from ?? task.stageSince;
}

interface Passed { ms: number; at: number }

function passedStage(segments: readonly StageSegment[], stage: FlowStage): Passed | null {
  const own = segments.filter((s) => s.stage === stage);
  const last = own[own.length - 1];
  // Стоит на шаге до сих пор — время ещё не известно.
  if (last?.to == null) return null;
  return { ms: own.reduce((n, s) => n + (s.to! - s.from), 0), at: last.to };
}

/** Прошла ли задача шаг, за сколько и когда. */
export function passedStep(task: FlowTask, step: StepKey): Passed | null {
  if (task.cancelled) return null;
  const span = (from: number | null, to: number | null): Passed | null => (from == null || to == null || to < from ? null : { ms: to - from, at: to });
  let result: Passed | null;
  switch (step) {
    case 'triage': result = task.inTriage ? null : span(task.createdAt, task.triagedAt); break;
    case 'backlog': {
      const starts = [task.sprintAt, firstStart(segmentsOf(task))].filter((t): t is number => t != null);
      result = task.inTriage || !starts.length ? null : span(task.triagedAt ?? task.createdAt, Math.min(...starts));
      break;
    }
    case 'work': result = passedStage(segmentsOf(task), 'active'); break;
    case 'review': result = passedStage(segmentsOf(task), 'review'); break;
    default: result = span(task.testAt, task.prodAt);
  }
  return result && result.ms >= PASSED_THROUGH_MS ? result : null;
}

/** С какого времени задача стоит на шаге сейчас; null — не на нём. */
export function standsSince(task: FlowTask, step: StepKey): number | null {
  if (task.cancelled) return null;
  if (step === 'release') return task.testAt != null && task.prodAt == null ? task.testAt : null;
  if (!task.open) return null;
  if (step === 'triage') return task.inTriage ? task.createdAt : null;
  if (task.inTriage) return null;
  const last = segmentsOf(task).at(-1)!;
  const now = task.events.length ? last : { stage: task.stage, from: task.stageSince };
  if (step === 'backlog') return now.stage === 'backlog' && task.sprintAt == null ? Math.max(now.from, task.triagedAt ?? 0) : null;
  return now.stage === (step === 'work' ? 'active' : 'review') ? now.from : null;
}

export interface Window { from: number; to: number }
const inside = (at: number, w: Window): boolean => at >= w.from && at < w.to;
export const round1 = (n: number): number => Math.round(n * 10) / 10;
const days = (ms: number): number => ms / DAY_MS;
const average = (list: readonly number[]): number | null => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

export interface TaskDays { id: number; days: number }

export interface PathStep {
  key: StepKey;
  avgDays: number | null;
  normDays: number | null;
  /** Задачи, прошедшие шаг за отрезок, — по ним и посчитано среднее. Сначала самые долгие. */
  passed: TaskDays[];
  /** Сколько задач стоит на шаге сейчас. */
  standing: number;
  /** Они же, сначала самые давние; список ограничен. */
  standingTasks: TaskDays[];
}

/** Больше строк «стоит сейчас» ответ не несёт: сколько их всего — в standing. */
export const STANDING_LIMIT = 500;

export function pathStep(tasks: readonly FlowTask[], key: StepKey, w: Window, now: number): PathStep {
  const passed: TaskDays[] = [];
  const standing: TaskDays[] = [];
  for (const task of tasks) {
    const p = passedStep(task, key);
    if (p && inside(p.at, w)) passed.push({ id: task.id, days: days(p.ms) });
    const since = standsSince(task, key);
    if (since != null) standing.push({ id: task.id, days: days(Math.max(0, now - since)) });
  }
  const avg = average(passed.map((p) => p.days));
  const tidy = (list: TaskDays[]): TaskDays[] => list.sort((a, b) => b.days - a.days || a.id - b.id).map((t) => ({ id: t.id, days: round1(t.days) }));
  return {
    key, avgDays: avg == null ? null : round1(avg), normDays: STEP_NORM_DAYS[key],
    passed: tidy(passed), standing: standing.length, standingTasks: tidy(standing).slice(0, STANDING_LIMIT),
  };
}

/** Узкое место — шаг, который сильнее других выходит за свою норму. Никто не вышел — его нет. */
export function bottleneckOf(steps: readonly PathStep[]): StepKey | null {
  let worst: { key: StepKey; over: number } | null = null;
  for (const s of steps) {
    if (s.avgDays == null || s.normDays == null || s.passed.length < MIN_BOTTLENECK_SAMPLES) continue;
    const over = s.avgDays / s.normDays;
    if (over > 1 && (!worst || over > worst.over)) worst = { key: s.key, over };
  }
  return worst?.key ?? null;
}

export interface CycleTime { toProd: boolean; avgDays: number | null; previousDays: number | null; tasks: TaskDays[] }

/** От взятия в работу до прода; у кого выкладок не видно — до «Готово». */
export function cycleTime(tasks: readonly FlowTask[], w: Window, previous: Window): CycleTime {
  const toProd = tasks.some((t) => t.prodAt != null && (inside(t.prodAt, w) || inside(t.prodAt, previous)));
  const finished = tasks.flatMap((task) => {
    if (task.cancelled) return [];
    const start = firstStart(segmentsOf(task));
    const end = toProd ? task.prodAt : doneAtOf(task);
    return start != null && end != null && end - start >= PASSED_THROUGH_MS ? [{ id: task.id, at: end, days: days(end - start) }] : [];
  });
  const of = (win: Window): TaskDays[] => finished.filter((f) => inside(f.at, win)).map(({ id, days: d }) => ({ id, days: d }));
  const own = of(w).sort((a, b) => b.days - a.days || a.id - b.id);
  const avg = average(own.map((t) => t.days));
  const before = average(of(previous).map((t) => t.days));
  return {
    toProd, avgDays: avg == null ? null : round1(avg), previousDays: before == null ? null : round1(before),
    tasks: own.map((t) => ({ id: t.id, days: round1(t.days) })),
  };
}

// --- Спринты и недели ---

export interface PeriodFacts { key: string; state: 'closed' | 'active'; doneIds: readonly number[] }
export type SpeedUnit = 'points' | 'tasks';

/**
 * Очки — только если оценки есть у половины сделанного в каждом спринте, иначе задачи.
 * Со спринтом без оценок столбик «0 очков» был бы неправдой: работа-то сделана.
 */
export function speedUnit(periods: readonly PeriodFacts[], estimate: (id: number) => number | null): { unit: SpeedUnit; estimated: 'all' | 'some' | 'none' } {
  const worked = periods.filter((p) => p.doneIds.length);
  const counts = worked.map((p) => p.doneIds.filter((id) => (estimate(id) ?? 0) > 0).length);
  const unit: SpeedUnit = worked.length > 0 && worked.every((p, i) => counts[i]! * 2 >= p.doneIds.length) ? 'points' : 'tasks';
  return { unit, estimated: unit === 'points' ? 'all' : counts.some((n) => n > 0) ? 'some' : 'none' };
}

export function periodValue(doneIds: readonly number[], unit: SpeedUnit, estimate: (id: number) => number | null): number {
  return unit === 'tasks' ? doneIds.length : round1(doneIds.reduce((n, id) => n + (estimate(id) ?? 0), 0));
}

export const averageValue = (values: readonly number[]): number | null => {
  const avg = average(values);
  return avg == null ? null : round1(avg);
};

/** День «ГГГГ-ММ-ДД» в миллисекунды начала суток UTC. */
export const dayStart = (day: string): number => Date.parse(`${day}T00:00:00Z`);

/**
 * Чем закончится идущий спринт: сделанное плюс обычный темп за оставшиеся дни, но не больше,
 * чем в спринте осталось. Расчёт тот же, что в шапке экрана «Спринт» (sprintForecast).
 */
export function paceOf(
  current: { done: number; open: number; endsOn: string | null }, closed: ReadonlyArray<{ value: number; days: number }>, now: number,
): number | null {
  const total = closed.reduce((n, p) => n + p.days, 0);
  if (!current.endsOn || total <= 0) return null;
  const left = Math.max(0, Math.ceil((dayStart(current.endsOn) + DAY_MS - now) / DAY_MS));
  const perDay = closed.reduce((n, p) => n + p.value, 0) / total;
  return round1(current.done + Math.min(current.open, Math.floor(perDay * left)));
}

/** Понедельники последних count недель, от старой к нынешней. */
export function weekWindows(count: number, now: number): Array<Window & { monday: string }> {
  const today = new Date(now);
  const monday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - ((today.getUTCDay() + 6) % 7));
  return Array.from({ length: count }, (_, i) => {
    const from = monday - (count - 1 - i) * 7 * DAY_MS;
    return { from, to: from + 7 * DAY_MS, monday: new Date(from).toISOString().slice(0, 10) };
  });
}
