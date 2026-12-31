import type { ProjectRole } from '@avateam/shared';
import { req } from '../http';
import type { Board } from './boards';

export type CapacityMode = 'tasks' | 'hours';
export type ActorKind = 'human' | 'agent';

export interface EffectiveCapacity {
  mode: CapacityMode;
  weeklyHours: number;
  weeklyTasks: number;
  vacationFrom: string | null;
  vacationTo: string | null;
  dutyHoursPerWeek: number;
  hoursAfterDuty: number;
  dutyFactor: number;
  vacationDaysInWeek: number;
  vacationFactor: number;
  onVacation: boolean;
  effectiveWeeklyHours: number;
  effectiveWeeklyTasks: number;
}

export interface UserCapacityItem {
  userId: number;
  login: string;
  name: string;
  actorKind: ActorKind;
  capacity: EffectiveCapacity;
  updatedAt: string | null;
  canEdit: boolean;
}

export interface CapacityUpsertInput {
  mode?: CapacityMode;
  weeklyHours?: number;
  weeklyTasks?: number;
  vacationFrom?: string | null;
  vacationTo?: string | null;
  dutyHoursPerWeek?: number;
}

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
  kind: Board['kind'];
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

/** Спринт, который идёт сейчас, и его команда — экран «Люди и загрузка» (GitLab #395). */
export interface LoadSprint {
  key: string;
  boardId: number;
  name: string;
  startsOn: string | null;
  endsOn: string | null;
  /** Ёмкость команды в очках; null — не указана. */
  capacity: number | null;
  projectId: number | null;
  projectName: string | null;
  product: { id: number; title: string } | null;
  teamIds: number[];
  /** Из них ответственные за проект; прежний сервер поле не отдаёт. */
  leadIds?: number[];
}

export interface LoadTask {
  id: number;
  key: string;
  title: string;
  sprintKey: string;
  estimate: number | null;
  done: boolean;
  cancelled: boolean;
  active: boolean;
  columnName: string;
  /** Первый отвечает за задачу, на него она и считается. */
  assigneeIds: number[];
  blockedBy: string[];
  canChange: boolean;
}

export interface LoadPerson {
  userId: number;
  name: string;
  login: string;
  kind: ActorKind;
  /** null — учётка не активна: новое ей не поручить. */
  capacity: EffectiveCapacity | null;
  canEditCapacity: boolean;
  roles: ProjectRole[];
  openCount: number;
  inProgressCount: number;
}

export interface PeopleLoad {
  sprints: LoadSprint[];
  tasks: LoadTask[];
  people: LoadPerson[];
}

function normalizeProjectIds(projectIds: Iterable<number>): number[] {
  return [...new Set(projectIds)]
    .map((id) => Math.trunc(id))
    .filter((id) => Number.isSafeInteger(id) && id > 0)
    .sort((a, b) => a - b);
}

/** Пустой продукт в query-параметре — «0»: сервер вернёт пустой срез, а не задачи всех проектов. */
function serializeProjectIds(projectIds: Iterable<number>): string {
  return normalizeProjectIds(projectIds).join(',') || '0';
}

export const devForecastApi = {
  peopleLoad(): Promise<PeopleLoad> {
    return req<PeopleLoad>('/api/dev/people-load');
  },

  workload(opts: {
    projectId?: number | null;
    projectIds?: ReadonlySet<number> | readonly number[] | null;
    boardId?: number | null;
    slice?: string;
    discipline?: string | null;
  } = {}): Promise<WorkloadForecastResponse> {
    const q = new URLSearchParams();
    // Срез «все» параметров не добавляет: запрос остаётся прежним.
    if (opts.slice && opts.slice !== 'all') q.set('slice', opts.slice);
    if (opts.discipline) q.set('discipline', opts.discipline);
    if (opts.projectId != null && opts.projectId > 0) q.set('projectId', String(opts.projectId));
    else if (opts.projectIds != null) q.set('projectIds', serializeProjectIds(opts.projectIds));
    if (opts.boardId != null && opts.boardId > 0) q.set('boardId', String(opts.boardId));
    const qs = q.toString();
    return req<WorkloadForecastResponse>(`/api/dev/workload${qs ? `?${qs}` : ''}`);
  },

  capacities(): Promise<{ items: UserCapacityItem[]; canManageAll: boolean }> {
    return req<{ items: UserCapacityItem[]; canManageAll: boolean }>('/api/dev/capacity');
  },

  saveCapacity(userId: number, body: CapacityUpsertInput): Promise<UserCapacityItem> {
    return req<UserCapacityItem>(`/api/dev/capacity/${userId}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  releaseForecast(opts: {
    boardId?: number | null;
    release?: string | null;
    projectId?: number | null;
    projectIds?: ReadonlySet<number> | readonly number[] | null;
    targetDate?: string | null;
    slice?: string;
    discipline?: string | null;
  } = {}): Promise<ReleaseForecastResponse> {
    const q = new URLSearchParams();
    // Срез «все» параметров не добавляет: запрос остаётся прежним.
    if (opts.slice && opts.slice !== 'all') q.set('slice', opts.slice);
    if (opts.discipline) q.set('discipline', opts.discipline);
    if (opts.boardId != null && opts.boardId > 0) q.set('boardId', String(opts.boardId));
    if (opts.release && opts.release.trim()) q.set('release', opts.release.trim());
    if (opts.projectId != null && opts.projectId > 0) q.set('projectId', String(opts.projectId));
    else if (opts.projectIds != null) q.set('projectIds', serializeProjectIds(opts.projectIds));
    if (opts.targetDate && opts.targetDate.trim()) q.set('targetDate', opts.targetDate.trim());
    const qs = q.toString();
    return req<ReleaseForecastResponse>(`/api/dev/forecast/release${qs ? `?${qs}` : ''}`);
  },

  whatIf(body: {
    additionalTasks?: number;
    targetUserId?: number | null;
    boardId?: number | null;
    projectId?: number | null;
    projectIds?: ReadonlySet<number> | readonly number[] | null;
    slice?: string;
    discipline?: string | null;
  } = {}): Promise<WhatIfResponse> {
    // Срез «все» в тело не кладём: запрос остаётся прежним.
    const { slice, discipline, projectIds, ...rest } = body;
    const sliced = {
      ...rest,
      ...(rest.projectId == null && projectIds != null ? { projectIds: normalizeProjectIds(projectIds) } : {}),
      ...(slice && slice !== 'all' ? { slice } : {}),
      ...(discipline ? { discipline } : {}),
    };
    return req<WhatIfResponse>('/api/dev/forecast/what-if', {
      method: 'POST',
      body: JSON.stringify(sliced),
    });
  },

  reassign(body: {
    recordId: number;
    fromUserId?: number | null;
    toUserId: number;
  }): Promise<{ ok: true; recordId: number; fromUserId: number | null; toUserId: number; assigneeIds: number[] }> {
    return req<{ ok: true; recordId: number; fromUserId: number | null; toUserId: number; assigneeIds: number[] }>(
      '/api/dev/workload/reassign',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },
};
