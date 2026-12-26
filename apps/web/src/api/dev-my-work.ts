// Личный экран «Моя работа» раздела «Разработка» (GitLab #388).
import type { ProjectRole, TaskReturnReason } from '@avateam/shared';
import { req } from '../http';
import type { EstimateScale } from '../dev/estimate-scale';
import type { CalendarEvent } from './calendar';

/** Шаг пути задачи: шаги по порядку и номер текущего. */
export interface WorkPath { steps: string[]; current: number }
export interface WorkRelease {
  /** Карточка вехи; null — релиз продукта или название из поля задачи. */
  id: number | null;
  title: string;
  dueAt: string | null;
  /** Доска релиза продукта (GitLab #386). */
  boardId?: number;
}

/** То, что экран знает о задаче сверх строки списка. */
export interface WorkDetails {
  path: WorkPath;
  since: string | null;
  returned: boolean;
  returnReason?: { key: TaskReturnReason; label: string; note: string | null } | null;
  release: WorkRelease | null;
  blockedBy: Array<{ id: number; key: string; title: string }>;
  assignees: Array<{ id: number; name: string }>;
  onProdSince: string | null;
  estimate: number | null;
  estimateScale: EstimateScale;
}

export interface WorkTask extends WorkDetails {
  id: number;
  seq: number | null;
  title: string;
  statusKey: string | null;
  statusActive: boolean | null;
  dueAt: string | null;
  priority: number | null;
  boardId: number;
  boardName: string;
  projectId?: number | null;
  projectName: string | null;
  columnName: string;
  /** Этап колонки и имя статуса — в общем списке задач. */
  columnStage?: string | null;
  statusName?: string | null;
  sprintName?: string | null;
}

export interface WorkDecision {
  kind: 'intake' | 'delete';
  id: number;
  key: string;
  title: string;
  projectId: number | null;
  projectName: string | null;
  by: string | null;
  at: string | null;
}

export interface WorkSprint {
  id: number | null;
  boardId: number;
  boardName: string;
  name: string;
  startsOn: string | null;
  endsOn: string | null;
  tasks: number;
  doneTasks: number;
  points: number;
  donePoints: number;
}

export interface WorkReleaseCard {
  /** Веха — номер её карточки; релиз продукта — номер релиза. */
  id: number;
  /** Нет поля — старый сервер: это веха. */
  kind?: 'milestone' | 'release';
  title: string;
  projectId: number | null;
  projectName: string | null;
  boardId: number;
  dueAt: string | null;
  total: number;
  completed: number;
}

export interface WorkReview {
  repoId: number;
  repoName: string;
  iid: number;
  title: string;
  url: string;
  author: string | null;
  sourceBranch: string | null;
  targetBranch: string | null;
  updatedAt: string;
  projectId: number | null;
  projectName: string | null;
  recordId: number | null;
  recordKey: string | null;
  recordTitle: string | null;
}

export interface WorkBlock<T> { items: T[]; total: number }

export interface MyWork {
  counts: { mine: number; created: number; watching: number };
  /** Роли сотрудника в видимых проектах (GitLab #388); нет поля — старый сервер. */
  roles?: ProjectRole[];
  decisions: WorkBlock<WorkDecision>;
  /** Открытые MR, где сотрудник назначен ревьюером (GitLab #388). */
  reviews?: WorkBlock<WorkReview>;
  sprint: WorkBlock<WorkTask>;
  waiting: WorkBlock<WorkTask>;
  released: WorkBlock<WorkTask>;
  sprints: WorkSprint[];
  releases: WorkReleaseCard[];
  /** Открытые вехи со сроком отдельно от релизов; нет поля — старый сервер. */
  milestones?: WorkReleaseCard[];
}

export const devMyWorkApi = {
  read: () => req<MyWork>('/api/dev/my-work'),
  meetings: () => req<{ items: CalendarEvent[] }>('/api/dev/my-work/meetings'),
};
