import { describe, expect, it } from 'vitest';
import type { BoardCard } from '../api';
import { boardMilestoneProgress, milestonesOf } from './milestone-progress';

const NOW = new Date('2026-12-02T10:00:00Z');

function card(id: number, p: Partial<BoardCard> = {}): BoardCard {
  return {
    id, parentId: null, columnId: 1, rank: id, title: `Веха ${id}`, seq: null, typeKey: 'task',
    statusKey: 'new', statusName: 'Новая', statusActive: true, dueAt: null, estimate: null,
    priority: null, frozen: false, tags: [], ttype: null, subtaskPreview: [], subtasks: 0,
    subtasksDone: 0, assignees: [], canChange: true, ...p,
  } as BoardCard;
}

describe('вехи доски', () => {
  it('веха — карточка без родителя на этой доске; задача вехи на доске к ней и относится', () => {
    const cards = [card(1), card(2, { parentId: 1 }), card(3, { parentId: 999 })];
    const ms = milestonesOf(cards, NOW);
    expect(ms.map((m) => m.card.id)).toEqual([1, 3]);
    expect(ms[0]?.boardChildIds).toEqual([2]);
  });

  it('прогресс вехи — закрытые задачи из всех, в процентах', () => {
    const [m] = milestonesOf([card(1, { subtasks: 11, subtasksDone: 5 })], NOW);
    expect(m).toMatchObject({ done: 5, total: 11, percent: 45, complete: false });
  });

  it('веха без задач: прогресс по её собственному статусу', () => {
    const [open, closed] = milestonesOf([
      card(1), card(2, { statusActive: false, statusKey: 'done', statusName: 'Выполнена' }),
    ], NOW);
    expect(open).toMatchObject({ total: 0, percent: 0, complete: false });
    expect(closed).toMatchObject({ total: 0, percent: 100, complete: true });
  });

  it('просрочена только незакрытая веха с прошедшим сроком', () => {
    const ms = milestonesOf([
      card(1, { dueAt: '2026-12-01T14:59:00Z' }),
      card(2, { dueAt: '2026-12-01T14:59:00Z', statusActive: false }),
      card(3, { dueAt: '2026-12-05T14:59:00Z' }),
    ], NOW);
    expect(ms.map((m) => m.overdue)).toEqual([true, false, false]);
  });

  it('порядок: сначала по сроку, вехи без срока — в конце, дальше по названию с числами («В2» раньше «В10»)', () => {
    const ms = milestonesOf([
      card(1, { title: 'В10 - Desktop' }), card(2, { title: 'В6 - ФСТЭК', dueAt: '2026-12-31T00:00:00Z' }),
      card(3, { title: 'В4 - Agentic', dueAt: '2026-12-05T00:00:00Z' }), card(4, { title: 'В2 - OSINT' }),
    ], NOW);
    expect(ms.map((m) => m.card.id)).toEqual([3, 2, 4, 1]);
  });

  it('сводка доски: вехи закрыты из всех и задачи закрыты из всех', () => {
    const sum = boardMilestoneProgress(milestonesOf([
      card(1, { subtasks: 4, subtasksDone: 4, statusActive: false }),
      card(2, { subtasks: 6, subtasksDone: 1 }),
      card(3),
    ], NOW));
    expect(sum).toEqual({ milestones: 3, milestonesDone: 1, tasks: 10, tasksDone: 5, percent: 50 });
  });

  it('пустая доска — ноль без деления на ноль', () => {
    expect(boardMilestoneProgress([])).toEqual({ milestones: 0, milestonesDone: 0, tasks: 0, tasksDone: 0, percent: 0 });
  });
});
