import { describe, it, expect } from 'vitest';

import { filterToDsl, andGroups, type DslContext } from './filters-to-dsl';
import { matchesFilter, type FilterConditions, type FilterableRecord } from './filters';
import type { FilterGroup, FilterItem } from './api';

/**
 * Перевод панель-фильтра в серверный Filter DSL.
 *
 * Проверяем не «какой SQL получится» (это дело сервера), а что условие не
 * потерялось и что тонкие места повторяют поведение matchesFilter: просроченные
 * без завершённых, границы суток, снисходительность authorMine.
 */
const NOW = new Date('2026-08-05T15:30:00');

const ctx: DslContext = {
  userId: 7,
  statuses: [
    { key: 'new', active: true },
    { key: 'in_progress', active: true },
    { key: 'done', active: false },
  ],
  now: NOW,
};

/**
 * Плоский список условий группы, включая вложенные.
 *
 * Раньше смотрели только верхний уровень, и условие, завёрнутое в подгруппу,
 * считалось потерянным: «Мои» стало «я автор ИЛИ я исполнитель» — это OR внутри
 * AND, и проверка перестала его видеть, хотя условие на месте.
 */
function itemsOf(g: FilterGroup): FilterItem[] {
  const out: FilterItem[] = [];
  for (const i of g.items) {
    if ('logic' in i) out.push(...itemsOf(i as FilterGroup));
    else out.push(i as FilterItem);
  }
  return out;
}
function byField(g: FilterGroup, field: string): FilterItem[] {
  return itemsOf(g).filter((i) => i.field === field);
}

describe('filterToDsl: базовые условия', () => {
  it('пустые условия дают группу без ограничений', () => {
    expect(filterToDsl(null, ctx)).toEqual({ logic: 'AND', items: [] });
    expect(filterToDsl({}, ctx)).toEqual({ logic: 'AND', items: [] });
  });

  it('«Мои» — я исполнитель ИЛИ я автор, а не только исполнитель', () => {
    const dsl = filterToDsl({ mine: true }, ctx);
    // Задача, которую я поставил, но исполняет другой, тоже моя: иначе «Мои»
    // теряли половину работы человека.
    expect(byField(dsl, 'assignee')).toEqual([{ field: 'assignee', op: 'eq', value: 7 }]);
    expect(byField(dsl, 'authorId')).toEqual([{ field: 'authorId', op: 'eq', value: 7 }]);
  });

  it('«Без исполнителя» → assignee is_null', () => {
    const dsl = filterToDsl({ unassigned: true }, ctx);
    expect(byField(dsl, 'assignee')).toEqual([{ field: 'assignee', op: 'is_null' }]);
  });

  it('«Просроченные» обращения → срок ответа раньше текущего момента (AVA-61420)', () => {
    const dsl = filterToDsl({ slaOverdue: true, statusState: 'open' }, ctx);
    expect(byField(dsl, 'slaDeadlineAt')).toEqual([{ field: 'slaDeadlineAt', op: 'lt', value: ctx.now.toISOString() }]);
  });

  it('«Ждут ответа» → clientWaiting not_null', () => {
    const dsl = filterToDsl({ clientWaiting: true, statusState: 'open' }, ctx);
    expect(byField(dsl, 'clientWaiting')).toEqual([{ field: 'clientWaiting', op: 'not_null' }]);
  });

  it('«Очередь» без перенесённых из Planfix → data._planfixId is_null', () => {
    const dsl = filterToDsl({ statusState: 'open', unassigned: true, notLegacy: true }, ctx);
    expect(byField(dsl, 'data._planfixId')).toEqual([{ field: 'data._planfixId', op: 'is_null' }]);
  });

  it('конкретный исполнитель важнее текущего пользователя', () => {
    const dsl = filterToDsl({ assigneeId: 42 }, ctx);
    expect(byField(dsl, 'assignee')).toEqual([{ field: 'assignee', op: 'eq', value: 42 }]);
  });

  it('проекты: одиночный и набор сводятся к in', () => {
    expect(byField(filterToDsl({ projectId: 3 }, ctx), 'projectId'))
      .toEqual([{ field: 'projectId', op: 'in', value: [3] }]);
    expect(byField(filterToDsl({ projectIds: [3, 4] }, ctx), 'projectId'))
      .toEqual([{ field: 'projectId', op: 'in', value: [3, 4] }]);
    // Набор приоритетнее одиночного — как в matchesFilter.
    expect(byField(filterToDsl({ projectId: 3, projectIds: [9] }, ctx), 'projectId'))
      .toEqual([{ field: 'projectId', op: 'in', value: [9] }]);
  });

  it('поиск обрезается по краям и пустой не попадает в фильтр', () => {
    expect(byField(filterToDsl({ search: '  договор ' }, ctx), 'title'))
      .toEqual([{ field: 'title', op: 'contains', value: 'договор' }]);
    expect(filterToDsl({ search: '   ' }, ctx).items).toEqual([]);
  });
});

