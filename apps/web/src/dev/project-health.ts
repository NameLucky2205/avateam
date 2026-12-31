// Оформление светофора здоровья проекта («В графике / Под риском / Отстаёт»)
// и сдвигов дат плана («+N дн.» / «−N дн.») для списка проектов и панелей
// апдейтов/истории (GitLab #160, #345).

import type { ProjectHealth, ProjectHistoryKind } from '../api';
import { i18n, t } from '@/i18n';

export interface HealthOption {
  value: ProjectHealth;
  label: string;
  pillClass: string;
  dotClass: string;
  activeButtonClass: string;
}

export const PROJECT_HEALTH_OPTIONS: readonly HealthOption[] = [
  {
    value: 'on_track',
    label: i18n('В графике'),
    pillClass: 'border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-fg)]',
    dotClass: 'bg-status-success-icon',
    activeButtonClass: 'border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-fg)] font-medium',
  },
  {
    value: 'at_risk',
    label: i18n('Под риском'),
    pillClass: 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-fg)]',
    dotClass: 'bg-status-warning-icon',
    activeButtonClass: 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-fg)] font-medium',
  },
  {
    value: 'off_track',
    label: i18n('Отстаёт'),
    pillClass: 'border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-fg)]',
    dotClass: 'bg-destructive',
    activeButtonClass: 'border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-fg)] font-medium',
  },
];

const HEALTH_MAP = new Map<ProjectHealth, HealthOption>(
  PROJECT_HEALTH_OPTIONS.map((o) => [o.value, o]),
);

export function healthOption(health: ProjectHealth | null | undefined): HealthOption | null {
  if (!health) return null;
  const opt = HEALTH_MAP.get(health);
  return opt ? { ...opt, label: t(opt.label) } : null;
}

export function healthLabel(health: ProjectHealth | null | undefined): string {
  return healthOption(health)?.label ?? t('Без апдейта');
}

export function formatDeltaDays(delta: number | null | undefined): string {
  if (delta == null) return '';
  if (delta === 0) return t('без сдвига');
  return delta > 0 ? t('+{v0} дн.', { v0: delta }) : t('{v0} дн.', { v0: delta });
}

export function deltaBadgeClass(delta: number | null | undefined): string {
  if (delta == null || delta === 0) return 'bg-muted text-muted-foreground';
  if (delta > 0) return 'bg-[var(--tone-danger-bg)] text-[var(--tone-danger-fg)] border border-[var(--tone-danger-border)]';
  return 'bg-[var(--tone-success-bg)] text-[var(--tone-success-fg)] border border-[var(--tone-success-border)]';
}

export const HISTORY_KIND_LABELS: Record<ProjectHistoryKind, string> = {
  due_shift: i18n('Срок проекта'),
  start_shift: i18n('Старт проекта'),
  owner_change: i18n('Владелец'),
  milestone_shift: i18n('Веха / спринт'),
  scope_change: i18n('Состав'),
  update: i18n('Апдейт'),
  snapshot: i18n('Снимок плана'),
};
