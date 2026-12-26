// Клиент API учёта сбоев на проде (GitLab #448).
import type {
  DevIncidentSeverity,
  DevIncidentStatus,
  DevIncidentSummary,
  DevIncidentTaskKind,
} from '@avateam/shared';
import { req } from '../http';

export interface DevIncidentDeployment {
  id: number;
  repoId: number;
  repoName: string;
  environment: string;
  ref: string;
  sha: string;
  status: string;
  deployedAt: string;
}

export interface DevIncidentLinkedTask {
  id: number;
  key: string;
  title: string;
  statusName: string | null;
  statusActive: boolean | null;
}

export interface DevIncidentItem {
  id: number;
  projectId: number;
  projectName: string;
  title: string;
  severity: DevIncidentSeverity;
  status: DevIncidentStatus;
  startedAt: string;
  resolvedAt: string | null;
  durationMinutes: number | null;
  impact: string;
  affected: string;
  rootCause: string;
  lesson: string;
  deploymentId: number | null;
  deployRef: string;
  deployment: DevIncidentDeployment | null;
  fixRecordId: number | null;
  fixTask: DevIncidentLinkedTask | null;
  postmortemRecordId: number | null;
  postmortemTask: DevIncidentLinkedTask | null;
  authorId: number | null;
  authorName: string | null;
  canDelete?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DevIncidentsListResult {
  items: DevIncidentItem[];
  summary: DevIncidentSummary;
  canManage: boolean;
}

export interface CreateDevIncidentPayload {
  projectId: number;
  title: string;
  severity?: DevIncidentSeverity;
  status?: DevIncidentStatus;
  startedAt?: string;
  resolvedAt?: string | null;
  impact?: string;
  affected?: string;
  rootCause?: string;
  lesson?: string;
  deploymentId?: number | null;
  deployRef?: string;
  fixRecordId?: number | null;
  postmortemRecordId?: number | null;
}

export interface UpdateDevIncidentPayload {
  title?: string;
  severity?: DevIncidentSeverity;
  status?: DevIncidentStatus;
  startedAt?: string;
  resolvedAt?: string | null;
  impact?: string;
  affected?: string;
  rootCause?: string;
  lesson?: string;
  deploymentId?: number | null;
  deployRef?: string;
  fixRecordId?: number | null;
  postmortemRecordId?: number | null;
}

export const devIncidentsApi = {
  list: (q: { projectId?: number | null; status?: DevIncidentStatus; days?: number; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (q.projectId != null) params.set('projectId', String(q.projectId));
    if (q.status) params.set('status', q.status);
    if (q.days != null) params.set('days', String(q.days));
    if (q.limit != null) params.set('limit', String(q.limit));
    const qs = params.toString();
    return req<DevIncidentsListResult>(`/api/dev/incidents${qs ? `?${qs}` : ''}`);
  },
  projects: () =>
    req<Array<{ id: number; name: string }>>('/api/dev/incidents/projects'),
  deployments: (projectId: number, limit = 25) =>
    req<DevIncidentDeployment[]>(`/api/dev/incidents/deployments?projectId=${projectId}&limit=${limit}`),
  create: (body: CreateDevIncidentPayload) =>
    req<DevIncidentItem>('/api/dev/incidents', { method: 'POST', body: JSON.stringify(body) }),
  update: (id: number, patch: UpdateDevIncidentPayload) =>
    req<DevIncidentItem>(`/api/dev/incidents/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  spawnTask: (id: number, kind: DevIncidentTaskKind, title?: string) =>
    req<{ incident: DevIncidentItem; taskId: number }>(`/api/dev/incidents/${id}/spawn-task`, {
      method: 'POST',
      body: JSON.stringify(title ? { kind, title } : { kind }),
    }),
  remove: (id: number) =>
    req<{ ok: true }>(`/api/dev/incidents/${id}`, { method: 'DELETE' }),
};
