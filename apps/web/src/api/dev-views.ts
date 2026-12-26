// Клиент API сохранённых видов отбора задач «Разработки» (GitLab #415).
import { req } from '../http';

export type DevSavedViewVisibility = 'private' | 'project';

export interface DevSavedViewFilters {
  assigneeId?: number | null;
  assigneeIds?: number[];
  blocker?: 'all' | 'blocked' | 'blocking';
  git?: string;
  overdue?: boolean;
  priority?: number | null;
  severity?: string | null;
  component?: string | null;
  environment?: string | null;
  discipline?: string | null;
  tag?: string;
  pick?: string;
  search?: string;
  backlogFilter?: string;
  hasWaitingTickets?: boolean;
  statusKeys?: string[];
  onlyOpen?: boolean;
}

export interface DevSavedView {
  id: number;
  projectId: number | null;
  projectName: string | null;
  ownerId: number;
  ownerName: string | null;
  name: string;
  visibility: DevSavedViewVisibility;
  filters: DevSavedViewFilters;
  groupBy: string | null;
  sortBy: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  canEdit: boolean;
  canShare: boolean;
}

export interface DevSavedViewTask {
  id: number;
  key: string;
  title: string;
  projectId: number | null;
  projectName: string | null;
  statusKey: string | null;
  statusName: string | null;
  closed: boolean;
  severity: string | null;
  component: string | null;
  assigneeNames: string[];
  dueAt: string | null;
  updatedAt: string;
}

export interface CreateDevSavedViewPayload {
  projectId?: number | null;
  name: string;
  visibility?: DevSavedViewVisibility;
  filters?: DevSavedViewFilters;
  groupBy?: string | null;
  sortBy?: string | null;
}

export interface UpdateDevSavedViewPayload {
  projectId?: number | null;
  name?: string;
  visibility?: DevSavedViewVisibility;
  filters?: DevSavedViewFilters;
  groupBy?: string | null;
  sortBy?: string | null;
}

export const devViewsApi = {
  list: (opts: { projectId?: number | null; includeArchived?: boolean } = {}) => {
    const params = new URLSearchParams();
    if (opts.projectId != null && opts.projectId > 0) params.set('projectId', String(opts.projectId));
    if (opts.includeArchived) params.set('includeArchived', '1');
    const qs = params.toString();
    return req<{ items: DevSavedView[] }>(`/api/dev/views${qs ? `?${qs}` : ''}`);
  },
  get: (id: number) => req<DevSavedView>(`/api/dev/views/${id}`),
  tasks: (id: number, limit?: number) =>
    req<{ view: DevSavedView; items: DevSavedViewTask[]; total: number }>(
      `/api/dev/views/${id}/tasks${limit != null ? `?limit=${limit}` : ''}`,
    ),
  create: (body: CreateDevSavedViewPayload) =>
    req<DevSavedView>('/api/dev/views', { method: 'POST', body: JSON.stringify(body) }),
  update: (id: number, patch: UpdateDevSavedViewPayload) =>
    req<DevSavedView>(`/api/dev/views/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  archive: (id: number) =>
    req<DevSavedView>(`/api/dev/views/${id}/archive`, { method: 'POST', body: '{}' }),
  unarchive: (id: number) =>
    req<DevSavedView>(`/api/dev/views/${id}/unarchive`, { method: 'POST', body: '{}' }),
};
