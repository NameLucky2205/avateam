// Чистое сравнение планов проекта («план тогда / план сейчас») и человекочитаемые
// сводки событий проектной истории (GitLab #160, #345).

import type { ProjectHistoryKind } from './project-history-log.js';

export type ProjectHealth = 'on_track' | 'at_risk' | 'off_track';

export const PROJECT_HEALTH_LABELS: Record<ProjectHealth, string> = {
  on_track: 'В графике',
  at_risk: 'Под риском',
  off_track: 'Отстаёт',
};

/** Порог свежести еженедельного апдейта проекта: старше 7 суток — нужен новый апдейт (#160). */
export const WEEKLY_UPDATE_CADENCE_DAYS = 7;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function isUpdateOverdue(
  lastUpdatedAt: string | Date | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!lastUpdatedAt) return true;
  const ts = lastUpdatedAt instanceof Date ? lastUpdatedAt.getTime() : Date.parse(String(lastUpdatedAt));
  if (!Number.isFinite(ts)) return true;
  return now.getTime() - ts > WEEKLY_UPDATE_CADENCE_DAYS * MS_PER_DAY;
}

export interface SnapshotMilestoneItem {
  boardId: number;
  name: string;
  kind: string;
  startsOn: string | null;
  endsOn: string | null;
  closedAt: string | null;
  totalTasks: number;
  doneTasks: number;
}

export interface SnapshotTaskItem {
  id: number;
  title: string;
  dueAt: string | null;
  statusKey: string | null;
  done: boolean;
}

export interface ProjectPlanState {
  id: number | null;
  isLive: boolean;
  label: string;
  capturedAt: string;
  plannedStartAt: string | null;
  plannedDueAt: string | null;
  ownerId: number | null;
  ownerName: string | null;
  milestones: SnapshotMilestoneItem[];
  tasks: SnapshotTaskItem[];
  taskCount: number;
  doneCount: number;
}

export interface MilestoneShiftDiff {
  boardId: number;
  name: string;
  kind: string;
  startsOnBefore: string | null;
  startsOnAfter: string | null;
  startsDeltaDays: number | null;
  endsOnBefore: string | null;
  endsOnAfter: string | null;
  endsDeltaDays: number | null;
  /** Главный сдвиг вехи: по дате окончания, а если её не меняли — по дате старта. */
  deltaDays: number | null;
  closedBefore: boolean;
  closedAfter: boolean;
  totalTasksBefore: number;
  totalTasksAfter: number;
  doneTasksBefore: number;
  doneTasksAfter: number;
  doneDelta: number;
}

export interface MilestoneProgressDiff {
  boardId: number;
  name: string;
  kind: string;
  totalTasksBefore: number;
  totalTasksAfter: number;
  doneTasksBefore: number;
  doneTasksAfter: number;
  doneDelta: number;
  totalDelta: number;
  closedBefore: boolean;
  closedAfter: boolean;
}

export interface TaskDueShiftDiff {
  id: number;
  title: string;
  dueBefore: string | null;
  dueAfter: string | null;
  deltaDays: number | null;
}

export interface ProjectPlansDiff {
  deadline: {
    startBefore: string | null;
    startAfter: string | null;
    startDeltaDays: number | null;
    startChanged: boolean;
    dueBefore: string | null;
    dueAfter: string | null;
    deltaDays: number | null;
    changed: boolean;
  };
  owner: {
    ownerBefore: { id: number | null; name: string | null };
    ownerAfter: { id: number | null; name: string | null };
    changed: boolean;
  };
  milestones: {
    added: SnapshotMilestoneItem[];
    removed: SnapshotMilestoneItem[];
    shifted: MilestoneShiftDiff[];
    progress: MilestoneProgressDiff[];
  };
  scope: {
    tasksBefore: number;
    tasksAfter: number;
    tasksDelta: number;
    doneBefore: number;
    doneAfter: number;
    doneDelta: number;
    addedTasks: SnapshotTaskItem[];
    removedTasks: SnapshotTaskItem[];
    shiftedTasks: TaskDueShiftDiff[];
  };
}

/** Календарный день YYYY-MM-DD в UTC для устойчивого подсчёта сдвига в днях. */
export function calendarDayKey(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const ts = Date.parse(trimmed);
  if (!Number.isFinite(ts)) return null;
  return new Date(ts).toISOString().slice(0, 10);
}

/** Разница календарных дат (after − before) в полных сутках; null, если одной из дат нет. */
export function diffCalendarDays(
  before: string | null | undefined,
  after: string | null | undefined,
): number | null {
  const bKey = calendarDayKey(before);
  const aKey = calendarDayKey(after);
  if (!bKey || !aKey) return null;
  const bMs = Date.parse(`${bKey}T00:00:00.000Z`);
  const aMs = Date.parse(`${aKey}T00:00:00.000Z`);
  if (!Number.isFinite(bMs) || !Number.isFinite(aMs)) return null;
  return Math.round((aMs - bMs) / MS_PER_DAY);
}

