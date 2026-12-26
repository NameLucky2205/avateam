// Типы и чистые проверки спринтов внутри постоянной доски (GitLab #150).

import { sprintDropReasonByKey, type SprintDropReasonKey, t } from '@avateam/shared';
import { plainName } from './plain-name.js';

export type BoardSprintState = 'planned' | 'active' | 'closed';
export type SprintCarryTo = 'next_sprint' | 'new_sprint' | 'backlog';

/** Куда ушла незаконченная задача: в другой спринт, в бэклог или в архив с причиной (GitLab #405). */
export interface SprintTaskDecision {
  recordId: number;
  to: 'sprint' | 'backlog' | 'drop';
  reason?: SprintDropReasonKey;
  note?: string;
}

export interface SprintTaskDecisionInput extends SprintTaskDecision {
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
  /** Решение по каждой незаконченной; у закрытых до GitLab #405 его нет. */
  decisions?: SprintTaskDecision[];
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
  displacedRecordIds?: readonly number[];
}

export interface BoardSprint {
  id: number;
  boardId: number;
  name: string;
  goal: string;
  startsOn: string | null;
  endsOn: string | null;
  /** Сколько очков команда может взять; null — не указано (GitLab #391). */
  capacity: number | null;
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
  /** Вне плана: задачи, добавленные в спринт после его запуска (GitLab #391). */
  lateRecordIds: number[];
  /** Кто решил добавить задачу вне плана, зачем и что она вытеснила (GitLab #406). */
  lateDetails?: SprintLateDetail[];
}

export interface CreateBoardSprintInput {
  name: string;
  goal?: string | null;
  startsOn?: string | null;
  endsOn?: string | null;
  capacity?: number | null;
  recordIds?: readonly number[];
}

export interface UpdateBoardSprintPatch {
  name?: string;
  goal?: string | null;
  startsOn?: string | null;
  endsOn?: string | null;
  capacity?: number | null;
  retrospective?: string | null;
}

export interface CloseBoardSprintOptions {
  carryTo?: SprintCarryTo;
  targetSprintId?: number | null;
  newSprintName?: string | null;
  goalAchieved?: boolean | null;
  retrospective?: string | null;
  /** Решения по задачам; о ком не сказано — идёт по carryTo. */
  decisions?: readonly SprintTaskDecisionInput[];
}