describe('filterToDsl: статусы', () => {
  it('«Открытые» перечисляют активные ключи, «Завершённые» — неактивные', () => {
    expect(byField(filterToDsl({ statusState: 'open' }, ctx), 'status'))
      .toEqual([{ field: 'status', op: 'in', value: ['new', 'in_progress'] }]);
    expect(byField(filterToDsl({ statusState: 'done' }, ctx), 'status'))
      .toEqual([{ field: 'status', op: 'in', value: ['done'] }]);
  });

  it('statusState=all не добавляет условия', () => {
    expect(filterToDsl({ statusState: 'all' }, ctx).items).toEqual([]);
  });

  it('нет подходящих статусов → заведомо ложное условие, а не пустая выборка условий', () => {
    // Иначе «Завершённые» на типе без закрытых статусов показали бы ВСЕ записи.
    const noDone: DslContext = { ...ctx, statuses: [{ key: 'new', active: true }] };
    const dsl = filterToDsl({ statusState: 'done' }, noDone);
    const items = byField(dsl, 'status');
    expect(items).toHaveLength(2);
    expect(items.map((i) => i.op).sort()).toEqual(['is_null', 'not_null']);
  });
});

describe('filterToDsl: сроки', () => {
  it('«Сегодня» — полуинтервал от полуночи до полуночи следующего дня', () => {
    const dsl = filterToDsl({ due: 'today' }, ctx);
    const due = byField(dsl, 'dueAt');
    const gte = due.find((i) => i.op === 'gte');
    const lt = due.find((i) => i.op === 'lt');
    expect(new Date(String(gte?.value)).getTime())
      .toBe(new Date('2026-08-05T00:00:00').getTime());
    expect(new Date(String(lt?.value)).getTime())
      .toBe(new Date('2026-08-06T00:00:00').getTime());
  });

  it('«Просроченные» отбрасывают завершённые — как matchesFilter', () => {
    const dsl = filterToDsl({ due: 'overdue' }, ctx);
    expect(byField(dsl, 'dueAt').some((i) => i.op === 'lt')).toBe(true);
    // Условие по активным статусам обязано присутствовать.
    expect(byField(dsl, 'status')).toEqual([{ field: 'status', op: 'in', value: ['new', 'in_progress'] }]);
  });

  it('«Вчера» — интервал вчерашних суток и только незавершённые', () => {
    const dsl = filterToDsl({ due: 'yesterday' }, ctx);
    const due = byField(dsl, 'dueAt');
    expect(new Date(String(due.find((i) => i.op === 'gte')?.value)).getTime())
      .toBe(new Date('2026-08-04T00:00:00').getTime());
    expect(new Date(String(due.find((i) => i.op === 'lt')?.value)).getTime())
      .toBe(new Date('2026-08-05T00:00:00').getTime());
    expect(byField(dsl, 'status')).toHaveLength(1);
  });

  it('«Без срока» → dueAt is_null; «любой» не добавляет условия', () => {
    expect(byField(filterToDsl({ due: 'none' }, ctx), 'dueAt'))
      .toEqual([{ field: 'dueAt', op: 'is_null' }]);
    expect(filterToDsl({ due: 'any' }, ctx).items).toEqual([]);
  });

  it('«На неделю» включает сегодня и не залезает за седьмые сутки', () => {
    const due = byField(filterToDsl({ due: 'week' }, ctx), 'dueAt');
    expect(new Date(String(due.find((i) => i.op === 'gte')?.value)).getTime())
      .toBe(new Date('2026-08-05T00:00:00').getTime());
    expect(new Date(String(due.find((i) => i.op === 'lt')?.value)).getTime())
      .toBe(new Date('2026-08-12T00:00:00').getTime());
  });
});

