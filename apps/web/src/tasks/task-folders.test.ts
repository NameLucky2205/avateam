import { describe, it, expect } from 'vitest';

import { folderFilter, folderBuckets, FOLDER_KEYS, type FolderCtx, type FolderKey } from './task-folders';
import type { FilterGroup, FilterItem, RecordFull, StatusRow } from '../api';
import { isFavorite, isSomeday } from './task-meta';
import { isOpen } from '../records/list-model';

/**
 * Папки экрана «Задачи» на языке серверного DSL.
 *
 * Главное — папки обязаны отбирать ровно то же, что отбирали браузерные
 * предикаты. Ниже условие каждой папки исполняется на наборе задач и сверяется
 * с эталоном, посчитанным теми же правилами, что были в SingularityTasks.
 */
const NOW = new Date('2026-08-05T15:30:00');

const ctx: FolderCtx = {
  statuses: [
    { key: 'new', active: true },
    { key: 'in_progress', active: true },
    { key: 'done', active: false },
  ],
  now: NOW,
};

interface Task {
  title: string;
  statusKey: string | null;
  dueAt: string | null;
  data: Record<string, unknown>;
}

const task = (over: Partial<Task>): Task => ({
  title: 'задача',
  statusKey: 'new',
  dueAt: null,
  data: {},
  ...over,
});

const TASKS: Task[] = [
  task({ title: 'просроченная', dueAt: '2026-08-01T10:00:00' }),
  task({ title: 'сегодня', dueAt: '2026-08-05T09:00:00' }),
  task({ title: 'сегодня-поздно', dueAt: '2026-08-05T23:59:00' }),
  task({ title: 'завтра', dueAt: '2026-08-06T09:00:00' }),
  task({ title: 'без срока' }),
  task({ title: 'отложенная', data: { someday: true } }),
  task({ title: 'отложенная со сроком', dueAt: '2026-08-05T09:00:00', data: { someday: true } }),
  task({ title: 'избранная', data: { favorite: true } }),
  task({ title: 'избранная отложенная', data: { favorite: true, someday: true } }),
  task({ title: 'завершённая', statusKey: 'done', dueAt: '2026-08-05T09:00:00' }),
  task({ title: 'без статуса', statusKey: null }),
  // Импорт: системного статуса нет, закрыта в Planfix — закрыта и здесь (жучок №150).
  task({ title: 'закрыта в Planfix', statusKey: null, data: { _planfixStatus: { id: 3, name: 'Завершённая', isActive: false } } }),
  task({ title: 'открыта в Planfix', statusKey: null, data: { _planfixStatus: { id: 1, name: 'Новая', isActive: true } } }),
];

/* ── эталон: «закрыта» — то же правило, что у списка и у сервера (lifeState) ── */
const isDone = (t: Task): boolean =>
  !isOpen(t as unknown as RecordFull, ctx.statuses as unknown as StatusRow[]);
const dueDayStart = (t: Task): number | null => {
  if (!t.dueAt) return null;
  const d = new Date(t.dueAt);
  return Number.isNaN(d.getTime()) ? null : new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
const todayStart = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate()).getTime();

function expected(key: FolderKey, t: Task): boolean {
  const notDone = !isDone(t);
  const someday = isSomeday(t);
  const active = notDone && !someday;
  const d = dueDayStart(t);
  switch (key) {
    case 'done': return isDone(t);
    case 'favorites': return notDone && isFavorite(t);
    case 'someday': return notDone && someday;
    case 'all': return active;
    case 'inbox': return active && !t.dueAt;
    case 'today': return active && d != null && d <= todayStart;
    case 'plans': return active && d != null && d > todayStart;
  }
}