export interface ClosedBoardSprint extends BoardSprint {
  state: 'closed';
  summary: BoardSprintSummarySnapshot;
  carryTargetSprint: BoardSprint | null;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function validateSprintName(raw: string): string {
  const trimmed = plainName(raw);
  if (!trimmed) {
    throw Object.assign(new Error('Название спринта не может быть пустым'), { status: 400 });
  }
  if (trimmed.length > 200) {
    throw Object.assign(new Error('Название спринта слишком длинное (максимум 200 символов)'), { status: 400 });
  }
  return trimmed;
}

export function normalizeOptionalDay(value: string | null | undefined, label: string): string | null {
  if (value == null || value === '') return null;
  const trimmed = value.trim();
  const day = new Date(`${trimmed}T00:00:00Z`);
  if (!DAY_RE.test(trimmed) || trimmed.startsWith('0000-') || !Number.isFinite(day.getTime())
    || day.toISOString().slice(0, 10) !== trimmed) {
    throw Object.assign(new Error(t('Некорректная дата ({v0}): ожидается YYYY-MM-DD', { v0: label })), { status: 400 });
  }
  return trimmed;
}

const MAX_UNPLANNED_REASON = 500;

/**
 * Проверить и нормализовать данные задачи «вне плана» (GitLab #406):
 * причина не длиннее 500 символов, вытесняемые задачи уникальны и не пересекаются с добавляемыми.
 */
export function normalizeUnplannedOptions(
  addedIds: readonly number[],
  opts: AssignSprintRecordsOptions | undefined,
  sprintState: BoardSprintState,
): { decidedBy: number | null; reason: string | null; displacedIds: number[] } {
  const rawDisplaced = opts?.displacedRecordIds ?? [];
  const displacedIds = [...new Set(rawDisplaced.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  const rawReason = typeof opts?.reason === 'string' ? opts.reason.trim() : '';
  if (rawReason.length > MAX_UNPLANNED_REASON) {
    throw Object.assign(new Error(t('Причина — не длиннее {v0} знаков', { v0: MAX_UNPLANNED_REASON })), { status: 400 });
  }
  const decidedBy = opts?.decidedBy == null ? null : Math.trunc(Number(opts.decidedBy));
  if (decidedBy != null && (!Number.isSafeInteger(decidedBy) || decidedBy <= 0)) {
    throw Object.assign(new Error('Некорректный идентификатор сотрудника (decidedBy)'), { status: 400 });
  }
  if (sprintState !== 'active') {
    if (displacedIds.length > 0) {
      throw Object.assign(new Error('Вытеснение задач доступно только в активном спринте'), { status: 400 });
    }
    return { decidedBy: null, reason: null, displacedIds: [] };
  }
  const addedSet = new Set(addedIds);
  if (displacedIds.some((id) => addedSet.has(id))) {
    throw Object.assign(new Error('Нельзя одновременно добавить и вытеснить одну и ту же задачу'), { status: 400 });
  }
  return {
    decidedBy,
    reason: rawReason || null,
    displacedIds,
  };
}

export function assertDateRange(startsOn: string | null, endsOn: string | null): void {
  if (startsOn && endsOn && endsOn < startsOn) {
    throw Object.assign(
      new Error('Дата окончания спринта не может быть раньше даты начала'),
      { status: 400 },
    );
  }
}

export function nextAutoSprintName(currentName: string): string {
  const trimmed = currentName.trim();
  const match = /^(.*?)(\d+)(\s*)$/.exec(trimmed);
  if (match) {
    const [, prefix, digits, suffix] = match;
    return `${prefix}${Number(digits) + 1}${suffix}`.slice(0, 200);
  }
  return `${trimmed || 'Спринт'} (след.)`.slice(0, 200);
}

function normalizeDecisions(raw: readonly unknown[]): SprintTaskDecision[] {
  return raw.flatMap((item): SprintTaskDecision[] => {
    const d = (item ?? {}) as Record<string, unknown>;
    if (typeof d.recordId !== 'number' || (d.to !== 'sprint' && d.to !== 'backlog' && d.to !== 'drop')) return [];
    const reason = sprintDropReasonByKey(d.reason);
    return [{
      recordId: d.recordId, to: d.to,
      ...(reason ? { reason: reason.key } : {}),
      ...(typeof d.note === 'string' && d.note ? { note: d.note } : {}),
    }];
  });
}

export function normalizeSprintSummary(raw: unknown): Partial<BoardSprintSummarySnapshot> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  if (Object.keys(obj).length === 0) return {};
  return {
    ...(typeof obj.totalTasks === 'number' ? { totalTasks: obj.totalTasks } : {}),
    ...(typeof obj.completedTasks === 'number' ? { completedTasks: obj.completedTasks } : {}),
    ...(typeof obj.incompleteTasks === 'number' ? { incompleteTasks: obj.incompleteTasks } : {}),
    ...(typeof obj.carriedOverTasks === 'number' ? { carriedOverTasks: obj.carriedOverTasks } : {}),
    ...('carryTargetSprintId' in obj
      ? { carryTargetSprintId: obj.carryTargetSprintId == null ? null : Number(obj.carryTargetSprintId) }
      : {}),
    ...(typeof obj.completedEstimate === 'number' ? { completedEstimate: obj.completedEstimate } : {}),
    ...(typeof obj.totalEstimate === 'number' ? { totalEstimate: obj.totalEstimate } : {}),
    ...(Array.isArray(obj.completedRecordIds) ? { completedRecordIds: obj.completedRecordIds.map(Number) } : {}),
    ...(Array.isArray(obj.carriedRecordIds) ? { carriedRecordIds: obj.carriedRecordIds.map(Number) } : {}),
    ...(Array.isArray(obj.decisions) ? { decisions: normalizeDecisions(obj.decisions) } : {}),
  };
}

export function isSprintRecordDone(row: {
  statusKey: string | null;
  statusActive: boolean | null;
  columnStage: string | null;
}): boolean {
  return row.statusKey !== 'cancelled' && (row.columnStage === 'done' || row.statusActive === false);
}

export function isSprintRecordIncomplete(row: {
  statusActive: boolean | null;
  columnStage: string | null;
}): boolean {
  return row.columnStage !== 'done' && row.statusActive !== false;
}
