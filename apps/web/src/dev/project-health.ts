// Оформление светофора здоровья проекта («В графике / Под риском / Отстаёт»)
// и сдвигов дат плана («+N дн.» / «−N дн.») для списка проектов и панелей
// апдейтов/истории (GitLab #160, #345).

import type { ProjectHealth, ProjectHistoryKind } from '../api';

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
    label: 'В графике',
    pillClass: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
    dotClass: 'bg-emerald-500',
    activeButtonClass: 'border-emerald-500 bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 font-medium',
  },
  {
    value: 'at_risk',
    label: 'Под риском',
    pillClass: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400',
    dotClass: 'bg-amber-500',
    activeButtonClass: 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-300 font-medium',
  },
  {
    value: 'off_track',
    label: 'Отстаёт',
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
  return HEALTH_MAP.get(health) ?? null;
}

export function healthLabel(health: ProjectHealth | null | undefined): string {
  return healthOption(health)?.label ?? 'Без апдейта';
}

export function formatDeltaDays(delta: number | null | undefined): string {
  if (delta == null) return '';
  if (delta === 0) return 'без сдвига';
  return delta > 0 ? `+${delta} дн.` : `${delta} дн.`;
}

export function deltaBadgeClass(delta: number | null | undefined): string {
  if (delta == null || delta === 0) return 'bg-muted text-muted-foreground';
  if (delta > 0) return 'bg-destructive/10 text-destructive border border-destructive/30';
  return 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30';
}

export const HISTORY_KIND_LABELS: Record<ProjectHistoryKind, string> = {
  due_shift: 'Срок проекта',
  start_shift: 'Старт проекта',
  owner_change: 'Владелец',
  milestone_shift: 'Веха / спринт',
  scope_change: 'Состав',
  update: 'Апдейт',
  snapshot: 'Снимок плана',
};
