import { req } from '../http';
import type { ReleaseHead, TaskRelease } from './dev-product-releases';
import type { IntakeAuthorKind } from './intake';

/** Числа на вкладках проекта (GitLab #402). */
export interface NavCounts {
  /** Ждут разбора. */
  intake: number;
  /** В очереди бэклога, без уже запланированных в спринт. */
  backlog: number;
  /** Незакрытые релизы продукта проекта. */
  releases: number;
  /** Имя идущего спринта; null — спринта нет или их несколько. */
  sprint: string | null;
}

/** Строка очереди «Бэклога» (GitLab #380). Порядок строк в ответе — порядок очереди. */
export interface BacklogItem {
  id: number;
  title: string;
  authorName: string | null;
  authorKind: IntakeAuthorKind;
  triagedByName: string | null;
  /** С какого дня задача в бэклоге. */
  since: string;
  updatedAt: string;
  estimate: number | null;
  severity: string | null;
  component: string | null;
  labels: string[];
  milestoneId: number | null;
  /** Релиз продукта (GitLab #386); нет поля — старый сервер. */
  release?: TaskRelease | null;
  /** Родитель, если это не веха: веху такой подзадаче задаёт он. */
  parentId: number | null;
  /** Запланированный спринт; null — задача в очереди. */
  sprintId: number | null;
  boardId: number | null;
  hasDescription: boolean;
  hasAcceptance: boolean;
  blockers: number;
  /** Сколько закрытых спринтов задача прошла несделанной (GitLab #405); нет поля — старый сервер. */
  carries?: number;
  /** Сколько раз задачу переносили между релизами (GitLab #416). */
  releaseTransferCount?: number;
  /** Сколько открытых обращений клиентов ждут эту задачу (GitLab #417). */
  waitingTicketCount?: number;
  canChange: boolean;
}

export interface BacklogMilestone {
  id: number;
  title: string;
  dueAt: string | null;
  openTasks: number;
  openPoints: number;
  unestimated: number;
}

export interface BacklogSprint {
  id: number;
  /** board — доска-спринт прежнего образца: берут в неё переносом карточки. */
  source: 'sprint' | 'board';
  boardId: number;
  name: string;
  state: 'planned' | 'active';
  startsOn: string | null;
  endsOn: string | null;
  tasks: number;
  points: number;
  donePoints: number;
  doneTasks: number;
}

export interface BacklogVelocity {
  points: number;
  sprints: number;
  perDay: number;
}

export interface BacklogData {
  projectId: number;
  taskKey: string | null;
  items: BacklogItem[];
  total: number;
  limit: number;
  milestones: BacklogMilestone[];
  sprints: BacklogSprint[];
  /** Незакрытые релизы продукта, в который входит проект. */
  releases?: ReleaseHead[];
  velocity: BacklogVelocity | null;
}

export interface ArchivedBacklogItem {
  id: number;
  title: string;
  archivedAt: string;
  archivedByName: string | null;
  canChange: boolean;
}

const post = (path: string, body: unknown): Promise<{ ok: true }> =>
  req<{ ok: true }>(`/api/dev/backlog/${path}`, { method: 'POST', body: JSON.stringify(body) });

export const devBacklogApi = {
  list: (projectId: number, opts?: { hasWaitingTickets?: boolean }) =>
    req<BacklogData>(`/api/dev/backlog?projectId=${projectId}${opts?.hasWaitingTickets ? '&hasWaitingTickets=1' : ''}`),
  navCounts: (projectId: number) => req<NavCounts>(`/api/dev/nav-counts?projectId=${projectId}`),
  archived: (projectId: number) => req<{ items: ArchivedBacklogItem[] }>(`/api/dev/backlog/archive?projectId=${projectId}`),
  /** Поставить задачу в очереди сразу после одной и перед другой. */
  reorder: (id: number, place: { afterId: number | null; beforeId: number | null }) => post(`${id}/order`, place),
  archive: (id: number, opts: { closeChildren?: boolean } = {}) => post(`${id}/archive`, opts),
  restore: (id: number) => post(`${id}/restore`, {}),
  returnToIntake: (id: number, comment?: string) => post(`${id}/return-to-intake`, comment ? { comment } : {}),
};
