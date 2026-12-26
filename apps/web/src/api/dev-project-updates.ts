import { req } from '../http';

export type ProjectHealth = 'on_track' | 'at_risk' | 'off_track';

export type ProjectHistoryKind =
  | 'due_shift'
  | 'start_shift'
  | 'owner_change'
  | 'milestone_shift'
  | 'scope_change'
  | 'update'
  | 'snapshot';

export interface ProjectCapturedMetrics {
  totalTasks: number;
  openTasks: number;
  doneTasks: number;
  overdueTasks: number;
  milestonesTotal: number;
  milestonesClosed: number;
  activeBoards: number;
  plannedStartAt: string | null;
  plannedDueAt: string | null;
}

export interface ProjectUpdateItem {
  id: number;
  projectId: number;
  authorId: number | null;
  authorName: string | null;
  health: ProjectHealth;
  summary: string;
  metrics: ProjectCapturedMetrics;
  createdAt: string;
}

export interface ProjectUpdatesListResult {
  projectId: number;
  latestHealth: ProjectHealth | null;
  lastUpdatedAt: string | null;
  updateOverdue: boolean;
  cadenceDays: number;
  items: ProjectUpdateItem[];
}

export interface ProjectHealthSummaryItem {
  projectId: number;
  health: ProjectHealth | null;
  summary: string | null;
  updatedAt: string | null;
  authorId: number | null;
  authorName: string | null;
  updateOverdue: boolean;
  dueShiftsCount: number;
}

export interface ProjectHistoryItem {
  id: number;
  projectId: number;
  actorId: number | null;
  actorName: string | null;
  kind: ProjectHistoryKind;
  summary: string;
  payload: Record<string, unknown>;
  createdAt: string;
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

export interface ProjectSnapshotItem {
  id: number;
  projectId: number;
  authorId: number | null;
  authorName: string | null;
  label: string;
  plannedStartAt: string | null;
  plannedDueAt: string | null;
  ownerId: number | null;
  ownerName: string | null;
  milestones: SnapshotMilestoneItem[];
  milestonesCount: number;
  taskCount: number;
  doneCount: number;
  createdAt: string;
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

export interface ProjectSnapshotDiffEndpointMeta {
  id: number | null;
  isLive: boolean;
  label: string;
  capturedAt: string;
  plannedStartAt: string | null;
  plannedDueAt: string | null;
  ownerId: number | null;
  ownerName: string | null;
  taskCount: number;
  doneCount: number;
  milestonesCount: number;
}

export interface ProjectSnapshotDiffResult {
  projectId: number;
  from: ProjectSnapshotDiffEndpointMeta;
  to: ProjectSnapshotDiffEndpointMeta;
  diff: ProjectPlansDiff;
}

export const devProjectUpdatesApi = {
  healthSummary(): Promise<{ items: ProjectHealthSummaryItem[] }> {
    return req<{ items: ProjectHealthSummaryItem[] }>('/api/dev/projects/health-summary');
  },
  listUpdates(projectId: number, limit?: number): Promise<ProjectUpdatesListResult> {
    const qs = limit != null ? `?limit=${limit}` : '';
    return req<ProjectUpdatesListResult>(`/api/dev/projects/${projectId}/updates${qs}`);
  },
  createUpdate(
    projectId: number,
    body: {
      health: ProjectHealth;
      summary: string;
      createSnapshot?: boolean;
      snapshotLabel?: string;
    },
  ): Promise<{ update: ProjectUpdateItem; snapshot: ProjectSnapshotItem | null }> {
    return req<{ update: ProjectUpdateItem; snapshot: ProjectSnapshotItem | null }>(
      `/api/dev/projects/${projectId}/updates`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },
  listHistory(
    projectId: number,
    opts: { kind?: ProjectHistoryKind; kinds?: readonly ProjectHistoryKind[]; limit?: number } = {},
  ): Promise<{ projectId: number; items: ProjectHistoryItem[] }> {
    const q = new URLSearchParams();
    if (opts.kinds && opts.kinds.length > 0) q.set('kinds', opts.kinds.join(','));
    else if (opts.kind) q.set('kind', opts.kind);
    if (opts.limit != null) q.set('limit', String(opts.limit));
    const qs = q.toString();
    return req<{ projectId: number; items: ProjectHistoryItem[] }>(
      `/api/dev/projects/${projectId}/history${qs ? `?${qs}` : ''}`,
    );
  },
  listSnapshots(
    projectId: number,
    limit?: number,
  ): Promise<{ projectId: number; items: ProjectSnapshotItem[] }> {
    const qs = limit != null ? `?limit=${limit}` : '';
    return req<{ projectId: number; items: ProjectSnapshotItem[] }>(
      `/api/dev/projects/${projectId}/snapshots${qs}`,
    );
  },
  createSnapshot(projectId: number, label: string): Promise<ProjectSnapshotItem> {
    return req<ProjectSnapshotItem>(`/api/dev/projects/${projectId}/snapshots`, {
      method: 'POST',
      body: JSON.stringify({ label }),
    });
  },
  diffSnapshots(
    projectId: number,
    fromId: number,
    toId: number | 'now' = 'now',
  ): Promise<ProjectSnapshotDiffResult> {
    const q = new URLSearchParams({ fromId: String(fromId), toId: String(toId) });
    return req<ProjectSnapshotDiffResult>(
      `/api/dev/projects/${projectId}/snapshots/diff?${q.toString()}`,
    );
  },
};
