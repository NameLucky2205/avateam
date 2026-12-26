import { describe, test, expect } from 'vitest';
import { closedParentNote, defaultSubtaskDue, openChildren, openChildrenQuestion } from './subtasks';

describe('defaultSubtaskDue (жучки №124, №187)', () => {
  const now = new Date(2026, 9, 17, 11, 0);

  test('у родителя срока нет — неделя, 18:00', () => {
    expect(defaultSubtaskDue(null, now)).toEqual(new Date(2026, 9, 24, 18, 0));
  });

  test('родитель сдаётся раньше недели — срок родителя, а не позже него', () => {
    const parentDue = new Date(2026, 9, 17, 12, 0).toISOString();
    expect(defaultSubtaskDue(parentDue, now).toISOString()).toBe(parentDue);
  });

  test('у родителя срок в прошлом — подзадача не позже него', () => {
    const parentDue = '2020-01-01T12:00:00.000Z';
    expect(defaultSubtaskDue(parentDue, now).toISOString()).toBe(parentDue);
  });

  test('срок родителя дальше недели — неделя', () => {
    expect(defaultSubtaskDue('2027-01-01T12:00:00.000Z', now)).toEqual(new Date(2026, 9, 24, 18, 0));
  });

  test('битый срок родителя не ломает создание', () => {
    expect(defaultSubtaskDue('не дата', now)).toEqual(new Date(2026, 9, 24, 18, 0));
  });
});

describe('openChildren', () => {
  test('открытыми считаются активные и без статуса, завершённые — нет', () => {
    const list = [
      { id: 1, title: 'a', statusActive: true },
      { id: 2, title: 'b', statusActive: false },
      { id: 3, title: 'c', statusActive: null },
    ];
    expect(openChildren(list).map((c) => c.id)).toEqual([1, 3]);
  });

  test('вопрос называет число и первые подзадачи', () => {
    const list = [1, 2, 3, 4].map((id) => ({ id, title: `П${id}`, statusActive: true }));
    expect(openChildrenQuestion(list))
      .toBe('Не завершено подзадач: 4 («П1», «П2», «П3» и ещё 1). Завершить их вместе с этой задачей?');
  });
});

describe('закрытый родитель с открытыми подзадачами виден в карточке (жучок №128)', () => {
  const open = { id: 1, title: 'А', statusActive: true };
  const done = { id: 2, title: 'Б', statusActive: false };

  test('родитель закрыт, подзадачи открыты — пометка с числом', () => {
    expect(closedParentNote(false, [open, done, { id: 3, title: 'В', statusActive: null }]))
      .toBe('Задача закрыта, а 2 подзадачи не завершены — закройте их или верните задачу в работу.');
  });

  test('родитель открыт или все подзадачи закрыты — пометки нет', () => {
    expect(closedParentNote(true, [open])).toBeNull();
    expect(closedParentNote(null, [open])).toBeNull();
    expect(closedParentNote(false, [done])).toBeNull();
    expect(closedParentNote(false, [])).toBeNull();
  });

  test('одна подзадача — в единственном числе', () => {
    expect(closedParentNote(false, [open]))
      .toBe('Задача закрыта, а 1 подзадача не завершена — закройте её или верните задачу в работу.');
  });
});
