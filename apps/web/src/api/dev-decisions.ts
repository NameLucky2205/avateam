// Клиент API журнала решений проекта (ADR) (GitLab #433).
import { req } from '../http';

export type DevDecisionStatus = 'active' | 'superseded' | 'revoked';

export interface DevDecisionLinkedRecord {
  id: number;
  key: string;
  title: string;
  statusName: string | null;
  closed: boolean;
}

export interface DevDecisionRef {
  id: number;
  number: number;
  title: string;
}

export interface DevDecisionItem {
  id: number;
  projectId: number;
  projectName: string;
  number: number;
  title: string;
  decision: string;
  rationale: string;
  status: DevDecisionStatus;
  supersededById: number | null;
  supersededBy: DevDecisionRef | null;
  decidedBy: number | null;
  decidedByName: string | null;
  decidedAt: string;
  releaseId: number | null;
  release: { id: number; name: string; version: string | null } | null;
  wikiPageId: number | null;
  wikiPage: { id: number; title: string } | null;
  records: DevDecisionLinkedRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface DevDecisionsCounts {
  all: number;
  active: number;
  superseded: number;
  revoked: number;
}

export interface DevDecisionsListResult {
  items: DevDecisionItem[];
  counts: DevDecisionsCounts;
  canManage: boolean;
}

export interface CreateDevDecisionPayload {
  projectId: number;
  title: string;
  decision?: string;
  rationale?: string;
  decidedAt?: string;
  releaseId?: number | null;
  wikiPageId?: number | null;
  recordIds?: number[];
}

export interface UpdateDevDecisionPayload {
  title?: string;
  decision?: string;
  rationale?: string;
  status?: DevDecisionStatus;
  supersededById?: number | null;
  decidedAt?: string;
  releaseId?: number | null;
  wikiPageId?: number | null;
  recordIds?: number[];
}

export interface SupersedeDecisionPayload {
  status: 'superseded' | 'revoked';
  supersededById?: number | null;
  newDecision?: {
    title: string;
    decision?: string;
    rationale?: string;
  };
}

export const devDecisionsApi = {
  list: (q: { projectId?: number; recordId?: number; status?: DevDecisionStatus }) => {
    const params = new URLSearchParams();
    if (q.projectId != null) params.set('projectId', String(q.projectId));
    if (q.recordId != null) params.set('recordId', String(q.recordId));
    if (q.status) params.set('status', q.status);
    const qs = params.toString();
    return req<DevDecisionsListResult>(`/api/dev/decisions${qs ? `?${qs}` : ''}`);
  },
  get: (id: number) => req<DevDecisionItem>(`/api/dev/decisions/${id}`),
  create: (body: CreateDevDecisionPayload) =>
    req<DevDecisionItem>('/api/dev/decisions', { method: 'POST', body: JSON.stringify(body) }),
  update: (id: number, patch: UpdateDevDecisionPayload) =>
    req<DevDecisionItem>(`/api/dev/decisions/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  supersede: (id: number, body: SupersedeDecisionPayload) =>
    req<{ decision: DevDecisionItem; replacement: DevDecisionItem | null }>(`/api/dev/decisions/${id}/supersede`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  linkRecords: (id: number, recordIds: number[]) =>
    req<DevDecisionItem>(`/api/dev/decisions/${id}/records`, { method: 'POST', body: JSON.stringify({ recordIds }) }),
  unlinkRecord: (id: number, recordId: number) =>
    req<DevDecisionItem>(`/api/dev/decisions/${id}/records/${recordId}`, { method: 'DELETE' }),
  importWiki: (projectId: number, wikiPageId: number) =>
    req<{ imported: DevDecisionItem[]; count: number }>('/api/dev/decisions/import-wiki', {
      method: 'POST',
      body: JSON.stringify({ projectId, wikiPageId }),
    }),
};
