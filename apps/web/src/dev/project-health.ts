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
    pillClass: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
    dotClass: 'bg-emerald-500',
    activeButtonClass: 'border-emerald-500 bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 font-medium',
  },
  {
    value: 'at_risk',
    label: i18n('Под риском'),
    pillClass: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400',
    dotClass: 'bg-amber-500',
    activeButtonClass: 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-300 font-medium',
  },
  {
    value: 'off_track',
    label: i18n('Отстаёт'),
    pillClass: 'border-destructive/40 bg-destructive/10 text-destructive',
    dotClass: 'bg-destructive',
    activeButtonClass: 'border-destructive bg-destructive/15 text-destructive font-medium',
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
  if (delta > 0) return 'bg-destructive/10 text-destructive border border-destructive/30';
  return 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30';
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