/* ── исполнитель того подмножества DSL, которое порождают папки ── */
function evalItem(t: Task, item: FilterItem): boolean {
  // lifeState сервер считает по record-open.ts — тем же правилом, что isOpen.
  if (item.field === 'lifeState') return item.value === 'open' ? !isDone(t) : isDone(t);
  if (item.field === 'status') {
    const v = t.statusKey;
    if (item.op === 'is_null') return v == null;
    if (item.op === 'not_null') return v != null;
    if (item.op === 'in') return Array.isArray(item.value) && item.value.includes(v as never);
    return false;
  }
  if (item.field === 'dueAt') {
    const v = t.dueAt;
    if (item.op === 'is_null') return v == null;
    if (item.op === 'not_null') return v != null;
    if (v == null) return false; // сравнение с NULL в SQL не истинно
    const a = new Date(v).getTime();
    const b = new Date(String(item.value)).getTime();
    if (item.op === 'lt') return a < b;
    if (item.op === 'gte') return a >= b;
    return false;
  }
  if (item.field.startsWith('data.')) {
    const key = item.field.slice(5);
    const raw = t.data[key];
    // JSONB ->> отдаёт текст; отсутствующий ключ — NULL.
    const v = raw === undefined ? null : String(raw);
    if (item.op === 'is_null') return v == null;
    if (item.op === 'not_null') return v != null;
    if (v == null) return false; // NULL <> 'true' в SQL не истинно
    if (item.op === 'eq') return v === item.value;
    if (item.op === 'ne') return v !== item.value;
  }
  return true;
}
function evalGroup(t: Task, g: FilterGroup): boolean {
  if (!g.items.length) return true;
  const rs = g.items.map((i) => ('logic' in i ? evalGroup(t, i) : evalItem(t, i)));
  return g.logic === 'AND' ? rs.every(Boolean) : rs.some(Boolean);
}

describe('папки «Задач»: совпадение с прежними браузерными предикатами', () => {
  for (const key of FOLDER_KEYS) {
    it(`папка «${key}» отбирает то же самое`, () => {
      const dsl = folderFilter(key, ctx);
      for (const t of TASKS) {
        expect({ t: t.title, in: evalGroup(t, dsl) })
          .toEqual({ t: t.title, in: expected(key, t) });
      }
    });
  }
});

describe('папки «Задач»: отдельные правила', () => {
  it('задача без флага someday попадает в «Все» (ловушка NULL <> true)', () => {
    // Прямое `ne 'true'` дало бы NULL и выбросило все задачи, которых никто
    // не откладывал, — то есть почти весь список.
    const dsl = folderFilter('all', ctx);
    expect(evalGroup(task({ title: 'обычная' }), dsl)).toBe(true);
  });

  it('«Сегодня» включает просроченное', () => {
    const dsl = folderFilter('today', ctx);
    expect(evalGroup(task({ dueAt: '2026-07-01T10:00:00' }), dsl)).toBe(true);
  });

  it('«Сегодня» не включает завтрашнее, «Планы» — включают', () => {
    const t = task({ dueAt: '2026-08-06T00:30:00' });
    expect(evalGroup(t, folderFilter('today', ctx))).toBe(false);
    expect(evalGroup(t, folderFilter('plans', ctx))).toBe(true);
  });

  it('отложенная не попадает ни в «Сегодня», ни в «Планы», ни во «Все»', () => {
    const t = task({ dueAt: '2026-08-05T09:00:00', data: { someday: true } });
    expect(evalGroup(t, folderFilter('today', ctx))).toBe(false);
    expect(evalGroup(t, folderFilter('plans', ctx))).toBe(false);
    expect(evalGroup(t, folderFilter('all', ctx))).toBe(false);
    expect(evalGroup(t, folderFilter('someday', ctx))).toBe(true);
  });

  it('избранное показывает и отложенные (как было в браузере)', () => {
    const t = task({ data: { favorite: true, someday: true } });
    expect(evalGroup(t, folderFilter('favorites', ctx))).toBe(true);
  });

  it('«Выполненные» и незавершённые не пересекаются и вместе покрывают всё (жучок №150)', () => {
    for (const t of TASKS) {
      const done = evalGroup(t, folderFilter('done', ctx));
      const open = evalGroup(t, folderFilter('all', ctx)) || evalGroup(t, folderFilter('someday', ctx));
      expect({ t: t.title, both: done && open, none: !done && !open }).toEqual({ t: t.title, both: false, none: false });
    }
  });

  it('закрытая в Planfix задача без системного статуса — в «Выполненных», а не во «Все»', () => {
    const t = TASKS.find((x) => x.title === 'закрыта в Planfix')!;
    expect(evalGroup(t, folderFilter('done', ctx))).toBe(true);
    expect(evalGroup(t, folderFilter('all', ctx))).toBe(false);
  });

  it('условие «открыта» — серверное правило, а не перечень ключей статусов', () => {
    expect(JSON.stringify(folderFilter('all', ctx))).toContain('"lifeState"');
    expect(JSON.stringify(folderFilter('done', ctx))).not.toContain('"status"');
  });

  it('folderBuckets отдаёт все семь папок', () => {
    const buckets = folderBuckets(ctx);
    expect(Object.keys(buckets).sort()).toEqual([...FOLDER_KEYS].sort());
  });
});
