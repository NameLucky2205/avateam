/**
 * «Не делаем» при закрытии спринта (GitLab #405) — один перечень для сервера и окна.
 * resolution — итог закрытия задачи, к которому сводится причина.
 */
export const SPRINT_DROP_REASONS = [
  { key: 'outdated', label: 'Неактуально', resolution: 'wont_do' },
  { key: 'duplicate', label: 'Дубль', resolution: 'duplicate' },
  { key: 'other_way', label: 'Решим иначе', resolution: 'wont_do' },
  { key: 'other', label: 'Другое', resolution: 'wont_do' },
] as const;

export type SprintDropReason = (typeof SPRINT_DROP_REASONS)[number];
export type SprintDropReasonKey = SprintDropReason['key'];

/** С какого числа незаконченных спринтов задачу отмечают на карточке, в «Бэклоге» и в окне закрытия. */
export const CARRY_WARN_FROM = 2;

export function sprintDropReasonByKey(key: unknown): SprintDropReason | null {
  return SPRINT_DROP_REASONS.find((r) => r.key === key) ?? null;
}