describe('filterToDsl: авторство', () => {
  it('authorMine пропускает записи без поля автора — как matchesFilter', () => {
    const dsl = filterToDsl({ authorMine: true }, ctx);
    const group = dsl.items.find((i): i is FilterGroup => 'logic' in i);
    expect(group?.logic).toBe('OR');
    // Ветка «поля нет вовсе» обязана быть, иначе фильтр станет строже прежнего.
    const hasAbsentBranch = group?.items.some(
      (i) => 'logic' in i && i.items.every((x) => !('logic' in x) && x.op === 'is_null')
    );
    expect(hasAbsentBranch).toBe(true);
  });
});

describe('andGroups', () => {
  it('склеивает непустые группы и выбрасывает пустые', () => {
    const a = filterToDsl({ mine: true }, ctx);
    const empty = filterToDsl({}, ctx);
    const merged = andGroups(a, empty, null, undefined);
    expect(merged.logic).toBe('AND');
    expect(merged.items).toHaveLength(1);
    expect(merged.items[0]).toEqual(a);
  });

  it('всё пустое → пустая группа', () => {
    expect(andGroups(null, undefined)).toEqual({ logic: 'AND', items: [] });
  });
});

/**
 * Сверка с matchesFilter на наборе записей: перевод не должен менять СМЫСЛ.
 * DSL здесь исполняем упрощённо — ровно теми операторами, что порождает
 * транслятор; цель не переписать сервер, а поймать расхождение в границах.
 */
