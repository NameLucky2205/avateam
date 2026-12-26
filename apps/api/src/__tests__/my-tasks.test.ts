import { describe, it, expect } from 'vitest';
import { myTasksFilter } from '../my-tasks.js';

/**
 * Жучок №157: «Какие мои задачи просрочены?» — отбор тот же, что у «Задач» и
 * «Обзора»: задача открыта (lifeState), просрочена — срок раньше начала
 * сегодняшнего дня; «я исполнитель» задаёт срез taskScope=mine.
 */
describe('my_tasks: условие по сроку', () => {
  const today = new Date('2026-10-17T15:00:00.000Z'); // полночь 18.10 по Якутску

  it('просроченные — открытые со сроком раньше начала сегодняшнего дня', () => {
    expect(myTasksFilter('overdue', today)).toEqual({
      logic: 'AND',
      items: [
        { field: 'lifeState', op: 'eq', value: 'open' },
        { field: 'dueAt', op: 'lt', value: '2026-10-17T15:00:00.000Z' },
      ],
    });
  });
  it('сегодня — от начала до начала завтрашнего дня', () => {
    const items = myTasksFilter('today', today).items;
    expect(items).toContainEqual({ field: 'dueAt', op: 'gte', value: '2026-10-17T15:00:00.000Z' });
    expect(items).toContainEqual({ field: 'dueAt', op: 'lt', value: '2026-10-18T15:00:00.000Z' });
  });
  it('на неделю — семь дней с сегодняшнего', () => {
    expect(myTasksFilter('week', today).items).toContainEqual({ field: 'dueAt', op: 'lt', value: '2026-10-24T15:00:00.000Z' });
  });
  it('все открытые — без условия по сроку', () => {
    expect(myTasksFilter('open', today).items).toEqual([{ field: 'lifeState', op: 'eq', value: 'open' }]);
  });
});
