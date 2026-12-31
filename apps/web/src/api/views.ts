import {
  normalizeTaskComponent,
  normalizeTaskDiscipline,
  normalizeTaskEnvironment,
  normalizeTaskSeverity,
  type TaskDiscipline,
  type TaskSeverity,
} from '@avateam/shared';
import { req } from '../http';
import { GIT_FILTERS, type GitFilter } from '../dev/board-git';
import { NO_DISCIPLINE, type BlockerFilter } from '../dev/board-cards';
import { SPRINT_PICKS, type SprintPick } from '../dev/sprint-view';

/** Значение фильтра направления в сохранённом виде доски, включая «Без направления» (#599). */
export type BoardDisciplineFilter = TaskDiscipline | typeof NO_DISCIPLINE;

/** Фильтры и группировка доски, сохраняемые в виде (GitLab #154, #338). */
export interface BoardViewFilters {
  /** Первое значение остаётся для клиентов со старым выбором одного исполнителя. */
  assigneeId: number | null;
  assigneeIds?: number[];
  blocker?: BlockerFilter;
  git?: GitFilter;
  overdue?: boolean;
  priority: number | null;
  severity?: TaskSeverity | null;
  component?: string | null;
  environment?: string | null;
  discipline?: BoardDisciplineFilter | null;
  /** Тег и быстрый отбор экрана «Спринт» (GitLab #391). */
  tag?: string;
  pick?: SprintPick;
  search: string;
  groupBy: string | null;
  hideEmpty: boolean;
}

export interface BoardSavedView {
  id: number;
  name: string;
  objectTypeKey: string;
  scope?: string | null;
  isShared?: boolean;
  ownerId?: number;
  canDelete?: boolean;
  conditions: Partial<BoardViewFilters> & Record<string, unknown>;
  view: string | null;
}

export function normalizeBoardViewFilters(
  raw: Partial<BoardViewFilters> | null | undefined,
): BoardViewFilters {
  const validId = (id: unknown): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
  const ids = Array.isArray(raw?.assigneeIds) ? [...new Set(raw.assigneeIds.filter(validId))] : undefined;
  const first = ids ? ids[0] : raw?.assigneeId;
  const git = GIT_FILTERS.find((opt) => opt.key === raw?.git)?.key;
  const priority = raw?.priority;
  const severity = normalizeTaskSeverity(raw?.severity);
  const component = normalizeTaskComponent(raw?.component);
  const environment = normalizeTaskEnvironment(raw?.environment);
  const rawDiscipline = typeof raw?.discipline === 'string' ? raw.discipline.trim().toLowerCase() : null;
  const discipline: BoardDisciplineFilter | null =
    rawDiscipline === NO_DISCIPLINE ? NO_DISCIPLINE : normalizeTaskDiscipline(raw?.discipline);
  const tag = typeof raw?.tag === 'string' ? raw.tag.trim() : '';
  const pick = SPRINT_PICKS.find((p) => p.key === raw?.pick)?.key;
  return {
    assigneeId: validId(first) ? first : null,
    ...(ids ? { assigneeIds: ids } : {}),
    ...(raw?.blocker === 'blocked' || raw?.blocker === 'blocking' ? { blocker: raw.blocker } : {}),
    ...(git && git !== 'all' ? { git } : {}),
    ...(raw?.overdue === true ? { overdue: true } : {}),
    priority: typeof priority === 'number' && Number.isInteger(priority) && priority > 0 ? priority : null,
    ...(severity ? { severity } : {}),
    ...(component ? { component } : {}),
    ...(environment ? { environment } : {}),
    ...(discipline ? { discipline } : {}),
    ...(tag ? { tag } : {}),
    ...(pick && pick !== 'all' ? { pick } : {}),
    search: typeof raw?.search === 'string' ? raw.search : '',
    groupBy: typeof raw?.groupBy === 'string' && raw.groupBy.trim() ? raw.groupBy.trim() : null,
    hideEmpty: raw?.hideEmpty === true,
  };
}

function boardViewScope(boardId: number): string {
  return `board:${boardId}`;
}

export const boardViewsApi = {
  list: (boardId: number): Promise<BoardSavedView[]> =>
    req<BoardSavedView[]>(`/api/views?scope=${encodeURIComponent(boardViewScope(boardId))}`),

  create: (
    boardId: number,
    input: { name: string; filters: Partial<BoardViewFilters>; isShared?: boolean; replaces?: number },
  ): Promise<BoardSavedView> => {
    const scope = boardViewScope(boardId);
    return req<BoardSavedView>('/api/views', {
      method: 'POST',
      body: JSON.stringify({
        name: input.name,
        objectTypeKey: scope,
        scope,
        isShared: input.isShared === true,
        conditions: normalizeBoardViewFilters(input.filters),
        view: 'board',
        ...(input.replaces != null ? { replaces: input.replaces } : {}),
      }),
    });
  },

  update: (
    id: number,
    patch: { name?: string; isShared?: boolean; filters?: Partial<BoardViewFilters> },
  ): Promise<BoardSavedView> =>
    req<BoardSavedView>(`/api/views/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.isShared !== undefined ? { isShared: patch.isShared } : {}),
        ...(patch.filters !== undefined ? { conditions: normalizeBoardViewFilters(patch.filters) } : {}),
      }),
    }),

  remove: (id: number): Promise<{ ok: true }> =>
    req<{ ok: true }>(`/api/views/${id}`, { method: 'DELETE' }),
};
