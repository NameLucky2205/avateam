// Что попадает в «Требует внимания» и в каком порядке (GitLab #390).
import { describe, expect, it } from 'vitest';
import { openSteps, pickAttention, type OverviewTask } from './overview-attention.js';

const late = new Date('2026-12-14T00:00:00Z');
const task = (id: number, o: Partial<OverviewTask> = {}): OverviewTask => ({
  id, title: `Задача ${id}`, statusName: 'В работе', boardId: 1, dueAt: null, estimate: 2, estimateScale: 'number', returns: 0, returned: false,
  path: { steps: ['К работе', 'В работе', 'На проверке', 'Тест', 'Прод'], current: 1 }, since: null, blockedBy: [], assignees: [{ id: 1, name: 'Анна' }], ...o,
});

describe('требует внимания', () => {
  it('одна строка на задачу: главная причина первой, порядок — по важности', () => {
    const rows = pickAttention([
      task(1), task(2, { assignees: [] }), task(3, { dueAt: '2026-12-13T09:00:00Z', assignees: [] }),
      task(4, { blockedBy: [{ id: 9, key: 'A-9', title: 'Другая' }] }), task(5, { returned: true, returns: 1 }),
    ], late);
    expect(rows.map((r) => [r.id, r.reasons])).toEqual([[5, ['returned']], [4, ['blocked']], [3, ['overdue', 'unassigned']], [2, ['unassigned']]]);
  });

  it('срок сегодня — не просрочка; давний одиночный возврат забыт, два возврата — нет', () => {
    const rows = pickAttention([task(1, { dueAt: '2026-12-14T06:00:00Z' }), task(2, { returns: 1 }), task(3, { returns: 2 })], late);
    expect(rows.map((r) => r.id)).toEqual([3]);
  });

  it('шаги — от ближних к проду, с числом задач и очков', () => {
    const at = (id: number, current: number, estimate: number | null): OverviewTask => task(id, { path: { ...task(0).path, current }, estimate });
    expect(openSteps([at(1, 0, 3), at(2, 2, null), at(3, 3, 5), at(4, 0, 1)])).toEqual([
      { key: 'stage', name: 'Тест', tasks: 1, points: 5 }, { key: 'review', name: 'На проверке', tasks: 1, points: 0 }, { key: 'todo', name: 'К работе', tasks: 2, points: 4 },
    ]);
  });
});
