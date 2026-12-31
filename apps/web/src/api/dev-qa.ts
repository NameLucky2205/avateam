// Клиент API очереди QA «Проверка» и быстрых действий проверки (GitLab #429).
import type { TaskReturnReason, TaskSeverity } from '@avateam/shared';
import { req } from '../http';

export type QaEnvironment = 'prod' | 'staging' | 'test' | 'none';
export type QaDeployStatus = 'success' | 'failed' | 'none';

export interface QaQueueAssignee {
  id: number;
  name: string;
}

export interface QaQueueItem {
  id: number;
  key: string;
  title: string;
  statusKey: string | null;
  statusName: string | null;
  columnName: string | null;
  columnStage: string | null;
  waitingSince: string | null;
  waitingHours: number;
  overdue: boolean;
  environment: QaEnvironment;
  environmentName: string | null;
  deployStatus: QaDeployStatus;
  deployedAt: string | null;
  projectId: number | null;
  projectName: string | null;
  releaseId: number | null;
  releaseBoardId: number | null;
  releaseTitle: string | null;
  assignees: QaQueueAssignee[];
  severity: TaskSeverity | null;
  returnCount: number;
  openChildren: number;
  canChange: boolean;
}

export interface QaQueueSummary {
  total: number;
  overdue: number;
  byEnv: Record<QaEnvironment, number>;
}

export interface QaQueueProjectOption {
  id: number;
  name: string;
}

export interface QaQueueReleaseOption {
  id: number;
  boardId: number;
  name: string;
  version: string | null;
  productId: number;
  productName: string;
  unverifiedCount: number;
  total: number;
  closed: number;
  percent: number;
}

export interface QaQueueResult {
  items: QaQueueItem[];
  summary: QaQueueSummary;
  projects: QaQueueProjectOption[];
  releases: QaQueueReleaseOption[];
  total?: number;
  limit?: number;
  truncated?: boolean;
}

export interface QaQueueQuery {
  projectId?: number | null;
  productId?: number | null;
  projectIds?: ReadonlySet<number> | readonly number[] | null;
  releaseId?: number | null;
  assigneeId?: number | null;
}

export const devQaApi = {
  list: (query: QaQueueQuery = {}) => {
    const params = new URLSearchParams();
    if (query.projectId != null) params.set('projectId', String(query.projectId));
    if (query.productId != null) params.set('productId', String(query.productId));
    if (query.projectIds != null) {
      const sorted = [...query.projectIds].sort((a, b) => a - b);
      params.set('projectIds', sorted.join(',') || '0');
    }
    if (query.releaseId != null) params.set('releaseId', String(query.releaseId));
    if (query.assigneeId != null) params.set('assigneeId', String(query.assigneeId));
    const qs = params.toString();
    return req<QaQueueResult>(`/api/dev/qa-queue${qs ? `?${qs}` : ''}`);
  },
  approve: (recordId: number, opts: { comment?: string; closeChildren?: boolean } = {}) =>
    req<{ ok: true; recordId: number; statusKey: string }>(`/api/dev/qa-queue/${recordId}/approve`, {
      method: 'POST',
      body: JSON.stringify(opts),
    }),
  returnTask: (
    recordId: number,
    body: { returnReason: TaskReturnReason; returnNote?: string; targetStatusKey?: string; comment?: string },
  ) =>
    req<{ ok: true; recordId: number; statusKey: string }>(`/api/dev/qa-queue/${recordId}/return`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};
