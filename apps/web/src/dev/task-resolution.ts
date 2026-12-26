import { i18n, t } from '@/i18n';

// Канонические итоги закрытия задачи разработки (GitLab #332, #354).

export const TASK_RESOLUTIONS = ['done', 'wont_do', 'duplicate', 'cannot_reproduce'] as const;
export type TaskResolution = (typeof TASK_RESOLUTIONS)[number];

export const TASK_RESOLUTION_LABELS: Readonly<Record<TaskResolution, string>> = {
  done: i18n('Сделано'),
  wont_do: i18n('Не будем'),
  duplicate: i18n('Дубль'),
  cannot_reproduce: i18n('Не воспроизводится'),
};

export const TASK_RESOLUTION_OPTIONS: ReadonlyArray<{ value: TaskResolution; label: string }> = [
  { value: 'done', label: i18n('Сделано') },
  { value: 'wont_do', label: i18n('Не будем') },
  { value: 'duplicate', label: i18n('Дубль') },
  { value: 'cannot_reproduce', label: i18n('Не воспроизводится') },
];

const RESOLUTION_SET: ReadonlySet<string> = new Set(TASK_RESOLUTIONS);

export function isTaskResolution(value: unknown): value is TaskResolution {
  return typeof value === 'string' && RESOLUTION_SET.has(value);
}

export function resolutionLabel(value: unknown): string {
  if (isTaskResolution(value)) return t(TASK_RESOLUTION_LABELS[value]);
  return '—';
}

/** Целевой статус при закрытии задачи с выбранным итогом. */
export function statusForResolution(resolution: TaskResolution): 'done' | 'cancelled' {
  return resolution === 'done' ? 'done' : 'cancelled';
}
