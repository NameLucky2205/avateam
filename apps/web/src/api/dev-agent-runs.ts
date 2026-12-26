// API объекта и экрана «Прогон агента» (GitLab #382, Figma 422:1813).
import { req } from '../http';

export type AgentRunStatus = 'running' | 'completed' | 'failed' | 'cancelled';
export type AgentRunItemVerdict = 'pending' | 'accepted' | 'rejected' | 'merged';

export interface AgentRunSummary {
  id: number;
  projectId: number | null;
  projectName: string | null;
  agentUserId: number | null;
  agentName: string;
  initiatorId: number | null;
  initiatorName: string | null;
  title: string;
  versionLabel: string;
  scopeSummary: string;
  status: AgentRunStatus;
  screensChecked: number;
  actionsCount: number;
  duplicatesSkipped: number;
  tokensUsed: number;
  durationSec: number | null;
  recordingUrl: string | null;
  startedAt: string;
  finishedAt: string | null;
  counts: {
    total: number;
    pending: number;
    accepted: number;
    rejected: number;
    merged: number;
  };
}

export interface AgentRunFinding {
  recordId: number;
  key: string;
  title: string;
  stepNumber: number | null;
  verdict: AgentRunItemVerdict;
  intakeState: string;
  severity: string | null;
  area: string | null;
  labels: string[];
  rejectCode: string | null;
  rejectLabel: string | null;
  rejectReason: string | null;
  duplicateOfId: number | null;
  duplicateOfKey: string | null;
  triagedByName: string | null;
  triagedAt: string | null;
  inBacklog: boolean;
}

export interface AgentRunQuality {
  total: number;
  pending: number;
  accepted: number;
  rejected: number;
  merged: number;
  acceptancePct: number | null;
  rejectionReasons: Array<{ code: string; label: string; count: number }>;
  advice: { title: string; body: string } | null;
}

export interface AgentRunDetail extends AgentRunSummary {
  findings: AgentRunFinding[];
  quality: AgentRunQuality;
}

export const devAgentRunsApi = {
  list: (opts: { projectId?: number | null; projectIds?: ReadonlySet<number> | null } = {}): Promise<{ items: AgentRunSummary[] }> => {
    const q = new URLSearchParams();
    if (opts.projectId != null) q.set('projectId', String(opts.projectId));
    else if (opts.projectIds) q.set('projectIds', [...opts.projectIds].sort((a, b) => a - b).join(',') || '0');
    const qs = q.toString();
    return req<{ items: AgentRunSummary[] }>(`/api/dev/agent-runs${qs ? `?${qs}` : ''}`);
  },
  get: (runId: number): Promise<{ run: AgentRunDetail }> =>
    req<{ run: AgentRunDetail }>(`/api/dev/agent-runs/${runId}`),
  create: (payload: {
    projectId?: number | null;
    agentUserId?: number | null;
    title: string;
    versionLabel?: string;
    scopeSummary?: string;
    status?: AgentRunStatus;
  }): Promise<{ id: number }> =>
    req<{ id: number }>('/api/dev/agent-runs', { method: 'POST', body: JSON.stringify(payload) }),
};
