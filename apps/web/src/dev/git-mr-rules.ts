// Справочники и пресет таблицы правил «событие MR → статус» в настройках доски (GitLab #355).
import type { BoardColumn, GitMrRule, GitMrRuleEvent } from '../api';
import { i18n, t } from '@/i18n';

export interface TaskStatusOption {
  key: string;
  name: string;
}

export const GIT_MR_EVENT_OPTIONS: ReadonlyArray<{ value: GitMrRuleEvent; label: string }> = [
  { value: 'draft', label: i18n('Черновик') },
  { value: 'opened', label: i18n('Открыт') },
  { value: 'merged', label: i18n('Влит') },
];

export const DEFAULT_TASK_STATUS_OPTIONS: readonly TaskStatusOption[] = [
  { key: 'new', name: i18n('Новая') },
  { key: 'in_progress', name: i18n('В работе') },
  { key: 'review', name: i18n('На проверке') },
  { key: 'done', name: i18n('Выполнена') },
  { key: 'cancelled', name: i18n('Отменена') },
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
  const source = base.length ? base : DEFAULT_TASK_STATUS_OPTIONS;
  const translateDefaults = !base.length;
  for (const s of source) {
    if (!seen.has(s.key)) seen.set(s.key, { key: s.key, name: translateDefaults ? t(s.name) : s.name });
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
