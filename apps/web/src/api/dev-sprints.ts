import type { SprintDropReasonKey } from '@avateam/shared';
import { req } from '../http';
import type { BacklogVelocity } from './dev-backlog';

export type BoardSprintState = 'planned' | 'active' | 'closed';
export type SprintCarryTo = 'next_sprint' | 'new_sprint' | 'backlog';

/** Куда ушла незаконченная задача при закрытии спринта (GitLab #405). */
export interface SprintTaskDecisionInput {
  recordId: number;
  to: 'sprint' | 'backlog' | 'drop';
  reason?: SprintDropReasonKey;
  note?: string;
  /** Согласие закрыть открытые подзадачи вместе с задачей, которую не делаем. */
  closeChildren?: boolean;
}

export interface BoardSprintSummarySnapshot {
  totalTasks: number;
  completedTasks: number;
  incompleteTasks: number;
  carriedOverTasks: number;
  carryTargetSprintId: number | null;
  completedEstimate: number;
  totalEstimate: number;
  completedRecordIds: number[];
  carriedRecordIds: number[];
  /** Решение по каждой незаконченной; у закрытых раньше его нет. */
  decisions?: SprintTaskDecisionInput[];
}

/** Вытесненная задача из активного спринта (GitLab #406). */
export interface SprintDisplacedRecord {
  id: number;
  key: string;
  title: string;
}

/** Подробности задачи, добавленной в спринт после его запуска (GitLab #406). */
export interface SprintLateDetail {
  recordId: number;
  addedAt: string;
  decidedById: number | null;
  decidedByName: string | null;
  reason: string | null;
  displaced: SprintDisplacedRecord[];
}

/** Необязательные поля при добавлении задач в активный спринт (GitLab #406). */
export interface AssignSprintRecordsOptions {
  decidedBy?: number | null;
  reason?: string | null;
  displacedRecordIds?: number[];
}

export interface BoardSprint {
  id: number;
  boardId: number;
  name: string;
  goal: string;
  startsOn: string | null;
  endsOn: string | null;
  /** Сколько очков команда может взять (GitLab #391); нет поля — старый ответ сервера. */
  capacity?: number | null;
  state: BoardSprintState;
  startedAt: string | null;
  closedAt: string | null;
  goalAchieved: boolean | null;
  retrospective: string;
  summary: Partial<BoardSprintSummarySnapshot>;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
  totalTasks: number;
  doneTasks: number;
  openTasks: number;
  totalEstimate: number;
  doneEstimate: number;
  recordIds: number[];
  /** Вне плана: добавлены после запуска спринта (GitLab #391). */
  lateRecordIds?: number[];
  /** Кто решил добавить задачу вне плана, зачем и что она вытеснила (GitLab #406). */
  lateDetails?: SprintLateDetail[];
}

/** Данные экрана «Спринт», которых нет в карточках (GitLab #391). */
export interface SprintFacts {
  velocity: BacklogVelocity | null;
  returns: Array<{ recordId: number; count: number }>;
  /** Сколько закрытых спринтов задача прошла несделанной (GitLab #405); нет поля — старый сервер. */
  carries?: Array<{ recordId: number; count: number }>;
}

export interface CreateBoardSprintPayload {
  name: string;
  goal?: string | null;
  startsOn?: string | null;
  endsOn?: string | null;
  capacity?: number | null;
  recordIds?: number[];
}

export interface UpdateBoardSprintPayload {
  name?: string;
  goal?: string | null;
  startsOn?: string | null;
  endsOn?: string | null;
  capacity?: number | null;
  retrospective?: string | null;
}

export interface CloseBoardSprintPayload {
  carryTo: SprintCarryTo;
  targetSprintId?: number | null;
  newSprintName?: string | null;
  goalAchieved?: boolean | null;
  retrospective?: string | null;
  decisions?: SprintTaskDecisionInput[];
}

export interface ClosedBoardSprintResponse extends BoardSprint {
  state: 'closed';
  summary: BoardSprintSummarySnapshot;
  carryTargetSprint: BoardSprint | null;
}

export const devSprintsApi = {
  list(boardId: number): Promise<BoardSprint[]> {
    return req<BoardSprint[]>(`/api/dev/boards/${boardId}/sprints`);
  },
  facts(boardId: number): Promise<SprintFacts> {
    return req<SprintFacts>(`/api/dev/boards/${boardId}/sprint-facts`);
  },
  create(boardId: number, body: CreateBoardSprintPayload): Promise<BoardSprint> {
    return req<BoardSprint>(`/api/dev/boards/${boardId}/sprints`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  update(boardId: number, sprintId: number, patch: UpdateBoardSprintPayload): Promise<BoardSprint> {
    return req<BoardSprint>(`/api/dev/boards/${boardId}/sprints/${sprintId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },
  start(boardId: number, sprintId: number): Promise<BoardSprint> {
    return req<BoardSprint>(`/api/dev/boards/${boardId}/sprints/${sprintId}/start`, {
      method: 'POST',
      body: '{}',
    });
  },
  assignRecords(
    boardId: number,
    sprintId: number,
    recordIds: number[],
    options?: AssignSprintRecordsOptions,
  ): Promise<BoardSprint> {
    const payload: { recordIds: number[] } & AssignSprintRecordsOptions = { recordIds };
    if (options?.decidedBy != null) payload.decidedBy = options.decidedBy;
    if (options?.reason && options.reason.trim()) payload.reason = options.reason.trim();
    if (options?.displacedRecordIds?.length) payload.displacedRecordIds = options.displacedRecordIds;
    return req<BoardSprint>(`/api/dev/boards/${boardId}/sprints/${sprintId}/records`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  removeRecords(boardId: number, sprintId: number, recordIds: number[]): Promise<BoardSprint> {
    return req<BoardSprint>(`/api/dev/boards/${boardId}/sprints/${sprintId}/records`, {
      method: 'DELETE',
      body: JSON.stringify({ recordIds }),
    });
  },
  close(boardId: number, sprintId: number, body: CloseBoardSprintPayload): Promise<ClosedBoardSprintResponse> {
    return req<ClosedBoardSprintResponse>(`/api/dev/boards/${boardId}/sprints/${sprintId}/close`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
};
