// Клиент API аналитики работы ИИ-агентов в разработке (GitLab #451).
import { req } from '../http';

export interface AgentMetricTaskIds {
  all: number[];
  done: number[];
  acceptedFirstTry: number[];
  returned: number[];
  rejected: number[];
}

export interface AgentAnalyticsRow {
  agentId: number;
  agentKey: string;
  name: string;
  model: string | null;
  doneCount: number;
  acceptedFirstTryCount: number;
  firstTryRatePct: number | null;
  returnedCount: number;
  totalReturns: number;
  rejectedCount: number;
  runsCount: number;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  totalTokens: number;
  costUsd: number;
  costRub: number;
  taskIds: AgentMetricTaskIds;
}

export interface ReleaseAgentContribution {
  releaseId: number;
  boardId: number;
  name: string;
  version: string | null;
  totalTasks: number;
  doneTasks: number;
  agentDoneTasks: number;
  agentTaskCount: number;
  agentSharePct: number;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  totalTokens: number;
  costUsd: number;
  costRub: number;
  agentTaskIds: number[];
  allAgentTaskIds: number[];
}

export interface AgentAnalyticsResult {
  filters: {
    projectId: number | null;
    releaseId: number | null;
    from: string | null;
    to: string | null;
  };
  usdToRub: number;
  totals: {
    doneCount: number;
    acceptedFirstTryCount: number;
    firstTryRatePct: number | null;
    returnedCount: number;
    totalReturns: number;
    rejectedCount: number;
    runsCount: number;
    tokensIn: number;
    tokensOut: number;
    tokensCached: number;
    totalTokens: number;
    costUsd: number;
    costRub: number;
    taskIds: AgentMetricTaskIds;
  };
  agents: AgentAnalyticsRow[];
  releaseSummary: ReleaseAgentContribution | null;
  releases: ReleaseAgentContribution[];
}

export interface AgentAnalyticsFilter {
  projectId?: number | null;
  releaseId?: number | null;
  from?: string | null;
  to?: string | null;
}

export const devAgentAnalyticsApi = {
  read: (q: AgentAnalyticsFilter = {}) => {
    const params = new URLSearchParams();
    if (q.projectId != null) params.set('projectId', String(q.projectId));
    if (q.releaseId != null) params.set('releaseId', String(q.releaseId));
    if (q.from) params.set('from', q.from);
    if (q.to) params.set('to', q.to);
    const qs = params.toString();
    return req<AgentAnalyticsResult>(`/api/dev/agent-analytics${qs ? `?${qs}` : ''}`);
  },
};
