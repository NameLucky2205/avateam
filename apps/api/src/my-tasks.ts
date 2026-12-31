// «Мои задачи» по сроку — для ассистента и агентов (инструмент my_tasks).
//
// Подсказка ассистента «Какие мои задачи просрочены?» отвечала «просроченных
// нет»: инструмента «мои задачи» у модели не было, и она искала полнотекстом
// слово «просроченные» — нашла договор «ДОГОВОРЫ просроченные на 03.09.2020» и
// чужие выполненные задачи (жучок №157). Здесь тот же отбор, что у «Задач» и
// «Обзора»: я исполнитель, задача открыта (record-open.ts), просрочена — срок
// раньше начала сегодняшнего дня в поясе организации (overdue.ts).

import { isValidTimezone, zonedDateStart, zonedParts } from '@avateam/shared';
import { searchRecordsByFilter, type Viewer } from './records.js';
import * as overdue from './overdue.js';
import { formatLocalDateTime } from './local-dates.js';
import { userTimezone } from './user-timezone.js';
import type { FilterGroup, FilterItem } from './filter.js';

export const MY_TASKS_DUE = ['overdue', 'today', 'week', 'open'] as const;
export type MyTasksDue = (typeof MY_TASKS_DUE)[number];

const DAY_MS = 86_400_000;
const WEEK_DAYS = 7;

/** Коротко о задаче: модели нужен ответ человеку, а не все поля записи. */
export interface MyTaskItem {
  id: number;
  title: string;
  objectTypeKey: 'task';
  statusName: string | null;
  dueAt: string | null;
  /**
   * Тот же срок в поясе пользователя, «10.09.2026 23:59». ISO в UTC модель
   * пересказывала как есть — и называла дату на день раньше (GitLab #48).
   */
  dueAtLocal: string | null;
  projectName: string | null;
}

export interface MyTasksResult {
  /** Что именно отобрано — словами, чтобы модель пересказала правило, а не выдумала. */
  rule: string;
  total: number;
  data: MyTaskItem[];
}

/**
 * Начало календарных суток через `days` дней от `todayStart` в `timeZone`.
 * Учитывает 23- и 25-часовые сутки при переводе часов на летнее/зимнее время
 * (#589); без валидного пояса сохраняет прежнее смещение на days * 24 ч.
 */
function addDaysBoundary(todayStart: Date, days: number, timeZone?: string): Date {
  if (timeZone && isValidTimezone(timeZone)) {
    const local = zonedParts(todayStart, timeZone);
    const next = new Date(Date.UTC(local.year, local.month - 1, local.day + days));
    return zonedDateStart(timeZone, next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
  }
  return new Date(todayStart.getTime() + days * DAY_MS);
}

/** Условие отбора по сроку поверх «я исполнитель и задача открыта». */
export function myTasksFilter(due: MyTasksDue, todayStart: Date, timeZone?: string): FilterGroup {
  const open: FilterItem = { field: 'lifeState', op: 'eq', value: 'open' };
  const at = (days: number): string => addDaysBoundary(todayStart, days, timeZone).toISOString();
  const items: FilterItem[] = [open];
  if (due === 'overdue') {
    items.push({ field: 'dueAt', op: 'lt', value: todayStart.toISOString() });
  } else if (due === 'today') {
    items.push({ field: 'dueAt', op: 'gte', value: todayStart.toISOString() }, { field: 'dueAt', op: 'lt', value: at(1) });
  } else if (due === 'week') {
    items.push({ field: 'dueAt', op: 'gte', value: todayStart.toISOString() }, { field: 'dueAt', op: 'lt', value: at(WEEK_DAYS) });
  }
  return { logic: 'AND', items };
}

const RULES: Readonly<Record<MyTasksDue, string>> = {
  overdue: 'Открытые задачи, где вы исполнитель, со сроком раньше сегодняшнего дня',
  today: 'Открытые задачи, где вы исполнитель, со сроком сегодня',
  week: 'Открытые задачи, где вы исполнитель, со сроком в ближайшие 7 дней',
  open: 'Все открытые задачи, где вы исполнитель',
};

export async function listMyTasks(
  viewer: Viewer, opts: { due: MyTasksDue; limit: number; now?: Date; timeZone?: string },
): Promise<MyTasksResult> {
  const now = opts.now ?? new Date();
  const validExplicitZone = opts.timeZone && isValidTimezone(opts.timeZone) ? opts.timeZone : undefined;
  const timeZone = validExplicitZone ?? await userTimezone(viewer.userId);
  const filterZone = validExplicitZone
    ?? ((opts.due === 'today' || opts.due === 'week') && typeof overdue.dayTimeZone === 'function'
      ? await overdue.dayTimeZone()
      : timeZone);
  const todayStart = validExplicitZone
    ? (() => {
        const p = zonedParts(now, validExplicitZone);
        return zonedDateStart(validExplicitZone, p.year, p.month, p.day);
      })()
    : await overdue.overdueBefore(opts.now);
  const res = await searchRecordsByFilter(viewer, {
    objectTypeKey: 'task',
    taskScope: 'mine',
    filter: myTasksFilter(opts.due, todayStart, filterZone),
    sort: [{ field: 'dueAt', dir: 'asc' }],
    page: 1,
    limit: opts.limit,
  });
  const data = (res.data as Array<Record<string, unknown>>).map((r): MyTaskItem => ({
    id: Number(r.id),
    title: String(r.title ?? ''),
    objectTypeKey: 'task',
    statusName: typeof r.statusName === 'string' ? r.statusName : null,
    dueAt: r.dueAt == null ? null : new Date(r.dueAt as string).toISOString(),
    dueAtLocal: r.dueAt == null ? null : formatLocalDateTime(r.dueAt, timeZone),
    projectName: typeof r.projectName === 'string' ? r.projectName : null,
  }));
  // total посчитан всегда (withTotal не передаём); ?? — только для типа.
  return { rule: RULES[opts.due], total: res.meta.total ?? data.length, data };
}