function formatRuDay(value: string | null | undefined): string {
  const day = calendarDayKey(value);
  if (!day) return 'не задан';
  const [y, m, d] = day.split('-');
  return `${d}.${m}.${y}`;
}

function formatSignedDays(delta: number | null): string {
  if (delta == null || delta === 0) return '';
  return ` (${delta > 0 ? `+${delta}` : String(delta)} дн.)`;
}

/** Оставляет в плане только доступные зрителю задачи и пересчитывает счётчики (#523). */
export function filterPlanTasksByAllowedIds(
  plan: ProjectPlanState,
  allowedIds: ReadonlySet<number>,
): ProjectPlanState {
  const tasks = plan.tasks.filter((t) => allowedIds.has(t.id));
  return {
    ...plan,
    tasks,
    taskCount: tasks.length,
    doneCount: tasks.filter((t) => t.done).length,
  };
}

/** Сравнить два состояния плана проекта: снимок А против снимка Б или «плана сейчас». */
export function diffProjectPlans(before: ProjectPlanState, after: ProjectPlanState): ProjectPlansDiff {
  const dueBeforeDay = calendarDayKey(before.plannedDueAt);
  const dueAfterDay = calendarDayKey(after.plannedDueAt);
  const startBeforeDay = calendarDayKey(before.plannedStartAt);
  const startAfterDay = calendarDayKey(after.plannedStartAt);

  const beforeMilestones = new Map(before.milestones.map((m) => [m.boardId, m]));
  const afterMilestones = new Map(after.milestones.map((m) => [m.boardId, m]));

  const addedMilestones = after.milestones.filter((m) => !beforeMilestones.has(m.boardId));
  const removedMilestones = before.milestones.filter((m) => !afterMilestones.has(m.boardId));
  const shiftedMilestones: MilestoneShiftDiff[] = [];
  const milestoneProgress: MilestoneProgressDiff[] = [];

  for (const mAfter of after.milestones) {
    const mBefore = beforeMilestones.get(mAfter.boardId);
    if (!mBefore) continue;
    const startsChanged = calendarDayKey(mBefore.startsOn) !== calendarDayKey(mAfter.startsOn);
    const endsChanged = calendarDayKey(mBefore.endsOn) !== calendarDayKey(mAfter.endsOn);
    const startsDeltaDays = diffCalendarDays(mBefore.startsOn, mAfter.startsOn);
    const endsDeltaDays = diffCalendarDays(mBefore.endsOn, mAfter.endsOn);
    const closedBefore = mBefore.closedAt != null;
    const closedAfter = mAfter.closedAt != null;
    const doneDelta = mAfter.doneTasks - mBefore.doneTasks;
    const totalDelta = mAfter.totalTasks - mBefore.totalTasks;

    if (startsChanged || endsChanged) {
      shiftedMilestones.push({
        boardId: mAfter.boardId,
        name: mAfter.name,
        kind: mAfter.kind,
        startsOnBefore: mBefore.startsOn,
        startsOnAfter: mAfter.startsOn,
        startsDeltaDays,
        endsOnBefore: mBefore.endsOn,
        endsOnAfter: mAfter.endsOn,
        endsDeltaDays,
        deltaDays: endsChanged ? endsDeltaDays : startsDeltaDays,
        closedBefore,
        closedAfter,
        totalTasksBefore: mBefore.totalTasks,
        totalTasksAfter: mAfter.totalTasks,
        doneTasksBefore: mBefore.doneTasks,
        doneTasksAfter: mAfter.doneTasks,
        doneDelta,
      });
    }

    if (doneDelta !== 0 || totalDelta !== 0 || closedBefore !== closedAfter) {
      milestoneProgress.push({
        boardId: mAfter.boardId,
        name: mAfter.name,
        kind: mAfter.kind,
        totalTasksBefore: mBefore.totalTasks,
        totalTasksAfter: mAfter.totalTasks,
        doneTasksBefore: mBefore.doneTasks,
        doneTasksAfter: mAfter.doneTasks,
        doneDelta,
        totalDelta,
        closedBefore,
        closedAfter,
      });
    }
  }

  const beforeTasks = new Map(before.tasks.map((t) => [t.id, t]));
  const afterTasks = new Map(after.tasks.map((t) => [t.id, t]));

  const addedTasks = after.tasks.filter((t) => !beforeTasks.has(t.id));
  const removedTasks = before.tasks.filter((t) => !afterTasks.has(t.id));
  const shiftedTasks: TaskDueShiftDiff[] = [];

  for (const tAfter of after.tasks) {
    const tBefore = beforeTasks.get(tAfter.id);
    if (!tBefore) continue;
    if (calendarDayKey(tBefore.dueAt) !== calendarDayKey(tAfter.dueAt)) {
      shiftedTasks.push({
        id: tAfter.id,
        title: tAfter.title,
        dueBefore: tBefore.dueAt,
        dueAfter: tAfter.dueAt,
        deltaDays: diffCalendarDays(tBefore.dueAt, tAfter.dueAt),
      });
    }
  }

  return {
    deadline: {
      startBefore: before.plannedStartAt,
      startAfter: after.plannedStartAt,
      startDeltaDays: diffCalendarDays(before.plannedStartAt, after.plannedStartAt),
      startChanged: startBeforeDay !== startAfterDay,
      dueBefore: before.plannedDueAt,
      dueAfter: after.plannedDueAt,
      deltaDays: diffCalendarDays(before.plannedDueAt, after.plannedDueAt),
      changed: dueBeforeDay !== dueAfterDay,
    },
    owner: {
      ownerBefore: { id: before.ownerId, name: before.ownerName },
      ownerAfter: { id: after.ownerId, name: after.ownerName },
      changed: (before.ownerId ?? null) !== (after.ownerId ?? null),
    },
    milestones: {
      added: addedMilestones,
      removed: removedMilestones,
      shifted: shiftedMilestones,
      progress: milestoneProgress,
    },
    scope: {
      tasksBefore: before.taskCount,
      tasksAfter: after.taskCount,
      tasksDelta: after.taskCount - before.taskCount,
      doneBefore: before.doneCount,
      doneAfter: after.doneCount,
      doneDelta: after.doneCount - before.doneCount,
      addedTasks,
      removedTasks,
      shiftedTasks,
    },
  };
}

