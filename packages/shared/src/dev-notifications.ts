/** Типы адресных уведомлений раздела «Разработка» (GitLab #431). */
export const DEV_NOTIFICATION_TYPES = [
  { type: 'task_returned', label: 'Задачу вернули с проверки' },
  { type: 'blocker_resolved', label: 'Снят блокер задачи' },
  { type: 'decision_needed', label: 'Ждут моего решения' },
  { type: 'pipeline_failed', label: 'Упала сборка моей задачи' },
  { type: 'release_at_risk', label: 'Релиз под угрозой' },
] as const;

export type DevNotificationType = (typeof DEV_NOTIFICATION_TYPES)[number]['type'];

export const DEV_NOTIFICATION_TYPE_KEYS: readonly DevNotificationType[] = DEV_NOTIFICATION_TYPES.map((t) => t.type);

export function devNotificationLabel(type: DevNotificationType): string {
  return DEV_NOTIFICATION_TYPES.find((t) => t.type === type)!.label;
}
