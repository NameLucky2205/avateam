// API экрана «Замыслы» (GitLab #399, Figma 461:5596).
import { req } from '../http';

export type IdeaStatus = 'draft' | 'discussing' | 'ready' | 'accepted' | 'postponed' | 'rejected';

export interface IdeaOptionView {
  id: number;
  label: string;
  title: string;
  details: string;
  estimateHint: string;
  votes: number;
  percent: number;
  votedByMe: boolean;
}

export interface IdeaCommentView {
  id: number;
  authorId: number | null;
  authorName: string;
  body: string;
  createdAt: string;
}

export interface IdeaEpicProgress {
  recordId: number;
  key: string;
  title: string;
  doneTasks: number;
  totalTasks: number;
  percent: number;
}

export interface IdeaReleaseRef {
  boardId: number;
  name: string;
  version: string | null;
  endsOn: string | null;
}

export interface DevIdeaItem {
  id: number;
  projectId: number;
  title: string;
  summary: string;
  problem: string;
  audience: string;
  audienceNote: string;
  successCriteria: string;
  sourceLabel: string;
  estimateHint: string;
  status: IdeaStatus;
  decisionReason: string | null;
  decidedAt: string | null;
  decidedByName: string | null;
  createdBy: number | null;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  votesTotal: number;
  myOptionId: number | null;
  options: IdeaOptionView[];
  commentsCount: number;
  comments: IdeaCommentView[];
  epic: IdeaEpicProgress | null;
  release: IdeaReleaseRef | null;
}

export interface DevIdeasListResult {
  projectId: number;
  projectName: string;
  counts: { all: number; discussing: number; accepted: number; postponed: number; rejected: number };
  items: DevIdeaItem[];
  releases: IdeaReleaseRef[];
  canCreateEpic: boolean;
}

export interface CreateIdeaPayload {
  projectId: number;
  title: string;
  summary?: string;
  problem?: string;
  audience?: string;
  audienceNote?: string;
  successCriteria?: string;
  sourceLabel?: string;
  estimateHint?: string;
  status?: 'draft' | 'discussing' | 'ready';
  options?: Array<{ title: string; details?: string; estimateHint?: string }>;
}

export const devIdeasApi = {
  list: (projectId: number): Promise<DevIdeasListResult> =>
    req<DevIdeasListResult>(`/api/dev/ideas?projectId=${projectId}`),
  create: (payload: CreateIdeaPayload): Promise<{ id: number }> =>
    req<{ id: number }>('/api/dev/ideas', { method: 'POST', body: JSON.stringify(payload) }),
  update: (id: number, patch: Partial<Omit<CreateIdeaPayload, 'projectId' | 'options'>>): Promise<{ ok: true }> =>
    req<{ ok: true }>(`/api/dev/ideas/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  addOption: (id: number, body: { title: string; details?: string; estimateHint?: string }): Promise<{ id: number; label: string }> =>
    req<{ id: number; label: string }>(`/api/dev/ideas/${id}/options`, { method: 'POST', body: JSON.stringify(body) }),
  vote: (id: number, optionId: number): Promise<{ optionId: number | null }> =>
    req<{ optionId: number | null }>(`/api/dev/ideas/${id}/vote`, { method: 'PUT', body: JSON.stringify({ optionId }) }),
  addComment: (id: number, body: string): Promise<{ comment: IdeaCommentView }> =>
    req<{ comment: IdeaCommentView }>(`/api/dev/ideas/${id}/comments`, { method: 'POST', body: JSON.stringify({ body }) }),
  decide: (
    id: number,
    payload: { decision: 'accepted' | 'postponed' | 'rejected'; reason?: string | null; releaseBoardId?: number | null; optionId?: number | null },
  ): Promise<{ status: IdeaStatus; epic: { id: number; key: string; title: string } | null }> =>
    req<{ status: IdeaStatus; epic: { id: number; key: string; title: string } | null }>(`/api/dev/ideas/${id}/decide`, { method: 'POST', body: JSON.stringify(payload) }),
};
