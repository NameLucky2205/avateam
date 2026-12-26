// Чистые правила экрана «Замыслы» (GitLab #399, Figma 461:5596).
// Без обращений к БД — проверяются модульными тестами.

export type IdeaStatus = 'draft' | 'discussing' | 'ready' | 'accepted' | 'postponed' | 'rejected';
export type IdeaGroupKind = 'discussing' | 'accepted' | 'closed';

export const IDEA_STATUSES: readonly IdeaStatus[] = [
  'draft', 'discussing', 'ready', 'accepted', 'postponed', 'rejected',
] as const;

const OPTION_LETTERS = ['А', 'Б', 'В', 'Г', 'Д', 'Е', 'Ж', 'З', 'И', 'К'] as const;

/** В какой раздел экрана попадает замысел (3 таблицы по макету 461:5596). */
export function ideaGroupOf(status: IdeaStatus): IdeaGroupKind {
  if (status === 'accepted') return 'accepted';
  if (status === 'postponed' || status === 'rejected') return 'closed';
  return 'discussing';
}

/** Следующая буква варианта (А, Б, В…); при переполнении — номер. */
export function nextOptionLabel(existingLabels: readonly string[]): string {
  const taken = new Set(existingLabels.map((l) => l.trim().toUpperCase()));
  for (const letter of OPTION_LETTERS) {
    if (!taken.has(letter)) return letter;
  }
  return String(existingLabels.length + 1);
}

/** Процент голосов для шкалы варианта (0..100). */
export function optionVotePercent(votes: number, totalVotes: number): number {
  if (totalVotes <= 0 || votes <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((votes / totalVotes) * 100)));
}

/** Сводка счётчиков для чипов-фильтров экрана «Замыслы». */
export interface IdeaCounts {
  all: number;
  discussing: number;
  accepted: number;
  postponed: number;
  rejected: number;
}

export function summarizeIdeaCounts(statuses: readonly IdeaStatus[]): IdeaCounts {
  let discussing = 0;
  let accepted = 0;
  let postponed = 0;
  let rejected = 0;
  for (const s of statuses) {
    if (s === 'accepted') accepted += 1;
    else if (s === 'postponed') postponed += 1;
    else if (s === 'rejected') rejected += 1;
    else discussing += 1;
  }
  return { all: statuses.length, discussing, accepted, postponed, rejected };
}

/** Вычисляет процент выполнения эпика (0..100). */
export function epicProgressPercent(done: number, total: number): number {
  if (total <= 0 || done <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((done / total) * 100)));
}

/** Проверяет, допустим ли переход статуса замысла при принятии решения. */
export function isDecisionStatus(status: IdeaStatus): status is 'accepted' | 'postponed' | 'rejected' {
  return status === 'accepted' || status === 'postponed' || status === 'rejected';
}
