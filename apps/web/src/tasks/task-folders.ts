// Умные папки экрана «Задачи» на языке серверного Filter DSL.
//
// Раньше папки и их счётчики считались в браузере поверх выборки limit:1000:
// «Сегодня — 12» означало «12 из случайной тысячи задач», а не 12 задач. Здесь
// то же самое описано условиями, которые считает сервер — одним проходом для
// всех папок сразу (POST /api/records/counts) и постранично для открытой.
//
// Определения обязаны совпадать с предикатами task-meta/SingularityTasks:
// isDone (задача закрыта — правило records/list-model:isOpen), isSomeday
// (data.someday), isFavorite (data.favorite), срок относительно сегодняшнего дня.

import type { FilterGroup, FilterItem } from '../api';
import type { FilterStatus } from '../filters';

export type FolderKey = 'today' | 'plans' | 'inbox' | 'favorites' | 'someday' | 'all' | 'done';

export const FOLDER_KEYS: readonly FolderKey[] = [
  'today', 'plans', 'inbox', 'favorites', 'someday', 'all', 'done',
];

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/**
 * Условие «задача не завершена» — общее правило сервера (спец-поле lifeState,
 * apps/api/src/record-open.ts): статус активный; статуса нет — решает статус
 * Planfix, если он есть; не знаем ничего — открыта.
 *
 * Папки считали по-своему: задачу без системного статуса — всегда открытой,
 * даже закрытую в Planfix, а «Обзор» — всегда закрытой. Одна и та же задача
 * числилась в «Задачах» и пропадала из плитки (жучок №150).
 */
const OPEN: FilterItem = { field: 'lifeState', op: 'eq', value: 'open' };
/** «Задача завершена» — отрицание того же правила: вместе папки покрывают всё. */
const DONE: FilterItem = { field: 'lifeState', op: 'eq', value: 'done' };

/**
 * Флаг в data выключен ИЛИ отсутствует.
 *
 * Просто `ne 'true'` сюда не годится: у задачи без этого ключа `data->>'someday'`
 * равен NULL, сравнение даёт NULL, и запись выпадает из выборки. Именно так
 * «Все» потеряли бы все задачи, которых никто не откладывал.
 */
function flagOff(key: string): FilterGroup {
  return {
    logic: 'OR',
    items: [
      { field: `data.${key}`, op: 'is_null' },
      { field: `data.${key}`, op: 'ne', value: 'true' },
    ],
  };
}

/** Флаг в data включён. JSONB отдаёт значение текстом, поэтому сравниваем со строкой. */
function flagOn(key: string): FilterItem {
  return { field: `data.${key}`, op: 'eq', value: 'true' };
}

export interface FolderCtx {
  statuses: readonly FilterStatus[];
  now: Date;
}

/**
 * Условие одной папки. Совпадает с браузерными предикатами один в один:
 *   today     — не завершена, не отложена, срок сегодня или раньше;
 *   plans     — не завершена, не отложена, срок позже сегодня;
 *   inbox     — не завершена, не отложена, срока нет;
 *   favorites — не завершена, отмечена звездой (отложенные тоже видны);
 *   someday   — не завершена, отложена;
 *   all       — не завершена и не отложена;
 *   done      — завершена.
 */
export function folderFilter(key: FolderKey, ctx: FolderCtx): FilterGroup {
  const today = startOfDay(ctx.now);
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const open = [OPEN];

  switch (key) {
    case 'done':
      return { logic: 'AND', items: [DONE] };
    case 'favorites':
      return { logic: 'AND', items: [...open, flagOn('favorite')] };
    case 'someday':
      return { logic: 'AND', items: [...open, flagOn('someday')] };
    case 'all':
      return { logic: 'AND', items: [...open, flagOff('someday')] };
    case 'inbox':
      return { logic: 'AND', items: [...open, flagOff('someday'), { field: 'dueAt', op: 'is_null' }] };
    case 'today':
      // «Сегодня» включает и просроченное: срок раньше завтрашней полуночи.
      return {
        logic: 'AND',
        items: [
          ...open,
          flagOff('someday'),
          { field: 'dueAt', op: 'not_null' },
          { field: 'dueAt', op: 'lt', value: tomorrow.toISOString() },
        ],
      };
    case 'plans':
      return {
        logic: 'AND',
        items: [
          ...open,
          flagOff('someday'),
          { field: 'dueAt', op: 'gte', value: tomorrow.toISOString() },
        ],
      };
  }
}

/** Все папки разом — тело для POST /api/records/counts. */
export function folderBuckets(ctx: FolderCtx): Record<FolderKey, FilterGroup> {
  return Object.fromEntries(
    FOLDER_KEYS.map((k) => [k, folderFilter(k, ctx)])
  ) as Record<FolderKey, FilterGroup>;
}
