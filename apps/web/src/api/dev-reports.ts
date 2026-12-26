// Экран «Отчёты» (GitLab #396). Ответ собирает apps/api/src/dev/report-main.ts.
import type { TaskReturnReason } from '@avateam/shared';
import { req } from '../http';
import type { ReportSlice } from './boards';

export interface ReportPeriod {
  key: string;
  /** Название спринта; у недели — null. */
  name: string | null;
  startsOn: string | null;
  endsOn: string | null;
  state: 'closed' | 'active';
  value: number | null;
  doneIds: number[];
  returns: number;
  returnedIds: number[];
  deliveredIds: number[];
}
export type ReportStepKey = 'triage' | 'backlog' | 'work' | 'review' | 'release';
export interface ReportTaskDays { id: number; days: number }
export interface ReportStep {
  key: ReportStepKey;
  avgDays: number | null;
  normDays: number | null;
  passed: ReportTaskDays[];
  standing: number;
  standingTasks: ReportTaskDays[];
}
export interface ReportRelease {
  id: number;
  boardId: number;
  name: string;
  version: string | null;
  endsOn: string | null;
  productName: string;
  remainingIds: number[];
  total: number;
  p50: string | null;
  p85: string | null;
  p95: string | null;
  chancePct: number | null;
  weeklyThroughput: number;
  historyWeeks: number;
  minWeeks: number;
}
export interface ReportSpeed {
  unit: 'points' | 'tasks';
  estimated: 'all' | 'some' | 'none';
  average: number | null;
  averageOver: number;
  previousAverage: number | null;
  previousOver: number;
  pace: number | null;
}
export interface ReportMain {
  mode: 'sprints' | 'weeks';
  slice: ReportSlice;
  discipline: string | null;
  periods: ReportPeriod[];
  /** null — смотрит внешний участник: скорость команды ему не показывают. */
  speed: ReportSpeed | null;
  returns: {
    goal: number;
    total: number;
    ids: number[];
    top: { id: number; key: string; count: number } | null;
    byReason?: Array<{ key: TaskReturnReason; label: string; count: number; ids: number[] }>;
  };
  path: {
    since: string;
    steps: ReportStep[];
    bottleneck: ReportStepKey | null;
    cycle: { toProd: boolean; avgDays: number | null; previousDays: number | null; tasks: ReportTaskDays[] };
  };
  deliveries: { tracked: boolean; times: number };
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

/** Больше задач за раз сервер в список не отдаёт. */
export const REPORT_TASKS_LIMIT = 2000;

export const devReportsApi = {
  main: (q: { projectId: number | null; periods: number; releaseId: number | null; slice: ReportSlice; discipline: string | null }) => {
    const params = new URLSearchParams({ periods: String(q.periods) });
    if (q.projectId != null) params.set('projectId', String(q.projectId));
    if (q.releaseId != null) params.set('releaseId', String(q.releaseId));
    if (q.slice !== 'all') params.set('slice', q.slice);
    if (q.discipline) params.set('discipline', q.discipline);
    return req<ReportMain>(`/api/dev/reports/main?${params}`);
  },
  tasks: (ids: readonly number[]) =>
    req<ReportTask[]>('/api/dev/reports/tasks', { method: 'POST', body: JSON.stringify({ ids }) }),
};