describe('согласованность с matchesFilter', () => {
  const rec = (over: Partial<FilterableRecord>): FilterableRecord => ({
    projectId: null,
    statusKey: 'new',
    assignees: [],
    dueAt: null,
    data: {},
    title: 'запись',
    ...over,
  });

  const records: FilterableRecord[] = [
    rec({ title: 'вчерашняя', dueAt: '2026-08-04T10:00:00', statusKey: 'new' }),
    rec({ title: 'вчерашняя закрытая', dueAt: '2026-08-04T10:00:00', statusKey: 'done' }),
    rec({ title: 'сегодняшняя', dueAt: '2026-08-05T09:00:00' }),
    rec({ title: 'завтрашняя', dueAt: '2026-08-06T09:00:00' }),
    rec({ title: 'без срока' }),
    rec({ title: 'моя', assignees: [{ id: 7 }], dueAt: '2026-08-05T09:00:00' }),
    rec({ title: 'вторая линия', data: { support_line: 'l2' } }),
    rec({ title: 'на удаление', deleteRequestedAt: '2026-08-05T10:00:00Z' }),
  ];

  /** Исполнитель подмножества DSL, которое порождает filterToDsl. */
  function evalItem(r: FilterableRecord, item: FilterItem): boolean {
    const val = (): unknown => {
      if (item.field === 'dueAt') return r.dueAt;
      if (item.field === 'status') return r.statusKey;
      if (item.field === 'title') return r.title;
      if (item.field === 'projectId') return r.projectId;
      if (item.field === 'deleteRequestedAt') return r.deleteRequestedAt ?? null;
      if (item.field === 'supportLine') {
        const raw = r.data?.support_line;
        return typeof raw === 'string' && raw.trim() ? raw.trim().toLowerCase() : 'l1';
      }
      return undefined;
    };
    if (item.field === 'assignee') {
      if (item.op === 'is_null') return r.assignees.length === 0;
      if (item.op === 'eq') return r.assignees.some((a) => a.id === item.value);
    }
    const v = val();
    switch (item.op) {
      case 'is_null': return v == null;
      case 'not_null': return v != null;
      case 'in': return Array.isArray(item.value) && item.value.includes(v as never);
      case 'eq': return v === item.value;
      case 'contains': return String(v ?? '').toLowerCase().includes(String(item.value).toLowerCase());
      case 'gte': return v != null && new Date(String(v)).getTime() >= new Date(String(item.value)).getTime();
      case 'lt': return v != null && new Date(String(v)).getTime() < new Date(String(item.value)).getTime();
      default: return true;
    }
  }
  function evalGroup(r: FilterableRecord, g: FilterGroup): boolean {
    if (!g.items.length) return true;
    const results = g.items.map((i) => ('logic' in i ? evalGroup(r, i) : evalItem(r, i)));
    return g.logic === 'AND' ? results.every(Boolean) : results.some(Boolean);
  }

  const CASES: FilterConditions[] = [
    {},
    { mine: true },
    { unassigned: true },
    { statusState: 'open' },
    { statusState: 'done' },
    { due: 'today' },
    { due: 'overdue' },
    { due: 'yesterday' },
    { due: 'none' },
    { due: 'week' },
    { mine: true, statusState: 'open', due: 'overdue' }, // «Мои долги»
    { statusState: 'open', due: 'yesterday' },           // «Вчера»
    { statusState: 'open', notDeleteRequested: true },
    { statusState: 'open', supportLine: 'l1', notDeleteRequested: true },
    { statusState: 'open', supportLine: 'l2', notDeleteRequested: true },
    { search: 'закрыт' },
  ];

  const fctx = { userId: 7, statuses: [...ctx.statuses], now: NOW };

  for (const cond of CASES) {
    it(`совпадает с matchesFilter: ${JSON.stringify(cond)}`, () => {
      const dsl = filterToDsl(cond, ctx);
      for (const r of records) {
        expect({ title: r.title, ok: evalGroup(r, dsl) })
          .toEqual({ title: r.title, ok: matchesFilter(r, cond, fctx) });
      }
    });
  }
});

describe('filterToDsl: «На удаление» (жучки №163, №172)', () => {
  it('помеченные записи — условие на сервере, а не по загруженному куску', () => {
    expect(byField(filterToDsl({ deleteRequested: true }, ctx), 'deleteRequestedAt')).toEqual([
      { field: 'deleteRequestedAt', op: 'not_null' },
    ]);
    expect(byField(filterToDsl({}, ctx), 'deleteRequestedAt')).toEqual([]);
  });

  it('«Очередь» на сервере не берёт помеченные «На удаление» (GitLab #90)', () => {
    expect(byField(filterToDsl({ notDeleteRequested: true }, ctx), 'deleteRequestedAt')).toEqual([
      { field: 'deleteRequestedAt', op: 'is_null' },
    ]);
  });

  it('линия техподдержки транслируется в supportLine eq', () => {
    expect(byField(filterToDsl({ supportLine: 'l1' }, ctx), 'supportLine')).toEqual([
      { field: 'supportLine', op: 'eq', value: 'l1' },
    ]);
    expect(byField(filterToDsl({ supportLine: 'l2' }, ctx), 'supportLine')).toEqual([
      { field: 'supportLine', op: 'eq', value: 'l2' },
    ]);
  });
});
