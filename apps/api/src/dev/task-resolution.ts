// Канонические итоги закрытия задачи и нормализация названий релизов (GitLab #332).
// Значения совпадают с dev_intake_state.resolution из #354 (0304_dev_intake_triage.sql).

export const TASK_RESOLUTIONS = ['done', 'wont_do', 'duplicate', 'cannot_reproduce'] as const;
export type TaskResolution = (typeof TASK_RESOLUTIONS)[number];

export const TASK_RESOLUTION_LABELS: Readonly<Record<TaskResolution, string>> = {
  done: 'Сделано',
  wont_do: 'Не будем',
  duplicate: 'Дубль',
  cannot_reproduce: 'Не воспроизводится',
};

const RESOLUTION_SET: ReadonlySet<string> = new Set(TASK_RESOLUTIONS);

/** Проверка, является ли значение каноническим итогом закрытия. */
export function isTaskResolution(value: unknown): value is TaskResolution {
  return typeof value === 'string' && RESOLUTION_SET.has(value);
}

/** Вернуть валидный итог закрытия или null. */
export function normalizeTaskResolution(value: unknown): TaskResolution | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return isTaskResolution(trimmed) ? trimmed : null;
}

/**
 * Итог по умолчанию при переходе в конечный статус (active = false):
 *   • cancelled → 'wont_do'
 *   • done / прочие закрытые → 'done'
 *   • открытые статусы → null
 */
export function defaultResolutionForStatus(
  statusKey: string,
  statusActive: boolean | null,
): TaskResolution | null {
  if (statusActive !== false) return null;
  return statusKey === 'cancelled' ? 'wont_do' : 'done';
}

export const MAX_RELEASE_NAME_LEN = 120;

/** Нормализовать имя релиза («v0.13.0» или название вехи). */
export function normalizeReleaseName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_RELEASE_NAME_LEN);
}
