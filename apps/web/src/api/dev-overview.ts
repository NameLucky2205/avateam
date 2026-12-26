// «Обзор проекта» (GitLab #390). Ответ собирает apps/api/src/dev/overview.ts.
import { req } from '../http';
import type { BacklogMilestone, BacklogVelocity } from './dev-backlog';
import type { WorkDetails } from './dev-my-work';
import type { ProductRelease } from './dev-product-releases';
import type { ProjectHealth } from './dev-project-updates';

type ActorKind = 'person' | 'agent' | 'integration';
export interface OverviewPerson { id: number | null; name: string; kind: ActorKind }
export type AttentionReason = 'returned' | 'blocked' | 'overdue' | 'unassigned';

export interface AttentionTask extends Pick<WorkDetails, 'path' | 'since' | 'returned' | 'blockedBy' | 'assignees' | 'estimate' | 'estimateScale'> {
  id: number;
  key: string;
  title: string;
  statusName: string | null;
  boardId: number;
  dueAt: string | null;
  returns: number;
  /** По важности: первая — главная. */
  reasons: AttentionReason[];
}
export interface SprintStep { key: 'done' | 'stage' | 'review' | 'active' | 'todo'; name: string; tasks: number; points: number }
export interface OverviewSprint {
  id: number;
  source: 'sprint' | 'board';
  boardId: number;
  name: string;
  startsOn: string | null;
  endsOn: string | null;
  tasks: number;
  doneTasks: number;
  points: number;
  donePoints: number;
  goal: string;
  openPoints: number;
  unestimated: number;
  cancelled: number;
  steps: SprintStep[];
}
interface EventBase { at: string; by: OverviewPerson | null }
export type OverviewEvent = EventBase & (
  | { kind: 'review' | 'returned' | 'closed'; task: { id: number; key: string; title: string } }
  | { kind: 'intake'; count: number }
  | { kind: 'update'; health: ProjectHealth; summary: string }
);

export interface ProjectOverview {
  projectId: number;
  team: {
    lead: { name: string; role: 'team_lead' | 'owner' } | null;
    /** Все тимлиды или все ответственные; нет поля — старый сервер (GitLab #426). */
    leads?: Array<{ name: string; role: 'team_lead' | 'owner' }>;
    people: number;
    agents: number;
  };
  /** null — смотрит внешний участник. */
  intake: { total: number; stale: number; staleBy: Array<{ name: string; kind: ActorKind; count: number }>; duty: string | null } | null;
  backlog: { total: number; ready: number | null } | null;
  sprints: OverviewSprint[];
  flow: SprintStep[] | null;
  velocity: BacklogVelocity | null;
  attention: AttentionTask[];
  release: ProductRelease | null;
  milestone: BacklogMilestone | null;
  events: OverviewEvent[];
  decisions: Array<{ id: number; title: string; at: string; by: string | null }>;
}

export const devOverviewApi = {
  read: (projectId: number) => req<ProjectOverview>(`/api/dev/overview?projectId=${projectId}`),
};
