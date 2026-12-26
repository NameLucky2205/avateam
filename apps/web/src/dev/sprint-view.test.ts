import { describe, expect, it, vi } from 'vitest';
import type { Board, BoardCard, BoardColumn, BoardSprint } from '../api';
vi.mock('../http', () => ({ req: vi.fn() }));
import { normalizeBoardViewFilters } from '../api/views';
import {
  capacityText, columnMeaning, isSprintDone, matchesPick, missingText, parseCapacity, pickChips, sprintDaysLeft, sprintForecast,
  sprintMissing, sprintOfBoard, sprintOfList, sprintTerms, sprintTotals, type SprintInfo,
} from './sprint-view';

const now = new Date(2026, 11, 14, 12); // понедельник
const sprint = (over: Partial<SprintInfo> = {}): SprintInfo => ({
  id: 24, name: 'Спринт 24', goal: 'Вход по ключу', startsOn: '2026-12-07', endsOn: '2026-12-18', capacity: 40, state: 'active', result: null, ...over,
});
const column = (id: number, stage: BoardColumn['stage'], wipLimit: number | null = null): BoardColumn => ({
  id, name: stage, color: null, position: id, statusKey: null, stage, wipLimit, wipMinutes: null,
});
const columns = [column(1, 'active', 6), column(2, 'done')];
const card = (id: number, over: Partial<BoardCard> = {}): BoardCard => ({
  id, columnId: 1, estimate: null, statusKey: 'in_progress', statusActive: true, assignees: [], blockedByCount: 0, ...over,
} as BoardCard);

describe('чего не хватает спринту', () => {
  it('называет даты, цель и ёмкость; одной даты мало', () => {
    expect(sprintMissing(sprint())).toEqual([]);
    expect(missingText(sprintMissing(sprint({ endsOn: null, goal: ' ', capacity: null })))).toBe('даты, цель, ёмкость');
  });
  it('ёмкость: пусто — не задана, мусор и ноль — ошибка, запятая — дробь', () => {
    expect([parseCapacity(''), parseCapacity('12,5'), parseCapacity('0'), parseCapacity('сорок'), parseCapacity(10_001)])
      .toEqual([null, 12.5, undefined, undefined, undefined]);
  });
});

describe('ход спринта', () => {
  const cards = [
    card(1, { estimate: 5, columnId: 2 }),
    card(2, { estimate: 3, statusKey: 'done', statusActive: false }),
    card(3, { estimate: 8 }),
    card(4, { estimate: 2, statusKey: 'cancelled', statusActive: false }),
    card(5),
  ];
  it('итоги — сумма очков карточек; отменённая входит во «всего», но не в «сделано»', () => {
    expect(sprintTotals(cards, columns)).toEqual({ points: 18, donePoints: 8, openPoints: 8, tasks: 5, doneTasks: 2, unestimated: 1 });
    expect(isSprintDone(card(9, { statusKey: 'cancelled', statusActive: false }), columns[1])).toBe(false);
  });
  it('прогноз: сделанное плюс скорость на оставшиеся дни, остальное — под угрозой', () => {
    const t = { points: 38, donePoints: 21, openPoints: 17, tasks: 19, doneTasks: 9, unestimated: 0 };
    const velocity = { points: 30, sprints: 3, perDay: 2.6 };
    expect(sprintDaysLeft(sprint(), now)).toBe(5);
    expect(sprintForecast(t, sprint(), velocity, now)).toEqual({ points: 34, atRisk: 4 });
    expect(sprintForecast(t, sprint(), { ...velocity, perDay: 9 }, now)).toEqual({ points: 38, atRisk: 0 });
    // Срок прошёл: всё открытое под угрозой. Не начался — впереди весь спринт.
    expect(sprintForecast(t, sprint({ endsOn: '2026-12-11' }), velocity, now)).toEqual({ points: 21, atRisk: 17 });
    expect(sprintDaysLeft(sprint({ startsOn: '2026-12-21', endsOn: '2026-12-31' }), now)).toBe(11);
    expect(sprintForecast(t, sprint(), null, now)).toBeNull();
    expect(sprintForecast(t, sprint({ endsOn: null }), velocity, now)).toBeNull();
  });
  it('подзаголовок: даты, рабочие дни, команда', () => {
    expect(sprintTerms(sprint(), 'Портал', now)).toBe('07.12 – 18.12 · осталось 5 рабочих дней · команда Портал');
    expect(sprintTerms(sprint({ endsOn: '2026-12-11' }), null, now)).toBe('07.12 – 11.12 · срок прошёл 3 дня назад');
    expect(capacityText(40, 38)).toBe('ёмкость 40');
    expect(capacityText(30, 38)).toBe('ёмкость 30, набрано больше на 8');
  });
  it('старый ответ сервера без ёмкости и доска-спринт читаются', () => {
    const closed = { id: 1, name: 'С1', goal: '', startsOn: null, endsOn: null, state: 'closed', totalTasks: 3, doneTasks: 1, summary: { totalEstimate: 9, completedEstimate: 4 } } as unknown as BoardSprint;
    expect(sprintOfList(closed)).toMatchObject({ capacity: null, result: { points: 9, donePoints: 4, tasks: 3, doneTasks: 1 } });
    const board = { name: 'Рывок', goal: null, startsOn: '2026-12-07', endsOn: '2026-12-18', closedAt: null } as Board;
    expect(sprintOfBoard(board, now)).toMatchObject({ id: null, state: 'active', goal: '', capacity: null });
    expect(sprintOfBoard({ ...board, startsOn: '2026-12-15' }, now).state).toBe('planned');
  });
});

describe('быстрые отборы', () => {
  const cards = [
    card(1, { assignees: [{ id: 7, name: 'А' }] }),
    card(2, { assignees: [{ id: 7, name: 'А', role: 'observer' }], blockedByCount: 1 }),
    card(3),
  ];
  const ctx = { me: 7, returns: new Map([[3, 2]]), late: new Set([2]) };
  it('считает карточки; наблюдатель — не исполнитель', () => {
    expect(pickChips(cards, ctx).map((c) => `${c.label} ${c.count}`))
      .toEqual(['Все 3', 'Мои 1', 'Заблокированы 1', 'Возвраты 1', 'Вне плана 1', 'Без исполнителя 2']);
  });
  it('признака нет — нет и отбора', () => {
    expect(pickChips(cards, { me: 7, returns: null, late: null }).map((c) => c.key)).toEqual(['all', 'mine', 'blocked', 'unassigned']);
    expect(matchesPick(cards[0]!, 'late', { ...ctx, late: null })).toBe(false);
  });
  it('отбор и тег переживают сохранение вида, негодные — отбрасываются', () => {
    expect(normalizeBoardViewFilters({ pick: 'late', tag: ' вход ' })).toMatchObject({ pick: 'late', tag: 'вход' });
    expect(normalizeBoardViewFilters({ pick: 'всё' as never, tag: '' })).not.toHaveProperty('pick');
  });
});

it('подпись колонки: что значит и какой лимит', () => {
  expect(columnMeaning(columns[0]!)).toBe('значит: в работе · лимит 6');
  expect(columnMeaning(columns[1]!)).toBe('значит: готово · без лимита');
});
