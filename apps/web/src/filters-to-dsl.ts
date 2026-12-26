// Перевод условий панель-фильтра (FilterConditions) в серверный Filter DSL.
//
// Зачем: те же условия до сих пор проверялись в браузере (matchesFilter) поверх
// выборки limit:1000. На базе с десятками тысяч задач это значит, что и список,
// и счётчик считаются по случайной тысяче записей — цифры в меню не совпадают с
// действительностью. Сервер умеет считать это сам (POST /records/search и
// /records/counts), ему нужно только то же условие на его языке.
//
// matchesFilter остаётся: он всё ещё нужен там, где набор уже в памяти (например,
// дофильтровка загруженной страницы). Обе ветки обязаны давать один результат —
// на этом стоят тесты filters-to-dsl.test.ts.

import type { FilterConditions, FilterStatus } from './filters';
import type { FilterGroup, FilterItem } from './api';

export interface DslContext {
  userId: number;
  /** Статусы типа объекта: DSL умеет сравнивать ключ статуса, но не знает про active. */
  statuses: readonly FilterStatus[];
  now: Date;
}

const DAY_MS = 86_400_000;

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** Границы суток в ISO — сервер сравнивает dueAt как timestamptz. */
function iso(d: Date): string {
  return d.toISOString();
}

/** Ключи статусов по признаку активности: DSL фильтрует по ключу, а не по флагу. */
function statusKeys(ctx: DslContext, active: boolean): string[] {
  return ctx.statuses.filter((s) => s.active === active).map((s) => s.key);
}

/**
 * Условие «статус открыт/завершён» через перечень ключей.
 *
 * Пустой перечень — это не «условие не задано», а «подходящих статусов нет»:
 * такой фильтр обязан вернуть пусто. Выражаем заведомо ложным условием, иначе
 * пропажа условия молча расширила бы выборку.
 */
function statusStateItems(ctx: DslContext, state: 'open' | 'done'): FilterItem[] {
  const keys = statusKeys(ctx, state === 'open');
  if (keys.length) return [{ field: 'status', op: 'in', value: keys }];
  return [{ field: 'status', op: 'is_null' }, { field: 'status', op: 'not_null' }];
}

/**
 * Условия по сроку. Для 'overdue' и 'yesterday' matchesFilter дополнительно
 * отбрасывает завершённые — повторяем это здесь, иначе в «Просроченных» на
 * сервере появятся закрытые задачи, которых в браузерной версии не было.
 */
function dueItems(
  due: NonNullable<FilterConditions['due']>,
  ctx: DslContext
): Array<FilterItem | FilterGroup> {
  if (due === 'any') return [];

  const today = startOfDay(ctx.now);
  const tomorrow = new Date(today.getTime() + DAY_MS);
  const weekEnd = new Date(today.getTime() + 7 * DAY_MS);
  // Вчерашняя полночь — через конструктор Date, а не «минус сутки»: в день
  // перехода на летнее время арифметика по миллисекундам уезжает на час.
  const yesterday = new Date(ctx.now.getFullYear(), ctx.now.getMonth(), ctx.now.getDate() - 1);

  const notDone = statusStateItems(ctx, 'open');

  if (due === 'none') return [{ field: 'dueAt', op: 'is_null' }];
  if (due === 'today') {
    return [
      { field: 'dueAt', op: 'not_null' },
      { field: 'dueAt', op: 'gte', value: iso(today) },
      { field: 'dueAt', op: 'lt', value: iso(tomorrow) },
    ];
  }
  if (due === 'overdue') {
    return [
      { field: 'dueAt', op: 'not_null' },
      { field: 'dueAt', op: 'lt', value: iso(today) },
      ...notDone,
    ];
  }
  if (due === 'week') {
    // 'week' в matchesFilter — это «сегодня или в пределах недели», то есть от
    // начала сегодняшнего дня и до конца седьмых суток.
    return [
      { field: 'dueAt', op: 'not_null' },
      { field: 'dueAt', op: 'gte', value: iso(today) },
      { field: 'dueAt', op: 'lt', value: iso(weekEnd) },
    ];
  }
  if (due === 'yesterday') {
    return [
      { field: 'dueAt', op: 'not_null' },
      { field: 'dueAt', op: 'gte', value: iso(yesterday) },
      { field: 'dueAt', op: 'lt', value: iso(today) },
      ...notDone,
    ];
  }
  return [];
}

