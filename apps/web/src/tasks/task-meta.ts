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
  { level: 1, label: i18n('Высокий'), dot: 'bg-status-danger-icon', text: 'text-status-danger-fg', ring: 'ring-red-500/40 bg-status-danger-bg text-status-danger-fg' },
  { level: 2, label: i18n('Средний'), dot: 'bg-status-warning-icon', text: 'text-status-warning-fg', ring: 'ring-amber-500/40 bg-status-warning-bg text-status-warning-fg' },
  { level: 3, label: i18n('Низкий'), dot: 'bg-slate-400', text: 'text-slate-500', ring: 'ring-slate-400/40 bg-slate-400/10 text-slate-600' },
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
  'bg-status-info-bg text-status-info-fg',
  'bg-violet-100 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300',
  'bg-status-success-bg text-status-success-fg',
  'bg-status-warning-bg text-status-warning-fg',
  'bg-status-danger-bg text-status-danger-fg',
  'bg-teal-100 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300',
  'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300',
];

export function tagColor(tag: string): string {
  let h = 0;
  for (let i = 0; i < tag.length; i++) h = (h * 31 + tag.charCodeAt(i)) >>> 0;
  return TAG_COLORS[h % TAG_COLORS.length] ?? TAG_COLORS[0]!;
}
