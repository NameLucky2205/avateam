// Куда уходят задачи закрываемой доски-спринта (GitLab #428).
import type { Board } from '../api';
import type { CloseTarget } from './sprint-close-plan';

const isNext = (board: Board, b: Board): boolean =>
  b.kind === 'sprint' && b.startsOn != null && (board.startsOn == null || b.startsOn > board.startsOn);

/** Открытые доски того же проекта: сначала следующие спринты по датам, потом остальные. Доски вех задач не принимают. */
function openSiblings(board: Board, boards: readonly Board[]): Board[] {
  return boards
    .filter((b) => b.id !== board.id && !b.closedAt && b.kind !== 'milestones' && b.projectId === board.projectId)
    .sort((a, b) => Number(isNext(board, b)) - Number(isNext(board, a))
      || (isNext(board, a) ? a.startsOn!.localeCompare(b.startsOn!) : a.position - b.position));
}

/** Следующий спринт проекта — тот, что начинается позже этого. */
export const nextSprintBoard = (board: Board, boards: readonly Board[]): Board | null =>
  openSiblings(board, boards).find((b) => isNext(board, b)) ?? null;

export const boardCloseTargets = (board: Board, boards: readonly Board[]): CloseTarget[] =>
  openSiblings(board, boards).map((b) => ({
    id: b.id, name: b.name, startsOn: b.startsOn, endsOn: b.endsOn, capacity: b.capacity ?? null,
    totalEstimate: null, recordIds: [],
  }));
