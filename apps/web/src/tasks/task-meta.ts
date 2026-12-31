import { SOFT_TONES } from '@/components/ui/soft-tones';
import { i18n, t } from '@/i18n';

// Приоритет и теги задачи хранятся в свободном records.data (JSONB):
//   data.priority: 1|2|3  (1 — высокий)
//   data.tags: string[]
// Это не требует формальных полей метамодели и работает «из коробки».

export interface TaskAssignee { id: number; name: string; role: string }

export interface TaskRow {
  id: number;
  title: string;
  statusKey: string | null;
  statusName: string | null;
  statusColor: string | null;
  teamId?: number | null;
  teamName?: string | null;
  projectId?: number | null;   // нужен для фильтра по проекту
  data: Record<string, unknown>;
  assignees: TaskAssignee[];
  dueAt: string | null;
  createdAt: string;
}

export interface TaskStatus {
  key: string;
  name: string;
  color: string;
  active: boolean;
  is_initial: boolean;
  /** Архивный статус из Planfix: в выборе не предлагается (records/status-pick.ts). */
  archived?: boolean;
}

export type Priority = 1 | 2 | 3;

export interface PriorityDef {
  level: Priority;
  label: string;
  dot: string;   // классы фона точки/полоски
  text: string;  // классы текста
  ring: string;  // классы для активной кнопки выбора
}

export const PRIORITIES: readonly PriorityDef[] = [
  { level: 1, label: i18n('Высокий'), dot: 'bg-status-danger-icon', text: 'text-status-danger-fg', ring: 'ring-status-danger-border bg-status-danger-bg text-status-danger-fg' },
  { level: 2, label: i18n('Средний'), dot: 'bg-status-warning-icon', text: 'text-status-warning-fg', ring: 'ring-status-warning-border bg-status-warning-bg text-status-warning-fg' },
  { level: 3, label: i18n('Низкий'), dot: 'bg-muted-foreground', text: 'text-muted-foreground', ring: 'ring-border bg-muted text-muted-foreground' },
];

export function priorityDef(level: number | null | undefined): PriorityDef | null {
  const def = PRIORITIES.find((p) => p.level === level);
  return def ? { ...def, label: t(def.label) } : null;
}

interface HasData { data?: Record<string, unknown> | null }

export function priorityOf(task: HasData): Priority | null {
  const p = task.data?.['priority'];
  return p === 1 || p === 2 || p === 3 ? p : null;
}

export function tagsOf(task: HasData): string[] {
  const t = task.data?.['tags'];
  return Array.isArray(t) ? t.filter((x): x is string => typeof x === 'string') : [];
}

// ── флаги системных папок (data.*), как в SingularityApp ──
//   data.favorite: true  — «Избранное»
//   data.someday:  true  — «Когда-нибудь» (задача без срока, отложенная осознанно)

export function isFavorite(task: HasData): boolean {
  return task.data?.['favorite'] === true;
}

export function isSomeday(task: HasData): boolean {
  return task.data?.['someday'] === true;
}

/** Прогресс чек-листа задачи (records.data.checklist — тот же формат, что в карточке записи). */
export interface ChecklistProgress { done: number; total: number }

export function checklistProgress(task: HasData): ChecklistProgress | null {
  const raw = task.data?.['checklist'];
  if (!Array.isArray(raw) || raw.length === 0) return null;
  let done = 0;
  for (const item of raw) {
    if (item && typeof item === 'object' && (item as { done?: unknown }).done === true) done++;
  }
  return { done, total: raw.length };
}

// Детерминированный цвет плашки тега по строке (стабильная палитра, без хранения).
const TAG_COLORS = [
  SOFT_TONES.info,
  SOFT_TONES.data6,
  SOFT_TONES.success,
  SOFT_TONES.warning,
  SOFT_TONES.danger,
  SOFT_TONES.data3,
  SOFT_TONES.data1,
] as const;

export function tagColor(tag: string): string {
  let h = 0;
  for (let i = 0; i < tag.length; i++) h = (h * 31 + tag.charCodeAt(i)) >>> 0;
  return TAG_COLORS[h % TAG_COLORS.length] ?? TAG_COLORS[0]!;
}
