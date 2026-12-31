import { describe, it, expect } from 'vitest';
import { zonedDayStart } from '@avateam/shared';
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

  it('Europe/Berlin: весенний переход на летнее время (23-часовые сутки) не сдвигает верхнюю границу на 01:00 (#589)', () => {
    // 2026-03-29 в Europe/Berlin: 02:00 CET -> 03:00 CEST.
    const springStart = zonedDayStart(new Date('2026-03-29T10:00:00.000Z'), 'Europe/Berlin');
    expect(springStart.toISOString()).toBe('2026-03-28T23:00:00.000Z');

    const todayItems = myTasksFilter('today', springStart, 'Europe/Berlin').items;
    expect(todayItems).toContainEqual({ field: 'dueAt', op: 'gte', value: '2026-03-28T23:00:00.000Z' });
    expect(todayItems).toContainEqual({ field: 'dueAt', op: 'lt', value: '2026-03-29T22:00:00.000Z' });

    const weekItems = myTasksFilter('week', springStart, 'Europe/Berlin').items;
    expect(weekItems).toContainEqual({ field: 'dueAt', op: 'gte', value: '2026-03-28T23:00:00.000Z' });
    expect(weekItems).toContainEqual({ field: 'dueAt', op: 'lt', value: '2026-04-04T22:00:00.000Z' });
  });

  it('Europe/Berlin: осенний переход на зимнее время (25-часовые сутки) включает задачи 23:00–24:00 (#589)', () => {
    // 2026-10-25 в Europe/Berlin: 03:00 CEST -> 02:00 CET.
    const fallStart = zonedDayStart(new Date('2026-10-25T10:00:00.000Z'), 'Europe/Berlin');
    expect(fallStart.toISOString()).toBe('2026-10-24T22:00:00.000Z');

    const todayItems = myTasksFilter('today', fallStart, 'Europe/Berlin').items;
    expect(todayItems).toContainEqual({ field: 'dueAt', op: 'gte', value: '2026-10-24T22:00:00.000Z' });
    expect(todayItems).toContainEqual({ field: 'dueAt', op: 'lt', value: '2026-10-25T23:00:00.000Z' });

    const weekItems = myTasksFilter('week', fallStart, 'Europe/Berlin').items;
    expect(weekItems).toContainEqual({ field: 'dueAt', op: 'gte', value: '2026-10-24T22:00:00.000Z' });
    expect(weekItems).toContainEqual({ field: 'dueAt', op: 'lt', value: '2026-10-31T23:00:00.000Z' });
  });

  it('Europe/Berlin и America/New_York: неделя, пересекающая перевод часов, заканчивается ровно в местную полночь (#589)', () => {
    const midMarchBerlin = zonedDayStart(new Date('2026-03-25T12:00:00.000Z'), 'Europe/Berlin');
    expect(myTasksFilter('week', midMarchBerlin, 'Europe/Berlin').items).toContainEqual({
      field: 'dueAt', op: 'lt', value: '2026-03-31T22:00:00.000Z', // 2026-04-01 00:00 CEST
    });

    const nySpring = zonedDayStart(new Date('2026-03-08T15:00:00.000Z'), 'America/New_York');
    expect(nySpring.toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(myTasksFilter('today', nySpring, 'America/New_York').items).toContainEqual({
      field: 'dueAt', op: 'lt', value: '2026-03-09T04:00:00.000Z',
    });

    const nyFall = zonedDayStart(new Date('2026-11-01T15:00:00.000Z'), 'America/New_York');
    expect(nyFall.toISOString()).toBe('2026-11-01T04:00:00.000Z');
    expect(myTasksFilter('today', nyFall, 'America/New_York').items).toContainEqual({
      field: 'dueAt', op: 'lt', value: '2026-11-02T05:00:00.000Z',
    });
  });
});