/**
 * Условия панель-фильтра → Filter DSL. Пустые условия дают пустую группу AND,
 * которую сервер трактует как «без ограничений».
 */
export function filterToDsl(
  cond: FilterConditions | undefined | null,
  ctx: DslContext
): FilterGroup {
  const items: Array<FilterItem | FilterGroup> = [];
  if (!cond) return { logic: 'AND', items };

  const projects = cond.projectIds?.length
    ? cond.projectIds
    : (cond.projectId != null ? [cond.projectId] : null);
  if (projects) items.push({ field: 'projectId', op: 'in', value: projects });

  /*
   * «Мои» — то, что я веду: исполнитель ИЛИ постановщик.
   *
   * Список считал только исполнителя, а «Мои сделки» на «Обзоре» — автора или
   * исполнителя: виджет показывал десять сделок, а раздел по тому же слову —
   * ни одной.
   */
  if (cond.mine) {
    items.push({
      logic: 'OR',
      items: [
        { field: 'assignee', op: 'eq', value: ctx.userId },
        { field: 'authorId', op: 'eq', value: ctx.userId },
      ],
    });
  }

  if (cond.authorMine) {
    // matchesFilter учитывает автора ТОЛЬКО если поле есть в data, иначе условие
    // игнорируется. Повторяем эту снисходительность: «поля нет ИЛИ оно моё».
    // Ключ исторически встречается в двух написаниях — проверяем оба.
    items.push({
      logic: 'OR',
      items: [
        {
          logic: 'AND',
          items: [
            { field: 'data.authorId', op: 'is_null' },
            { field: 'data.author_id', op: 'is_null' },
          ],
        },
        { field: 'data.authorId', op: 'eq', value: ctx.userId },
        { field: 'data.author_id', op: 'eq', value: ctx.userId },
      ],
    });
  }

  if (cond.unassigned) items.push({ field: 'assignee', op: 'is_null' });
  if (cond.clientWaiting) items.push({ field: 'clientWaiting', op: 'not_null' });
  // Срок ответа обращения раньше текущего момента — «Просроченные» (AVA-61420).
  if (cond.slaOverdue) items.push({ field: 'slaDeadlineAt', op: 'lt', value: ctx.now.toISOString() });
  if (cond.notLegacy) items.push({ field: 'data._planfixId', op: 'is_null' });
  if (cond.deleteRequested) items.push({ field: 'deleteRequestedAt', op: 'not_null' });
  if (cond.notDeleteRequested) items.push({ field: 'deleteRequestedAt', op: 'is_null' });
  if (cond.supportLine != null) items.push({ field: 'supportLine', op: 'eq', value: cond.supportLine });
  if (cond.assigneeId != null) items.push({ field: 'assignee', op: 'eq', value: cond.assigneeId });
  if (cond.statusKey != null) items.push({ field: 'status', op: 'eq', value: cond.statusKey });

  if (cond.statusState === 'open') items.push(...statusStateItems(ctx, 'open'));
  if (cond.statusState === 'done') items.push(...statusStateItems(ctx, 'done'));

  if (cond.due != null) items.push(...dueItems(cond.due, ctx));

  const search = cond.search?.trim();
  if (search) items.push({ field: 'title', op: 'contains', value: search });

  return { logic: 'AND', items };
}

/** Объединить несколько групп в одну (AND). Пустые пропускаются. */
export function andGroups(...groups: Array<FilterGroup | null | undefined>): FilterGroup {
  const items = groups.filter((g): g is FilterGroup => !!g && g.items.length > 0);
  return { logic: 'AND', items };
}
