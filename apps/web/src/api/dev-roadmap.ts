import { req } from '../http';
import type { ProductRelease } from './dev-product-releases';
import type { ProjectHealth } from './dev-project-updates';

export interface RoadmapProject {
  id: number;
  title: string;
  startAt: string | null;
  dueAt: string | null;
  health: ProjectHealth | null;
  summary: string | null;
  publishedAt: string | null;
  done: boolean;
  cancelled: boolean;
  canEdit: boolean;
}
export interface RoadmapMilestone {
  id: number;
  projectId: number;
  title: string;
  dueAt: string | null;
  done: boolean;
  completed: number;
  total: number;
  percent: number;
}
export interface GoalInput {
  title: string;
  quarter: string;
  state: 'planned' | 'active' | 'achieved' | 'cancelled';
  health: ProjectHealth | null;
  projectIds: number[];
}
export interface RoadmapGoal extends GoalInput {
  id: number;
  ownerId: number;
  owner: string;
  revision: number;
  canEdit: boolean;
  percent: number | null;
}
export interface RoadmapData {
  projects: RoadmapProject[];
  milestones: RoadmapMilestone[];
  /** Релизы продуктов с долями проектов (GitLab #386); нет поля — старый сервер. */
  releases?: ProductRelease[];
  links: { before: number; after: number }[];
  goals: RoadmapGoal[];
  canCreateGoal: boolean;
}

export const devRoadmapApi = {
  list: () => req<RoadmapData>('/api/dev/roadmap'),
  saveGoal: (input: GoalInput, existing?: RoadmapGoal) =>
    req<{ id: number }>(existing ? `/api/dev/roadmap/goals/${existing.id}` : '/api/dev/roadmap/goals', {
      method: existing ? 'PUT' : 'POST',
      body: JSON.stringify(existing ? { ...input, revision: existing.revision } : input),
    }),
};