/** Человекочитаемое описание события истории проекта для ленты и отчётов. */
export function formatProjectHistorySummary(
  kind: ProjectHistoryKind,
  payload: Record<string, unknown>,
): string {
  switch (kind) {
    case 'due_shift': {
      const before = payload.before as string | null | undefined;
      const after = payload.after as string | null | undefined;
      const delta = diffCalendarDays(before, after);
      if (!before && after) return `Установлен срок проекта: ${formatRuDay(after)}`;
      if (before && !after) return `Снят срок проекта (был ${formatRuDay(before)})`;
      return `Срок проекта перенесён: ${formatRuDay(before)} → ${formatRuDay(after)}${formatSignedDays(delta)}`;
    }
    case 'start_shift': {
      const before = payload.before as string | null | undefined;
      const after = payload.after as string | null | undefined;
      const delta = diffCalendarDays(before, after);
      if (!before && after) return `Установлена дата старта проекта: ${formatRuDay(after)}`;
      if (before && !after) return `Снята дата старта проекта (была ${formatRuDay(before)})`;
      return `Старт проекта сдвинут: ${formatRuDay(before)} → ${formatRuDay(after)}${formatSignedDays(delta)}`;
    }
    case 'owner_change': {
      const beforeName = (payload.beforeName as string | null | undefined) ?? 'не назначен';
      const afterName = (payload.afterName as string | null | undefined) ?? 'не назначен';
      return `Ответственный проекта: ${beforeName} → ${afterName}`;
    }
    case 'milestone_shift': {
      const name = String(payload.boardName ?? 'Доска');
      const kindLabel = payload.boardKind === 'sprint'
        ? 'спринта'
        : payload.boardKind === 'milestones' ? 'вехи' : 'этапа';
      const bEnd = payload.beforeEndsOn as string | null | undefined;
      const aEnd = payload.afterEndsOn as string | null | undefined;
      const bStart = payload.beforeStartsOn as string | null | undefined;
      const aStart = payload.afterStartsOn as string | null | undefined;
      const parts: string[] = [];
      if (calendarDayKey(bStart) !== calendarDayKey(aStart)) {
        parts.push(`старт ${formatRuDay(bStart)} → ${formatRuDay(aStart)}${formatSignedDays(diffCalendarDays(bStart, aStart))}`);
      }
      if (calendarDayKey(bEnd) !== calendarDayKey(aEnd)) {
        parts.push(`финиш ${formatRuDay(bEnd)} → ${formatRuDay(aEnd)}${formatSignedDays(diffCalendarDays(bEnd, aEnd))}`);
      }
      return `Сдвинуты сроки ${kindLabel} «${name}»: ${parts.join(', ') || 'обновлены даты'}`;
    }
    case 'scope_change': {
      const action = payload.action === 'removed' ? 'убрана из проекта' : 'добавлена в проект';
      const recId = payload.recordId ? `#${payload.recordId}` : '';
      const title = payload.title ? ` «${String(payload.title)}»` : '';
      return `Задача ${recId}${title} ${action}`.replace(/\s+/g, ' ').trim();
    }
    case 'update': {
      const health = payload.health as ProjectHealth | undefined;
      const label = health && PROJECT_HEALTH_LABELS[health] ? PROJECT_HEALTH_LABELS[health] : 'Апдейт';
      const summary = String(payload.summary ?? '').trim();
      return summary ? `Апдейт статуса (${label}): ${summary}` : `Апдейт статуса: ${label}`;
    }
    case 'snapshot': {
      const label = String(payload.label ?? 'Снимок плана');
      return `Сохранён снимок плана «${label}»`;
    }
  }
}
