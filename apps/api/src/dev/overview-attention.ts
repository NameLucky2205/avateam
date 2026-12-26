// «Требует внимания» на «Обзоре проекта» (GitLab #390): чистое правило отбора без базы.
import type { EstimateScale } from './boards.js';
import type { WorkDetails } from './my-work.js';

/** Причины по важности: первая становится меткой строки, остальные — подписью. */
export const ATTENTION_REASONS = ['returned', 'blocked', 'overdue', 'unassigned'] as const;
export type AttentionReason = (typeof ATTENTION_REASONS)[number];

/** Открытая задача спринта, а без спринта — начатая на досках проекта. */
export interface OverviewTask extends Pick<WorkDetails, 'path' | 'since' | 'returned' | 'blockedBy' | 'assignees'> {
  id: number;
  title: string;
  statusName: string | null;
  boardId: number;
  dueAt: string | null;
  estimate: number | null;
  estimateScale: EstimateScale;
  /** Сколько раз возвращали с проверки или из закрытых. */
  returns: number;
}

export interface AttentionTask extends OverviewTask {
  key: string;
  reasons: AttentionReason[];
}

/** Почему задача требует внимания; пусто — не требует. */
export function attentionReasons(
  task: Pick<OverviewTask, 'returned' | 'returns' | 'blockedBy' | 'dueAt' | 'assignees'>, overdueBefore: Date,
): AttentionReason[] {
  const holds: Record<AttentionReason, boolean> = {
    // Один давний возврат, после которого задачу снова сдали, — уже не новость; два — знак, что её носит по кругу.
    returned: task.returned || task.returns >= 2,
    blocked: task.blockedBy.length > 0,
    overdue: task.dueAt !== null && Date.parse(task.dueAt) < overdueBefore.getTime(),
    unassigned: task.assignees.length === 0,
  };
  return ATTENTION_REASONS.filter((reason) => holds[reason]);
}

/** Строка на задачу, даже если причин несколько: сначала важная причина, потом — у кого их больше. */
export function pickAttention<T extends OverviewTask>(tasks: readonly T[], overdueBefore: Date): Array<T & { reasons: AttentionReason[] }> {
  const rank = (reason: AttentionReason): number => ATTENTION_REASONS.indexOf(reason);
  return tasks.map((task) => ({ ...task, reasons: attentionReasons(task, overdueBefore) }))
    .filter((task) => task.reasons.length > 0)
    .sort((a, b) => rank(a.reasons[0]!) - rank(b.reasons[0]!) || b.reasons.length - a.reasons.length
      || b.returns - a.returns || (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999') || a.id - b.id);
}

export interface SprintStep { key: 'done' | 'stage' | 'review' | 'active' | 'todo'; name: string; tasks: number; points: number }

/** Открытые задачи по шагам пути, от ближних к проду до нетронутых. Сделанные добавляет спринт. */
export function openSteps(tasks: ReadonlyArray<Pick<OverviewTask, 'estimate' | 'path'>>): SprintStep[] {
  const found = new Map<string, SprintStep & { order: number }>();
  for (const { path, estimate } of tasks) {
    const name = path.steps[path.current] ?? 'К работе';
    const key = (['todo', 'active', 'review'] as const)[path.current] ?? 'stage';
    const step = found.get(name) ?? { key, name, tasks: 0, points: 0, order: path.current };
    step.tasks += 1;
    step.points += estimate ?? 0;
    found.set(name, step);
  }
  return [...found.values()].sort((a, b) => b.order - a.order).map(({ order: _o, ...step }) => step);
}
