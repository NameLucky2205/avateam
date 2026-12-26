// Справочники и пресет таблицы правил «событие MR → статус» в настройках доски (GitLab #355).
import type { BoardColumn, GitMrRule, GitMrRuleEvent } from '../api';

export interface TaskStatusOption {
  key: string;
  name: string;
}

export const GIT_MR_EVENT_OPTIONS: ReadonlyArray<{ value: GitMrRuleEvent; label: string }> = [
  { value: 'draft', label: 'Черновик' },
  { value: 'opened', label: 'Открыт' },
  { value: 'merged', label: 'Влит' },
];

export const DEFAULT_TASK_STATUS_OPTIONS: readonly TaskStatusOption[] = [
  { key: 'new', name: 'Новая' },
  { key: 'in_progress', name: 'В работе' },
  { key: 'review', name: 'На проверке' },
  { key: 'done', name: 'Выполнена' },
  { key: 'cancelled', name: 'Отменена' },
];

/** Пресет кнопки «Стандартные: staging → На проверке, main → Выполнена». */
export const PRESET_GIT_MR_RULES: readonly GitMrRule[] = [
  { event: 'draft', branch: '*', statusKey: 'in_progress' },
  { event: 'opened', branch: '*', statusKey: 'review' },
  { event: 'merged', branch: 'staging', statusKey: 'review' },
  { event: 'merged', branch: 'main', statusKey: 'done' },
];

/** Объединяет статусы задачи со статусами колонок доски и сохранённых правил, чтобы не потерять кастомные ключи. */
export function mergeTaskStatusOptions(
  base: readonly TaskStatusOption[],
  columns: readonly BoardColumn[] = [],
  rules: readonly GitMrRule[] | null = null,
): TaskStatusOption[] {
  const seen = new Map<string, TaskStatusOption>();
  for (const s of base.length ? base : DEFAULT_TASK_STATUS_OPTIONS) {
    if (!seen.has(s.key)) seen.set(s.key, { key: s.key, name: s.name });
  }
  for (const col of columns) {
    if (col.statusKey && !seen.has(col.statusKey)) {
      seen.set(col.statusKey, { key: col.statusKey, name: col.name });
    }
  }
  for (const rule of rules ?? []) {
    if (rule.statusKey && !seen.has(rule.statusKey)) {
      seen.set(rule.statusKey, { key: rule.statusKey, name: rule.statusKey });
    }
  }
  return [...seen.values()];
}
