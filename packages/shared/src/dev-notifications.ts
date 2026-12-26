import { i18n, t } from './i18n/core.js';

/** Типы адресных уведомлений раздела «Разработка» (GitLab #431). */
export const DEV_NOTIFICATION_TYPES = [
  { type: 'task_returned', label: i18n('Задачу вернули с проверки') },
  { type: 'blocker_resolved', label: i18n('Снят блокер задачи') },
  { type: 'decision_needed', label: i18n('Ждут моего решения') },
  { type: 'pipeline_failed', label: i18n('Упала сборка моей задачи') },
  { type: 'release_at_risk', label: i18n('Релиз под угрозой') },
] as const;

export type DevNotificationType = (typeof DEV_NOTIFICATION_TYPES)[number]['type'];

export const DEV_NOTIFICATION_TYPE_KEYS: readonly DevNotificationType[] = DEV_NOTIFICATION_TYPES.map((item) => item.type);

export function devNotificationLabel(type: DevNotificationType): string {
  return t(DEV_NOTIFICATION_TYPES.find((item) => item.type === type)!.label);
}
