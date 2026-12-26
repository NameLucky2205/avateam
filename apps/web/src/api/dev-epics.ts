// Клиент API эпиков внутри релизов разработки (GitLab #414).
import { req } from '../http';

export type DevEpicStatus = 'draft' | 'active' | 'done' | 'archived';

export interface DevEpicTask {
  id: number;
  key: string;
  title: string;
  projectId: number | null;
  projectName: string | null;
  statusKey: string | null;
  statusName: string | null;
  closed: boolean;
  sprintName: string | null;
  assigneeName: string | null;
}

export interface DevEpicProjectShare {
  projectId: number | null;
  projectName: string | null;
  total: number;
  done: number;
}

export interface DevEpicItem {
  id: number;
  releaseId: number | null;
  releaseName: string | null;
  releaseVersion: string | null;
  projectId: number | null;
  title: string;
  outcomeDescription: string;
  ownerId: number | null;
  ownerName: string | null;
  status: DevEpicStatus;
  createdBy: number | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
  doneCount: number;
  totalCount: number;
  percent: number;
  projects: DevEpicProjectShare[];
  tasks: DevEpicTask[];
}

export interface DevEpicsListResult {
  items: DevEpicItem[];
  canManage: boolean;
}

export interface CreateDevEpicPayload {
  releaseId?: number | null;
  projectId?: number | null;
  title: string;
  outcomeDescription?: string;
  ownerId?: number | null;
  status?: DevEpicStatus;
  recordIds?: number[];
}

export interface UpdateDevEpicPayload {
  releaseId?: number | null;
  projectId?: number | null;
  title?: string;
  outcomeDescription?: string;
  ownerId?: number | null;
  status?: DevEpicStatus;
}

export interface CarryOverEpicResult {
  epic: DevEpicItem;
  fromReleaseId: number | null;
  targetReleaseId: number;
  movedTaskIds: number[];
  keptClosedTaskIds: number[];
}

export const devEpicsApi = {
  list: (q: { releaseId?: number; projectId?: number; status?: DevEpicStatus } = {}) => {
    const params = new URLSearchParams();
    if (q.releaseId != null) params.set('releaseId', String(q.releaseId));
    if (q.projectId != null) params.set('projectId', String(q.projectId));
    if (q.status) params.set('status', q.status);
    const qs = params.toString();
    return req<DevEpicsListResult>(`/api/dev/epics${qs ? `?${qs}` : ''}`);
  },
  get: (id: number) => req<DevEpicItem>(`/api/dev/epics/${id}`),
  create: (body: CreateDevEpicPayload) =>
    req<DevEpicItem>('/api/dev/epics', { method: 'POST', body: JSON.stringify(body) }),
  update: (id: number, patch: UpdateDevEpicPayload) =>
    req<DevEpicItem>(`/api/dev/epics/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  remove: (id: number) =>
    req<{ ok: true }>(`/api/dev/epics/${id}`, { method: 'DELETE' }),
  launch: (id: number) =>
    req<DevEpicItem>(`/api/dev/epics/${id}/launch`, { method: 'POST', body: '{}' }),
  linkTasks: (id: number, recordIds: number[]) =>
    req<DevEpicItem>(`/api/dev/epics/${id}/tasks`, { method: 'POST', body: JSON.stringify({ recordIds }) }),
  unlinkTask: (id: number, recordId: number) =>
    req<DevEpicItem>(`/api/dev/epics/${id}/tasks/${recordId}`, { method: 'DELETE' }),
  addToRelease: (id: number, releaseId: number) =>
    req<DevEpicItem>(`/api/dev/epics/${id}/add-to-release`, { method: 'POST', body: JSON.stringify({ releaseId }) }),
  carryOver: (id: number, targetReleaseId: number) =>
    req<CarryOverEpicResult>(`/api/dev/epics/${id}/carry-over`, {
      method: 'POST',
      body: JSON.stringify({ targetReleaseId }),
    }),
};
