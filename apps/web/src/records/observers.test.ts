import { describe, expect, it } from 'vitest';
import { observerExclude, observersOf } from './observers';

const people = [
  { id: 1, name: 'Антон', role: 'assignee' },
  { id: 2, name: 'Виктор', role: 'auditor' },
  { id: 3, name: 'Оператор', role: 'participant' },
];

describe('наблюдатели в карточке (жучок №113)', () => {
  it('наблюдатели — только роль auditor', () => {
    expect(observersOf(people).map((p) => p.id)).toEqual([2]);
  });

  it('в выборе наблюдателя нет уже записанных на запись и меня самого', () => {
    expect(observerExclude(people, 9)).toEqual([1, 2, 3, 9]);
    expect(observerExclude(people, null)).toEqual([1, 2, 3]);
    expect(observerExclude([], 1)).toEqual([1]);
  });
});
